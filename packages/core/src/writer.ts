import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  attemptPlan,
  type AttemptPlan,
  bindingSchema,
  toolInputs,
  type Binding,
  type Tool,
  type Envelope,
} from '@radar/contracts';
import { encodeFrame, receiveFrame, requestSchema, ipcVersion } from '@radar/contracts/ipc';
import { JsonlEventStore, type Append, type EventStore } from './store.js';
import { callTool, followSubmissions } from './submission.js';
import { workerKey } from './projection.js';

export class WorkspaceWriter implements EventStore {
  private readonly readSubmissions = followSubmissions(this);
  private readonly tokens = new Map<string, Binding>();
  private readonly sockets = new Set<Socket>();
  private server?: Server;
  private endpoint?: string;
  private socketDir?: string;
  private closed = false;
  private constructor(
    readonly directory: string,
    private readonly store: JsonlEventStore,
  ) {}
  static open(directory: string) {
    const store = JsonlEventStore.open(directory);
    const writer = new WorkspaceWriter(resolve(directory), store);
    try {
      for (const [key, owner] of store.recoveries)
        writer.append({
          stream_id: 'workspace',
          event_type: 'WriterLockRecovered',
          idempotency_key: 'writer-recovered/' + key,
          payload: owner,
        });
      return writer;
    } catch (error) {
      writer.close();
      throw error;
    }
  }
  private listeners = new Set<(event: Envelope) => void>();
  onAppend(listener: (event: Envelope) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  append(input: Append) {
    const known = this.store.getByIdempotencyKey(input.idempotency_key);
    const event = this.store.append(input);
    if (!known)
      for (const listener of this.listeners) {
        try {
          listener(structuredClone(event));
        } catch {
          /* A disconnected observer cannot invalidate a durable commit. */
        }
      }
    return event;
  }
  readFrom(seq: number) {
    return this.store.readFrom(seq);
  }
  getByIdempotencyKey(key: string) {
    return this.store.getByIdempotencyKey(key);
  }
  replay<T>(reduce: (value: T, event: Envelope) => T, initial: T) {
    return this.store.replay(reduce, initial);
  }
  grant(identity: Binding, plan?: AttemptPlan) {
    if (this.closed) throw new Error('Writer closed');
    const binding = bindingSchema.parse(identity);
    const key = workerKey(binding);
    const { view } = this.readSubmissions();
    if (!view.runs.has(binding.run_id)) throw new Error('Unknown run');
    const prior = view.leases.get(key);
    if (prior && prior.lease_generation >= binding.lease_generation)
      throw new Error('Stale lease generation');
    const event = plan
      ? { event_type: 'AttemptStarted', payload: { ...attemptPlan.parse(plan), binding } }
      : { event_type: 'LeaseGranted', payload: binding };
    this.append({
      ...event,
      stream_id: binding.run_id,
      idempotency_key: 'lease/' + binding.attempt_id,
    });
    for (const [token, old] of this.tokens) if (workerKey(old) === key) this.tokens.delete(token);
    const token = randomBytes(32).toString('hex');
    this.tokens.set(token, binding);
    return token;
  }
  revoke(attemptId: string) {
    for (const [token, binding] of this.tokens)
      if (binding.attempt_id === attemptId) this.tokens.delete(token);
  }
  submit(token: string, tool: Tool, args: unknown) {
    const binding = this.tokens.get(token);
    if (!binding) throw new Error('Invalid or stale attempt token');
    return callTool(this, this.readSubmissions, binding, tool, args);
  }
  async listen(socketParent = this.directory) {
    if (this.closed || this.server) throw new Error('Writer closed or already listening');
    if (process.platform === 'win32') this.endpoint = '\\\\.\\pipe\\radar-' + randomUUID();
    else {
      // mkdtemp creates a fresh 0700 directory; another workspace cannot replace its socket.
      this.socketDir = mkdtempSync(join(socketParent, '.ipc-'));
      this.endpoint = join(this.socketDir, 'w.sock');
      if (Buffer.byteLength(this.endpoint) > 103) throw new Error('Workspace socket path too long');
    }
    const server = createServer((socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      void this.serve(socket);
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.endpoint, resolve);
    });
    return this.endpoint;
  }
  private async serve(socket: Socket) {
    let response;
    try {
      const request = requestSchema.parse(await receiveFrame(socket));
      if (!Object.hasOwn(toolInputs, request.tool)) throw new Error('Unknown tool');
      const result = this.submit(request.token, request.tool as Tool, request.args);
      response = { version: ipcVersion, ok: true, result };
    } catch (error) {
      response = {
        version: ipcVersion,
        ok: false,
        error:
          error instanceof z.ZodError
            ? 'Invalid IPC version, request or tool arguments'
            : error instanceof Error
              ? error.message
              : 'Submission failed',
      };
    }
    if (!socket.destroyed) socket.end(encodeFrame(response));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.tokens.clear();
    this.listeners.clear();
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
    if (this.socketDir) rmSync(this.socketDir, { force: true, recursive: true });
    this.store.close();
  }
}
