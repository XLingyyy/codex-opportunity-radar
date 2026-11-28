import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it } from 'vitest';
import expected from '../../../fixtures/projection-expected.json' with { type: 'json' };
import { fixtureEvents } from '@radar/mock-api';
import { WorkspaceWriter, emptyProjection, project, followProjection } from '@radar/core';

let dir: string;
let store: WorkspaceWriter;
beforeEach(() => {
  const root = resolve('workspace', 'tests');
  mkdirSync(root, { recursive: true });
  dir = mkdtempSync(join(root, '事件 存储-'));
  store = WorkspaceWriter.open(dir);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const entry = {
  stream_id: 'S',
  event_type: 'Example',
  idempotency_key: 'example',
  payload: { text: '合成记录' },
};
it('allocates monotonic sequence, compares payloads structurally and isolates returned objects', () => {
  const event = store.append(entry);
  event.payload = null;
  expect(store.append({ ...entry, payload: { text: '合成记录' } })).toEqual(
    store.getByIdempotencyKey('example'),
  );
  expect(() => store.append({ ...entry, payload: null })).toThrow(/conflict/i);
  expect(store.append({ ...entry, idempotency_key: 'next' }).seq).toBe(2);
  store.close();
  store = WorkspaceWriter.open(dir);
  expect(store.readFrom(2).map((e) => e.seq)).toEqual([2]);
  expect(store.readFrom(1)[0]?.payload).toEqual(entry.payload);
  expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).last_committed_seq).toBe(2);
});
it('quarantines exact torn UTF-8 bytes and only replays complete JSONL records', () => {
  const original = store.append(entry);
  store.close();
  const torn = Buffer.from([123, 34, 0xe4, 0xb8]);
  appendFileSync(join(dir, 'events.jsonl'), torn);
  store = WorkspaceWriter.open(dir);
  const quarantine = readdirSync(dir).filter((f) => f.startsWith('quarantine-'));
  expect(quarantine).toHaveLength(1);
  expect(readFileSync(join(dir, quarantine[0]!))).toEqual(torn);
  expect(store.readFrom(0)).toEqual([original]);
  expect(store.append({ ...entry, idempotency_key: 'after-tail' }).seq).toBe(2);
  store.close();
  store = WorkspaceWriter.open(dir);
  expect(store.readFrom(1)).toHaveLength(2);
});
it('refuses corruption inside complete records and preserves the original bytes', () => {
  store.close();
  const path = join(dir, 'events.jsonl');
  writeFileSync(path, 'broken\nfragment');
  expect(() => WorkspaceWriter.open(dir)).toThrow();
  expect(readFileSync(path, 'utf8')).toBe('broken\nfragment');
});
it('excludes a second writer; recovers a dead local PID and rejects ambiguous or remote owners', () => {
  expect(() => WorkspaceWriter.open(dir)).toThrow(/writer lock exists/);
  store.close();
  const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  expect(child.status).toBe(0);
  const path = join(dir, 'writer.lock');
  writeFileSync(path, JSON.stringify({ host: hostname(), pid: child.pid }));
  store = WorkspaceWriter.open(dir);
  expect(store.readFrom(1)[0]).toMatchObject({
    event_type: 'WriterLockRecovered',
    payload: { host: hostname(), pid: child.pid },
  });
  expect(store.append(entry).seq).toBe(2);
  store.close();
  for (const invalid of ['{', JSON.stringify({ host: 'foreign-host', pid: 1 })]) {
    writeFileSync(path, invalid);
    expect(() => WorkspaceWriter.open(dir)).toThrow(/manually/);
  }
});
it('repairs a lagging manifest; refuses missing committed records and future formats', () => {
  store.append(entry);
  store.close();
  const path = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...manifest, last_committed_seq: 0 }));
  store = WorkspaceWriter.open(dir);
  expect(JSON.parse(readFileSync(path, 'utf8')).last_committed_seq).toBe(1);
  store.close();
  writeFileSync(path, JSON.stringify({ ...manifest, min_writer_version: 2 }));
  expect(() => WorkspaceWriter.open(dir)).toThrow(/version/);
  writeFileSync(path, JSON.stringify({ ...manifest, last_committed_seq: 2 }));
  expect(() => WorkspaceWriter.open(dir)).toThrow(/missing/);
});
it('never exposes a partially advanced view after a rejected durable event', () => {
  const read = followProjection(store);
  expect(read().runs.size).toBe(0);
  store.append(entry);
  expect(() => read()).toThrow(/Unsupported event/);
  expect(() => read()).toThrow(/Unsupported event/);
});

it('rebuilds the seven-screen fixture from persisted events against independent expected values', () => {
  for (const { stream_id, event_type, idempotency_key, payload } of fixtureEvents())
    store.append({ stream_id, event_type, idempotency_key, payload });
  store.close();
  store = WorkspaceWriter.open(dir);
  const view = store.replay(project, emptyProjection());
  const opportunities = [...view.opportunities.values()];
  expect(opportunities.map((o) => o.title)).toEqual(expected.opportunities);
  expect(opportunities[0]?.latest_run_id).toBe(expected.latest_run);
  const run = view.runs.get(expected.latest_run)!;
  expect(run.state).toBe(expected.state);
  expect(run.stages).toEqual(expected.stages);
  expect(run.coverage).toEqual(expected.coverage);
  const assessments = run.evidence.map((e) => e.assessment);
  expect([
    assessments.filter((a) => a.quote_match_status === 'matched').length,
    assessments.filter((a) => a.capture_status === 'search_snippet_only').length,
    assessments.filter((a) => a.capture_status === 'login_required').length,
    assessments.filter((a) => a.quote_match_status === 'quote_mismatch').length,
  ]).toEqual(expected.verification);
  expect(run.research?.card?.numbers.map((n) => n.kind)).toEqual(expected.metrics);
  expect([...view.tasks.values()].map((t) => t.status)).toEqual(expected.tasks);
  expect(view.materials.size).toBe(1);
  expect(() =>
    project(view, { ...store.readFrom(1)[0]!, event_type: 'UnknownBusinessFact' }),
  ).toThrow(/Unsupported/);
});
