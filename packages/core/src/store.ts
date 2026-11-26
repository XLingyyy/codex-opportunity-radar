import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { eventSchema, manifestSchema, type Envelope, type WorkspaceManifest } from '@radar/contracts';

export type Append = Pick<Envelope, 'stream_id'|'event_type'|'idempotency_key'|'payload'> & {causation_id?: string | null};
export interface EventStore {
  append(input: Append): Envelope;
  readFrom(seq: number): Envelope[];
  replay<T>(reduce: (acc: T, e: Envelope) => T, initial: T): T;
  getByIdempotencyKey(key: string): Envelope | undefined;
}
export function scopedKey(scope: {workspace_id: string; run_id: string; role: string; worker_id: string; attempt_id: string}, key: string) {
  return JSON.stringify([scope.workspace_id, scope.run_id, scope.role, scope.worker_id, scope.attempt_id, key]);
}

function syncDirectory(dir: string) {
  // Windows lacks a portable directory fsync in Node. All regular files are flushed.
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function writeDurable(path: string, data: string | Buffer) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
}

function takeLock(path: string) {
  try { writeDurable(path, JSON.stringify({host: hostname(), pid: process.pid})); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  let message = 'Workspace writer lock exists';
  try {
    const owner = JSON.parse(readFileSync(path,'utf8'));
    if (owner.host === hostname() && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
      try { process.kill(owner.pid, 0); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') message = 'Stale writer lock';
      }
    }
  } catch { /* A partially initialized or unreadable lock must also exclude writers. */ }
  throw new Error(message + '; stop all workspace writers before moving writer.lock aside offline');
}

export class JsonlEventStore implements EventStore {
  private readonly events: Envelope[] = [];
  private readonly byKey = new Map<string, Envelope>();
  private readonly eventIds = new Set<string>();
  private fd = -1;
  private closed = false;
  private failed = false;
  private constructor(private readonly dir: string) {}

  static open(directory: string) {
    const dir = resolve(directory);
    mkdirSync(dir, {recursive: true});
    const lock = join(dir, 'writer.lock');
    takeLock(lock);
    const store = new JsonlEventStore(dir);
    try { store.load(); return store; }
    catch (error) { store.close(); throw error; }
  }

  private load() {
    const manifestPath = join(this.dir, 'manifest.json');
    const manifest = existsSync(manifestPath)
      ? manifestSchema.parse(JSON.parse(readFileSync(manifestPath,'utf8'))) : undefined;
    if (manifest && [manifest.format_version, manifest.min_reader_version, manifest.min_writer_version, manifest.projection_version].some(v => v > 1)) {
      throw new Error('Unsupported workspace version');
    }
    const path = join(this.dir, 'events.jsonl');
    this.fd = openSync(path, 'a+', 0o600);
    const bytes = readFileSync(this.fd);
    const end = bytes.lastIndexOf(10) + 1;
    const decoder = new TextDecoder('utf-8', {fatal: true});
    const lines = decoder.decode(bytes.subarray(0,end)).split('\n');
    lines.pop();
    for (const line of lines) {
      const event = eventSchema.parse(JSON.parse(line));
      if (event.seq !== this.events.length + 1 || this.eventIds.has(event.event_id) || this.byKey.has(event.idempotency_key)) {
        throw new Error('Invalid event sequence, duplicate ID or key');
      }
      this.index(event);
    }
    if (manifest && manifest.last_committed_seq > this.events.length) throw new Error('Committed events missing from log');
    if (bytes.length > end) {
      writeDurable(join(this.dir, 'quarantine-' + randomUUID() + '.bin'), bytes.subarray(end));
      syncDirectory(this.dir);
      // Windows append handles do not grant truncation rights. Hold the same
      // workspace lock throughout recovery and retain append-only writes afterwards.
      const repair = openSync(path, 'r+');
      try { ftruncateSync(repair, end); fsyncSync(repair); } finally { closeSync(repair); }
    }
    if (!manifest || manifest.last_committed_seq !== this.events.length) this.saveManifest();
  }

  private saveManifest() {
    const manifest: WorkspaceManifest = {format_version: 1, min_reader_version: 1, min_writer_version: 1,
      projection_version: 1, last_committed_seq: this.events.length};
    const tmp = join(this.dir, 'manifest-' + randomUUID() + '.tmp');
    writeDurable(tmp, JSON.stringify(manifest) + '\n');
    renameSync(tmp, join(this.dir,'manifest.json'));
    syncDirectory(this.dir);
  }
  private index(event: Envelope) {
    this.events.push(event);
    this.byKey.set(event.idempotency_key,event);
    this.eventIds.add(event.event_id);
  }
  append(input: Append): Envelope {
    if (this.closed || this.failed) throw new Error('Writer unavailable; reopen to recover');
    const existing = this.byKey.get(input.idempotency_key);
    if (existing) {
      if (existing.stream_id !== input.stream_id || existing.event_type !== input.event_type ||
          existing.causation_id !== (input.causation_id ?? null) || !isDeepStrictEqual(existing.payload,input.payload)) {
        throw new Error('Idempotency conflict');
      }
      return structuredClone(existing);
    }
    const event = eventSchema.parse({...input, event_id: randomUUID(), seq: this.events.length + 1,
      event_version: 1, recorded_at: new Date().toISOString(), causation_id: input.causation_id ?? null});
    try {
      writeFileSync(this.fd, JSON.stringify(event) + '\n', 'utf8');
      fsyncSync(this.fd);
      this.index(event);
      this.saveManifest();
    } catch (error) { this.failed = true; throw error; }
    return structuredClone(event);
  }
  readFrom(seq: number) {
    if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('Invalid starting sequence');
    return structuredClone(this.events.slice(Math.max(0,seq - 1)));
  }
  replay<T>(reduce: (acc: T, e: Envelope) => T, initial: T): T {
    return this.events.reduce((acc, event) => reduce(acc, structuredClone(event)), initial);
  }
  getByIdempotencyKey(key: string) { return structuredClone(this.byKey.get(key)); }
  close() {
    if (this.closed) return;
    this.closed = true;
    try { if (this.fd >= 0) closeSync(this.fd); }
    finally { unlinkSync(join(this.dir,'writer.lock')); }
  }
}
