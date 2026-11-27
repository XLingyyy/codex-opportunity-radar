import {
  BackendError,
  classify,
  denial,
  type Protocol,
  type Method,
  type Wire,
} from './protocol.js';
import { launch, killTree, type Command } from './process.js';
import { StderrTail } from './stderr.js';
import type { Binding } from '@radar/contracts';
import { guardThreadItems } from './policy.js';

const listMethods = new Set<Method>([
  'mcpServerStatus/list',
  'hooks/list',
  'skills/list',
  'permissionProfile/list',
]);
export interface Audit {
  action: 'denied' | 'ignored';
  method: string;
}
export class AppServerClient {
  readonly child;
  readonly closed: Promise<void>;
  private reaping?: Promise<void>;
  private fault?: BackendError;
  private expired = new Set<number>();
  private pending = new Map<
    number,
    {
      method: Method;
      resolve: (v: Wire) => void;
      reject: (e: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private next = 0;
  private gatewayEnvironment?: string | null;
  private earlyEnvironment?: string;
  private acceptsEnvironment = (id: string) => {
    if (this.gatewayEnvironment !== undefined) return id === this.gatewayEnvironment;
    // Resumed history may arrive before the thread-scoped inventory.
    this.earlyEnvironment ??= id;
    return this.earlyEnvironment === id;
  };
  verifyGatewayEnvironment(id: string | null) {
    if (this.earlyEnvironment !== undefined && this.earlyEnvironment !== id) {
      const error = new BackendError('policy_violation', 'mcpToolCall');
      this.fail(error);
      throw error;
    }
    this.gatewayEnvironment = id;
  }
  constructor(
    cmd: Command,
    private readonly protocol: Protocol,
    cwd: string,
    overrides: string[],
    private readonly receive: (method: string, params: Wire) => void,
    private readonly onFailure: (error: BackendError) => void,
    private readonly audit: (entry: Audit) => void = () => {},
    private readonly timeout?: number,
    receipt?: string,
    scratch = cwd,
    private readonly role?: Binding['role'],
    private readonly variant?: Binding['variant'],
  ) {
    this.child = launch(
      cmd,
      cwd,
      ['app-server', '--listen', 'stdio://', ...overrides],
      receipt,
      scratch,
    );
    this.closed = new Promise((resolve) => this.child.once('close', () => resolve()));
    const stderr = new StderrTail();
    this.child.stderr.on('data', (chunk: Buffer) => stderr.write(chunk));
    let exiting = false;
    const crash = async (message: string) => {
      if (exiting || this.fault) return;
      exiting = true;
      for (const p of this.pending.values()) clearTimeout(p.timer);
      // The owner's IPC exit notice can precede its last stderr bytes. Reaping also
      // closes inherited handles so we can read the tail after the streams drain.
      await this.reap().catch(() => {});
      const detail = stderr.diagnostic();
      this.fail(new BackendError('crash', detail ? message + '\nstderr: ' + detail : message));
    };
    this.child.on('error', () => void crash('Could not start app-server'));
    this.child.on('exit', () => void crash('App-server exited'));
    this.child.on('message', () => void crash('Owned app-server exited'));
    this.child.stdin.on('error', () => void crash('App-server input closed'));
    let pending = Buffer.alloc(0);
    this.child.stdout.on('data', (chunk: Buffer) => {
      if (this.fault) return;
      try {
        pending = Buffer.concat([pending, chunk]);
        let end;
        while ((end = pending.indexOf(10)) !== -1) {
          if (end > 8 * 1024 * 1024) throw new Error('Frame too large');
          const line = new TextDecoder('utf-8', { fatal: true }).decode(pending.subarray(0, end));
          pending = pending.subarray(end + 1);
          this.message(JSON.parse(line));
        }
        if (pending.length > 8 * 1024 * 1024) throw new Error('Frame too large');
      } catch (e) {
        this.fail(
          e instanceof BackendError ? e : new BackendError('protocol', 'Invalid stdio frame'),
        );
      }
    });
  }
  private fail(error: BackendError, notify = true) {
    if (this.fault) return;
    this.fault = error;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
    this.expired.clear();
    if (notify) this.onFailure(error);
  }
  private send(value: Wire) {
    this.child.stdin.write(JSON.stringify(value) + '\n');
  }
  private message(msg: Wire) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new Error('Expected object');
    const id = 'id' in msg;
    if (id && typeof msg.id !== 'string' && !Number.isSafeInteger(msg.id))
      throw new Error('Invalid id');
    if ('method' in msg) {
      if (typeof msg.method !== 'string' || 'result' in msg || 'error' in msg)
        throw new Error('Invalid method');
      const method = msg.method;
      if (id) {
        this.send({ id: msg.id, ...denial(method) });
        this.audit({ action: 'denied', method: method.slice(0, 128) });
        this.protocol.serverRequest(method, msg);
        return;
      }
      if (this.role)
        guardThreadItems(this.role, method, msg.params, this.variant, this.acceptsEnvironment);
      if (this.protocol.notification(method, msg)) this.receive(method, msg.params);
      else this.audit({ action: 'ignored', method: method.slice(0, 128) });
      return;
    }
    if (!id || 'result' in msg === 'error' in msg) throw new Error('Unexpected response');
    if (
      'error' in msg &&
      (!msg.error || !Number.isSafeInteger(msg.error.code) || typeof msg.error.message !== 'string')
    )
      throw new Error('Invalid RPC error');
    // A timed-out list call can still reply after its replacement has been sent.
    if (this.expired.delete(msg.id)) return;
    const p = this.pending.get(msg.id);
    if (!p) throw new Error('Unexpected response');
    if (this.role && 'result' in msg)
      guardThreadItems(this.role, p.method, msg.result, this.variant, this.acceptsEnvironment);
    const result = 'result' in msg ? this.protocol.response(p.method, msg.result) : null;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (result) p.resolve(result);
    else p.reject(classify(p.method, msg.error));
  }
  request(method: Method, params: Wire): Promise<Wire> {
    if (this.fault) return Promise.reject(this.fault);
    const list = listMethods.has(method);
    const timeout =
      this.timeout ??
      (list || method === 'config/read' || method === 'thread/read' ? 60000 : 15000);
    return new Promise((resolve, reject) => {
      const requestParams = list ? structuredClone(params) : params;
      const sendAttempt = (canRetry: boolean) => {
        const id = ++this.next;
        const timer = setTimeout(() => {
          if (canRetry) {
            this.pending.delete(id);
            this.expired.add(id);
            sendAttempt(false);
          } else {
            this.fail(new BackendError('timeout', 'Timed out waiting for ' + method));
          }
        }, timeout);
        this.pending.set(id, { method, resolve, reject, timer });
        this.send({ method, id, params: requestParams });
      };
      sendAttempt(list);
    });
  }
  async initialize() {
    const info = await this.request('initialize', {
      clientInfo: { name: 'opportunity_radar', title: 'Opportunity Radar', version: '0.1.0' },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    this.send({ method: 'initialized' });
    return info;
  }
  private reap() {
    if (!this.reaping) {
      this.reaping = killTree(this.child, this.closed).catch((error) => {
        this.reaping = undefined;
        throw error;
      });
    }
    return this.reaping;
  }
  stop() {
    this.fail(new BackendError('crash', 'App-server stopped'), false);
    return this.reap();
  }
}
