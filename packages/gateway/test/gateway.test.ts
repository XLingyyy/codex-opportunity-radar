import { rmSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceWriter, emptyProjection, project } from '@radar/core';
import { evidenceAckSchema } from '@radar/contracts';

import { binding, createWorkspace, grant, proposal } from './support.js';

let dir: string;
let token: string;
let store: WorkspaceWriter;
beforeEach(() => {
  ({ dir, store, token } = createWorkspace());
});
afterEach(() => {
  vi.useRealTimers();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const submit = (raw: unknown) => store.submit(token, 'submit_evidence', raw);
it('recovers two exact committed ACKs and sources after reopen and lost response', () => {
  const claimed_observed_at = '2026-11-25T12:00:00Z';
  const first = evidenceAckSchema.parse(submit({ ...proposal, claimed_observed_at }));
  const second = evidenceAckSchema.parse(submit({ ...proposal, idempotency_key: 'client-2' }));
  expect(first).toEqual({
    submission_status: 'committed',
    evidence_id: expect.any(String),
    verification_status: 'pending',
    commit_seq: expect.any(Number),
  });
  expect(second.commit_seq).toBe(first.commit_seq + 1);
  expect(submit({ ...proposal, idempotency_key: 'client-2' })).toEqual(second);
  expect(store.submit(token, 'read_evidence', { id: first.evidence_id })).toMatchObject({
    evidence_id: first.evidence_id,
  });
  const obs = store.replay(project, emptyProjection()).evidence.get(first.evidence_id)!;
  expect(obs.program.observed_at).toBeNull();
  expect(obs.model_proposal.claimed_observed_at).toBe(claimed_observed_at);
  expect(obs.program.commit_seq).toBe(first.commit_seq);
  store.close();
  store = WorkspaceWriter.open(dir);
  expect(store.replay(project, emptyProjection()).evidence.size).toBe(2);
});
it('isolates returned evidence and reads only new committed events after grant', () => {
  const reads = vi.spyOn(store, 'readFrom');
  const replay = vi.spyOn(store, 'replay');
  const { evidence_id } = evidenceAckSchema.parse(
    submit({
      ...proposal,
      proposed_type: 'pain_signal',
      excerpt: 'original',
      buyer_voice: { kind: 'reason', quote: 'original' },
    }),
  );
  function read() {
    return store.submit(token, 'read_evidence', { id: evidence_id }) as {
      model_proposal: { buyer_voice: { quote: string } };
    };
  }
  read().model_proposal.buyer_voice.quote = 'changed';
  expect(read().model_proposal.buyer_voice.quote).toBe('original');
  expect(replay).not.toHaveBeenCalled();
  expect(reads.mock.calls.length).toBeGreaterThan(0);
  expect(reads.mock.calls.every(([seq]) => seq > 1)).toBe(true);
});

it('returns the original receipt for equivalent reordered input and conflicts on different content or tool', () => {
  const first = submit(proposal);
  expect(submit(Object.fromEntries(Object.entries(proposal).reverse()))).toEqual(first);
  expect(() => submit({ ...proposal, excerpt: '不同' })).toThrow(/conflict/i);
  expect(() =>
    store.submit(token, 'request_finish', {
      idempotency_key: proposal.idempotency_key,
      reason: 'done',
      evidence_refs: [],
    }),
  ).toThrow(/conflict/i);
});
it('rejects injected ownership and forged program fields, including a stale attempt after renewal', () => {
  for (const key of [
    'workspace',
    'run',
    'run_id',
    'role',
    'attempt_id',
    'lease_generation',
    'observed_at',
    'verified',
    'committed_at',
    'evidence_id',
  ]) {
    expect(() => submit({ ...proposal, [key]: 'forged' })).toThrow();
  }
  submit(proposal);
  const newer = { ...binding, attempt_id: 'try-2', lease_generation: 2 };
  const nextToken = grant(store, newer);
  expect(() => submit(proposal)).toThrow(/stale/);
  const next = store.submit(nextToken, 'submit_evidence', proposal);
  expect(next).toHaveProperty('commit_seq');
  expect(store.replay(project, emptyProjection()).evidence.size).toBe(2);
});
it.each([
  'file:///notes',
  'javascript:void(0)',
  'data:text/plain,example',
  'https://user:pass@forum.example/',
  'https://demo.example/?access_token=fake',
  'https://demo.example/?X-Amz-Signature=fake',
  'http://127.1',
  'http://0x7f000001',
  'http://localhost.',
  'http://172.16.0.1',
  'http://10.0.0.1',
  'http://192.168.1.1',
  'http://169.254.169.254',
  'http://[::1]',
  'http://[::ffff:127.0.0.1]',
  'http://[fd00::1]',
])('rejects URL %s', (url) => {
  expect(() => submit({ ...proposal, source_url: url })).toThrow(/URL/);
});
it('enforces per-field and total UTF-8 limits, references and current stage', () => {
  expect(() => submit({ ...proposal, excerpt: 'a'.repeat(4097) })).toThrow();
  expect(() =>
    submit({ ...proposal, excerpt: '示'.repeat(4000), context: '例'.repeat(4000) }),
  ).toThrow(/large/);
  expect(() => submit({ ...proposal, reason_refs: ['E-fake'] })).toThrow(/reference/);
  store.append({
    stream_id: binding.run_id,
    event_type: 'RunCancelled',
    idempotency_key: 'cancel',
    payload: { reason: 'test' },
  });
  expect(() => submit(proposal)).toThrow(/stage/);
});
it('tracks gaps and completion requests without advancing the stage; rejects cross-run evidence reads', () => {
  const receipt = submit(proposal);
  if (!('evidence_id' in receipt) || !receipt.evidence_id) throw new Error('Missing evidence');
  const evidence_refs = [receipt.evidence_id];
  store.submit(token, 'report_gap', {
    idempotency_key: 'gap',
    message: '缺少价格',
    next_action: '查找公开报价',
    evidence_refs,
  });
  store.submit(token, 'request_finish', {
    idempotency_key: 'finish',
    reason: '到上限',
    evidence_refs,
  });
  expect(store.replay(project, emptyProjection()).runs.get(binding.run_id)?.state).toBe('surfing');
  const foreign = { ...binding, attempt_id: 'foreign-attempt', run_id: 'RUN-0412' };
  const foreignToken = grant(store, foreign);
  store.append({
    stream_id: foreign.run_id,
    event_type: 'StageChanged',
    idempotency_key: 'active',
    payload: { stage_id: 'surfing', state: 'surfing', status: 'running' },
  });
  expect(() => store.submit(foreignToken, 'read_evidence', { id: receipt.evidence_id })).toThrow(
    /reference/,
  );
});
it('rebuilds the rolling window on reopen and expires the oldest timestamp after a clock rollback', () => {
  const start = Date.UTC(2030, 0, 1);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(start + 1000);
  submit(proposal);
  vi.setSystemTime(start);
  submit({ ...proposal, idempotency_key: 'oldest' });
  vi.setSystemTime(start + 1000);
  for (let i = 2; i < 30; i++) submit({ ...proposal, idempotency_key: 'recent-' + i });
  store.close();
  store = WorkspaceWriter.open(dir);
  token = store.grant({ ...binding, attempt_id: 'renewed', lease_generation: 2 });
  vi.setSystemTime(start + 59_999);
  expect(() => submit(proposal)).toThrow(/rate limit/);
  vi.setSystemTime(start + 60_000);
  expect(submit(proposal)).toHaveProperty('evidence_id');
  expect(() => submit({ ...proposal, idempotency_key: 'over' })).toThrow(/rate limit/);
});

it('enforces the rolling rate limit across calls, allowing ACK retries at the limit', () => {
  const first = submit(proposal);
  for (let i = 1; i < 30; i++) submit({ ...proposal, idempotency_key: 'rate-' + i });
  expect(() => submit({ ...proposal, idempotency_key: 'extra' })).toThrow(/rate limit/);
  expect(submit(proposal)).toEqual(first);
});
