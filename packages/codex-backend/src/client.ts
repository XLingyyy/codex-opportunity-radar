import {
  BackendError,
  classify,
  denial,
  notification,
  response,
  serverRequest,
  type Method,
  type Wire,
} from './protocol.js';
import { launch, killTree, type Command } from './process.js';
import { StderrTail } from './stderr.js';
export interface Audit {
  action: 'denied' | 'ignored';
  method: string;
}
export class AppServerClient {
  readonly child;
  readonly closed: Promise<void>;
  private reaping?: Promise<void>;
  private fault?: BackendError;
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
  constructor(
    cmd: Command,
    cwd: string,
    overrides: string[],
    private readonly receive: (method: string, params: Wire) => void,
    private readonly onFailure: (error: BackendError) => void,
    private readonly audit: (entry: Audit) => void = () => {},
    private readonly timeout = 15000,
    receipt?: string,
    scratch = cwd,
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
        serverRequest(method, msg);
        return;
      }
      if (notification(method, msg)) this.receive(method, msg.params);
      else this.audit({ action: 'ignored', method: method.slice(0, 128) });
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p || !id || 'result' in msg === 'error' in msg) throw new Error('Unexpected response');
    if (
      'error' in msg &&
      (!msg.error || !Number.isSafeInteger(msg.error.code) || typeof msg.error.message !== 'string')
    )
      throw new Error('Invalid RPC error');
    const result = 'result' in msg ? response(p.method, msg.result) : null;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (result) p.resolve(result);
    else p.reject(classify(p.method, msg.error));
  }
  request(method: Method, params: Wire): Promise<Wire> {
    if (this.fault) return Promise.reject(this.fault);
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(new BackendError('timeout', 'Timed out waiting for ' + method)),
        this.timeout,
      );
      this.pending.set(id, { method, resolve, reject, timer });
      this.send({ method, id, params });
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
