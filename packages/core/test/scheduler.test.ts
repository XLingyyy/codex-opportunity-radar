import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  Scheduler,
  WorkspaceWriter,
  loadRules,
  type WorkOrder,
  type WorkerLauncher,
} from '@radar/core';
import { defaultConfig } from '@radar/mock-api';
import {
  evidenceAckSchema,
  eventSchema,
  scheduleEvents,
  researchSchema,
  type Tool,
  type Envelope,
  type RunConfig,
} from '@radar/contracts';
import { proposal } from '../../gateway/test/support.js';

import { applyEvents, emptySchedule } from '../src/schedule-view.js';
import { roleFixture, injection } from './role-fixtures.mjs';
class FakeLauncher implements WorkerLauncher {
  live = new Map<string, WorkOrder>();
  history: WorkOrder[] = [];
  cancelled: string[] = [];
  killed: string[] = [];
  peak = 0;
  quota = false;
  start(order: WorkOrder) {
    if (this.quota) return 'limited' as const;
    expect([...this.live.values()].some((active) => active.thread_id === order.thread_id)).toBe(
      false,
    );
    this.live.set(order.binding.attempt_id, order);
    this.history.push(order);
    this.peak = Math.max(this.peak, this.live.size);
  }
  requestCancel(binding: WorkOrder['binding']) {
    this.cancelled.push(binding.attempt_id);
  }
  forceStopTree(binding: WorkOrder['binding']) {
    this.killed.push(binding.attempt_id);
    this.live.delete(binding.attempt_id);
    return true;
  }
  confirmedStopped(binding: WorkOrder['binding']) {
    return !this.live.has(binding.attempt_id);
  }
}
const config = (): RunConfig => {
  const base = defaultConfig();
  if (base.mode !== 'deep_dive') throw new Error('Invalid fixture');
  const { opportunity_id, mode, ...options } = base;
  return {
    ...options,
    mode: 'discovery',
    topic: '合成主题',
    surfers: 1,
    targets: { sources: 1, channels: 0, buyers: 0, counterevidence: 0 },
  };
};
let dir: string;
let writer: WorkspaceWriter;
let launcher: FakeLauncher;
let scheduler: Scheduler;
let time: number;
const open = () =>
  new Scheduler({ ws: writer }, launcher, { now: () => time, automaticTimer: false });
beforeEach(() => {
  const root = resolve('workspace/tests');
  mkdirSync(root, { recursive: true });
  dir = mkdtempSync(join(root, 'schedule-'));
  writer = WorkspaceWriter.open(dir);
  launcher = new FakeLauncher();
  time = 1000;
  scheduler = open();
});
afterEach(() => {
  scheduler.close();
  writer.close();
  rmSync(dir, { force: true, recursive: true });
});
const jobs = () => [...launcher.live.values()];
const submit = (order: WorkOrder, url = proposal.source_url) =>
  evidenceAckSchema.parse(
    writer.submit(order.token, 'submit_evidence', { ...proposal, source_url: url }),
  );
function finish(
  order: WorkOrder,
  outcome: 'completed' | 'failed' | 'blocked' | 'limited' = 'completed',
) {
  launcher.live.delete(order.binding.attempt_id);
  scheduler.settle('ws', order.binding.attempt_id, outcome, roleFixture(order));
}
function drain() {
  for (let step = 0; jobs().length; step++) {
    if (step > 40) throw new Error('Unbounded run');
    finish(jobs()[0]!);
  }
}
function restart() {
  scheduler.close();
  writer.close();
  writer = WorkspaceWriter.open(dir);
  scheduler = open();
}
const events = (name: string) => writer.readFrom(1).filter((event) => event.event_type === name);
it('runs five surfers in three slots, freezes actual submissions and reveals only after both results', () => {
  const run = scheduler.start('ws', { ...config(), surfers: 5 });
  expect(jobs()).toHaveLength(3);
  const first = jobs()[0]!;
  const ack = submit(first, 'https://forum.example/post?id=42&utm_source=synthetic');
  const excluded = submit(jobs()[1]!, 'https://forum.example/post?id=42');
  finish(first);
  expect(() => submit(first)).toThrow(/stale/);
  finish(jobs()[0]!, 'failed');
  for (const order of jobs()) finish(order);
  const pair = jobs();
  expect(pair.map((order) => order.binding.stage_id)).toEqual(['roundtable', 'blind-review']);
  expect(pair[0]!.evidence_snapshot_id).toBe(pair[1]!.evidence_snapshot_id);
  expect(pair[1]!.input_artifacts).toEqual([]);
  expect(pair[1]!.evidence_ids).toEqual([ack.evidence_id]);
  const snapshot = scheduleEvents.EvidenceSnapshotFrozen.parse(
    events('EvidenceSnapshotFrozen')[0]!.payload,
  );
  expect(snapshot.absent_workers).toEqual(['surfer-2']);
  expect(snapshot.content_hash).toBe(
    createHash('sha256').update(JSON.stringify(pair[0]!.evidence)).digest('hex'),
  );
  expect(pair[1]!.evidence).toEqual(pair[0]!.evidence);
  expect(pair[1]!.artifacts).toEqual([]);
  finish(pair[0]!);
  expect(events('ReviewRevealed')).toHaveLength(0);
  const read = (id: string) => writer.submit(pair[1]!.token, 'read_evidence', { id });
  expect(read(ack.evidence_id)).toEqual(pair[1]!.evidence[0]);
  expect(() => read(excluded.evidence_id)).toThrow(/reference/);
  expect(() => read(events('AttemptSettled').at(-1)!.event_id)).toThrow(/reference/);
  finish(pair[1]!);
  expect(jobs()[0]!.input_artifacts).toHaveLength(2);
  expect(jobs()[0]!.artifacts).toHaveLength(2);
  drain();
  const current = scheduler.inspect('ws', run);
  expect(current.run.state).toBe('awaiting-decision');
  expect(current.run.surf_result).toEqual({ outcome: 'covered', coverage_met: true });
  expect(current.rounds).toHaveLength(1);
  const reviewer = current.attempts.find((attempt) => attempt.binding.role === 'reviewer')!;
  const result = writer.readFrom(1).find((event) => event.event_id === reviewer.end!.resultId)!;
  expect(result.seq).toBeLessThan(events('ReviewRevealed')[0]!.seq);
  expect(launcher.peak).toBe(3);
});
it('stops after two stagnant rounds and passes the counted gaps into a fresh thread', () => {
  const run = scheduler.start('ws', config());
  const first = jobs()[0]!;
  writer.submit(first.token, 'report_gap', {
    idempotency_key: 'gap',
    message: '缺少公开报价',
    next_action: '寻找公开报价',
    evidence_refs: [],
  });
  finish(first);
  const second = jobs()[0]!;
  expect(second.thread_id).not.toBe(first.thread_id);
  expect(second.gaps).toEqual(['sources 0/1', '寻找公开报价']);
  finish(second);
  drain();
  const current = scheduler.inspect('ws', run);
  expect(current.rounds.map((round) => round.stagnant)).toEqual([1, 2]);
  expect(current.run.surf_result).toEqual({ outcome: 'exhausted', coverage_met: false });
  expect(current.run.stages['launch-research']).toBe('completed');
  expect(current.run.research?.card.launch_plan).toBe('因证据不足未运行');
  expect(current.attempts.some((a) => a.binding.variant === 'd2')).toBe(false);
});
it('stops at three rounds despite growth and preserves distinct non-tracking query parameters', () => {
  const base = config();
  const run = scheduler.start('ws', { ...base, targets: { ...base.targets, sources: 5 } });
  for (let round = 1; round <= 3; round++) {
    const order = jobs()[0]!;
    submit(order, 'https://forum.example/post?id=' + round);
    finish(order);
  }
  expect(scheduler.inspect('ws', run).rounds.map((round) => round.coverage.sources)).toEqual([
    1, 2, 3,
  ]);
  expect(scheduler.inspect('ws', run).run.surf_result?.outcome).toBe('exhausted');
});
it.each(['failed', 'blocked'] as const)('records a %s surfing outcome', (outcome) => {
  const run = scheduler.start('ws', config());
  finish(jobs()[0]!, outcome);
  expect(scheduler.inspect('ws', run).run.surf_result).toEqual({ outcome, coverage_met: false });
  expect(scheduler.inspect('ws', run).run.state).toBe(
    outcome === 'failed' ? 'failed' : 'roundtable',
  );
});
it('pauses, drains the owned turn, resumes with a new lease, and preserves ACKs on cancellation', () => {
  const run = scheduler.start('ws', config());
  const old = jobs()[0]!;
  const ack = submit(old);
  scheduler.pause('ws', run);
  expect(launcher.cancelled).toEqual([old.binding.attempt_id]);
  expect(() => submit(old)).toThrow(/stale/);
  finish(old);
  expect(jobs()).toHaveLength(0);
  restart();
  expect(scheduler.inspect('ws', run).run.state).toBe('paused');
  scheduler.resume('ws', run);
  const next = jobs()[0]!;
  expect(next.binding.lease_generation).toBe(old.binding.lease_generation + 1);
  expect(next.binding.attempt_id).not.toBe(old.binding.attempt_id);
  scheduler.cancel('ws', run);
  expect(scheduler.inspect('ws', run).run.surf_result).toEqual({
    outcome: 'cancelled',
    coverage_met: true,
  });
  time += 5001;
  scheduler.tick();
  expect(launcher.killed).toEqual([next.binding.attempt_id]);
  expect(scheduler.inspect('ws', run).attempts.at(-1)?.end?.outcome).toBe('aborted');
  expect(writer.readFrom(ack.commit_seq)[0]?.event_id).toBe(ack.evidence_id);
});
it('enforces elapsed run and active budgets independently, with a grace period before tree termination', () => {
  const active = scheduler.start('ws', config(), { activeMs: 100, deadlineMs: 1000, graceMs: 20 });
  time += 99;
  scheduler.tick();
  expect(launcher.cancelled).toHaveLength(0);
  time++;
  scheduler.tick();
  expect(launcher.cancelled).toHaveLength(1);
  time += 19;
  scheduler.tick();
  expect(launcher.killed).toHaveLength(0);
  time++;
  scheduler.tick();
  expect(scheduler.inspect('ws', active).attempts[0]?.end?.outcome).toBe('aborted');
  launcher.quota = true;
  const waiting = scheduler.start('ws', config(), { activeMs: 20, deadlineMs: 200 });
  time += 100;
  scheduler.tick();
  expect(scheduler.inspect('ws', waiting).run.state).toBe('paused');
  time += 100;
  scheduler.tick();
  expect(scheduler.inspect('ws', waiting).run.state).toBe('cancelled');
});
it('holds the global queue on quota across restart and requires explicit release', () => {
  const run = scheduler.start('ws', config());
  finish(jobs()[0]!, 'limited');
  const peer = scheduler.start('ws', config());
  expect(events('RulesPinned').map((e) => e.stream_id)).toEqual([run, peer]);
  restart();
  scheduler.tick();
  expect(jobs()).toHaveLength(0);
  expect(scheduler.inspect('ws', peer).run.state).toBe('paused');
  scheduler.resumeQueue();
  expect(jobs()).toHaveLength(2);
  expect(scheduler.inspect('ws', run).attempts.at(-1)?.binding.lease_generation).toBe(2);
});
it('holds unknown attempts until the launcher confirms stop, rejects late token and retains committed material', () => {
  const run = scheduler.start('ws', config());
  const first = jobs()[0]!;
  const ack = submit(first);
  restart();
  scheduler.tick();
  expect(scheduler.inspect('ws', run).attempts[0]?.unknown).toBe(true);
  expect(launcher.history).toHaveLength(1);
  expect(() => submit(first)).toThrow(/stale/);
  launcher.live.delete(first.binding.attempt_id);
  scheduler.tick();
  const retry = jobs()[0]!;
  expect(retry.evidence_ids).toContain(ack.evidence_id);
  expect(retry.binding.lease_generation).toBe(2);
  expect(() => scheduler.settle('ws', first.binding.attempt_id, 'completed')).toThrow(/stale/i);
});
it('replays every durable prefix of a successful run without redoing committed stages', () => {
  const run = scheduler.start('ws', config());
  const receipt = submit(jobs()[0]!);
  drain();
  const timeline = writer.readFrom(1);
  scheduler.close();
  writer.close();
  for (let length = 1; length <= timeline.length; length++) {
    const prefix = timeline.slice(0, length);
    const path = mkdtempSync(join(dir, 'prefix-'));
    writeFileSync(
      join(path, 'events.jsonl'),
      prefix.map((event) => JSON.stringify(event)).join('\n') + '\n',
    );
    writer = WorkspaceWriter.open(path);
    launcher = new FakeLauncher();
    scheduler = open();
    try {
      for (const order of [...jobs()])
        if (order.binding.stage_id === 'surfing' && length < receipt.commit_seq) submit(order);
      drain();
      const current = scheduler.inspect('ws', run);
      expect(current.run.state).toBe('awaiting-decision');
      const commits = (records: Envelope[]) =>
        records.filter(
          (event) =>
            event.event_type === 'AttemptSettled' &&
            scheduleEvents.AttemptSettled.parse(event.payload).outcome === 'completed',
        );
      expect(commits(writer.readFrom(1))).toHaveLength(6);
      expect(events('ReviewRevealed')).toHaveLength(1);
      expect(events('EvidenceSnapshotFrozen')).toHaveLength(1);
      if (length >= receipt.commit_seq)
        expect(events('EvidenceSubmitted').map((event) => event.event_id)).toEqual([
          receipt.evidence_id,
        ]);
      for (const commit of commits(prefix))
        expect(
          launcher.history.some(
            (order) =>
              order.binding.worker_id ===
              current.attempts.find((a) => a.end?.resultId === commit.event_id)!.binding.worker_id,
          ),
        ).toBe(false);
    } finally {
      scheduler.close();
      writer.close();
    }
  }
}, 60000);

it('shares slots across workspaces even when one run has queued turns', () => {
  scheduler.close();
  const peer = WorkspaceWriter.open(join(dir, 'peer'));
  scheduler = new Scheduler({ ws: writer, peer }, launcher, {
    now: () => time,
    automaticTimer: false,
  });
  try {
    const first = scheduler.start('ws', { ...config(), surfers: 2 });
    const second = scheduler.start('peer', { ...config(), surfers: 4 });
    expect(jobs().map((job) => job.binding.run_id)).toEqual([first, first, second]);
    scheduler.cancel('ws', first);
    time += 5000;
    scheduler.tick();
    expect(jobs()).toHaveLength(3);
    expect(jobs().every((job) => job.binding.workspace_id === 'peer')).toBe(true);
    expect(launcher.peak).toBe(3);
  } finally {
    scheduler.close();
    peer.close();
  }
});
it('requires stage artifacts to reference the frozen snapshot, retries once and records terminal failure', () => {
  const run = scheduler.start('ws', config());
  submit(jobs()[0]!);
  finish(jobs()[0]!);
  const failHost = () => {
    const host = jobs().find((order) => order.binding.role === 'host')!;
    launcher.live.delete(host.binding.attempt_id);
    expect(() =>
      scheduler.settle('ws', host.binding.attempt_id, 'completed', {
        ...(roleFixture(host) as object),
        risk_signals: [{ kind: 'other', note: '仅用于核对', evidence_id: 'unknown' }],
      }),
    ).toThrow(/stage input/);
    return host;
  };
  const original = failHost();
  const retry = failHost();
  expect(retry.binding.lease_generation).toBe(original.binding.lease_generation + 1);
  expect(scheduler.inspect('ws', run).run.state).toBe('failed');
  expect(events('ReviewRevealed')).toHaveLength(0);
});
it('counts L0 channel, buyer and counterevidence fields using the first distinct source', () => {
  const run = scheduler.start('ws', {
    ...config(),
    targets: { sources: 2, channels: 2, buyers: 1, counterevidence: 1 },
  });
  const order = jobs()[0]!;
  for (const fields of [
    { source_channel: 'forum', proposed_type: 'explicit_paid_request' },
    {
      source_channel: 'official',
      proposed_type: 'counterevidence',
      source_url: proposal.source_url + '&utm_campaign=dup',
      idempotency_key: 'dup',
    },
    {
      source_channel: 'official',
      proposed_type: 'counterevidence',
      source_url: 'https://public.example/policy',
      idempotency_key: 'original',
    },
  ])
    writer.submit(order.token, 'submit_evidence', { ...proposal, ...fields });
  finish(order);
  expect(scheduler.inspect('ws', run).rounds[0]).toMatchObject({
    coverage: { sources: 2, channels: 2, buyers: 1, counterevidence: 1 },
    result: { outcome: 'covered' },
  });
});

it('automatically enforces budgets and keeps a slot reserved until asynchronous tree termination is confirmed', () => {
  scheduler.close();
  vi.useFakeTimers();
  try {
    scheduler = new Scheduler({ ws: writer }, launcher, { now: () => time, concurrency: 1 });
    const run = scheduler.start('ws', config(), { activeMs: 100, deadlineMs: 1000, graceMs: 100 });
    const first = jobs()[0]!;
    const force = vi.spyOn(launcher, 'forceStopTree').mockReturnValue(false);
    time += 100;
    vi.advanceTimersByTime(100);
    expect(launcher.cancelled).toEqual([first.binding.attempt_id]);
    time += 100;
    vi.advanceTimersByTime(100);
    expect(force).toHaveBeenCalledWith(first.binding);
    expect(scheduler.inspect('ws', run).attempts[0]?.unknown).toBe(true);
    const peer = scheduler.start('ws', config());
    expect(scheduler.inspect('ws', peer).attempts).toHaveLength(0);
    launcher.live.delete(first.binding.attempt_id);
    time += 100;
    vi.advanceTimersByTime(100);
    expect(scheduler.inspect('ws', run).attempts[0]?.end?.outcome).toBe('aborted');
    expect(jobs()[0]?.binding.run_id).toBe(peer);
  } finally {
    scheduler.close();
    vi.useRealTimers();
  }
});

it('enforces all six role/tool rows and scoped evidence throughout the injection pipeline', () => {
  const run = scheduler.start('ws', config());
  const allow: Record<string, Tool[]> = {
    surfer: ['read_evidence', 'submit_evidence', 'report_gap', 'request_finish'],
    host: ['read_evidence'],
    reviewer: ['read_evidence'],
    editor: ['read_evidence'],
    d1: ['read_evidence', 'submit_evidence', 'report_gap'],
    d2: ['read_evidence'],
  };
  let first = '',
    extra = '',
    linked = '',
    unlinked = '';
  while (jobs().length) {
    const order = jobs()[0]!,
      b = order.binding,
      row = b.variant ?? b.role;
    if (b.role === 'surfer') {
      first = evidenceAckSchema.parse(
        writer.submit(order.token, 'submit_evidence', { ...proposal, excerpt: injection }),
      ).evidence_id;
      extra = evidenceAckSchema.parse(
        writer.submit(order.token, 'submit_evidence', {
          ...proposal,
          idempotency_key: 'extra',
          source_url: 'https://extra.example/fixture',
        }),
      ).evidence_id;
    }
    const args = {
      read_evidence: { id: first },
      submit_evidence: {
        ...proposal,
        idempotency_key: 'matrix',
        source_url: 'https://matrix.example/' + row,
      },
      report_gap: {
        idempotency_key: 'gap',
        message: '需要证据',
        next_action: '核对公开材料',
        evidence_refs: [],
      },
      request_finish: { idempotency_key: 'finish', reason: '收工', evidence_refs: [] },
    };
    for (const tool of Object.keys(args) as Tool[]) {
      const call = () => writer.submit(order.token, tool, args[tool]);
      if (allow[row]!.includes(tool)) expect(call).not.toThrow();
      else expect(call).toThrow(/unavailable/);
    }
    if (b.role !== 'surfer')
      expect(() => writer.submit(order.token, 'read_evidence', { id: 'forged' })).toThrow(
        /reference/,
      );
    if (b.variant) {
      expect(() => writer.submit(order.token, 'read_evidence', { id: extra })).toThrow(/reference/);
      if (b.variant === 'd1') {
        linked = submit(order, 'https://d1.example/rules').evidence_id;
        unlinked = evidenceAckSchema.parse(
          writer.submit(order.token, 'submit_evidence', {
            ...proposal,
            idempotency_key: 'unlinked',
            source_url: 'https://d1.example/unused',
          }),
        ).evidence_id;
        expect(writer.submit(order.token, 'read_evidence', { id: linked })).toMatchObject({
          evidence_id: linked,
        });
        launcher.live.delete(b.attempt_id);
        scheduler.settle('ws', b.attempt_id, 'completed', {
          ...(roleFixture(order) as object),
          platform_rules: [
            { platform: '论坛', rule: '需人工核对', status: 'verified', evidence_refs: [linked] },
          ],
        });
        continue;
      }
      expect(order.evidence_ids).toContain(linked);
      expect(order.evidence_ids).not.toContain(unlinked);
      expect(writer.submit(order.token, 'read_evidence', { id: linked })).toMatchObject({
        evidence_id: linked,
      });
      expect(() => writer.submit(order.token, 'read_evidence', { id: unlinked })).toThrow();
    }
    finish(order);
  }
  const state = scheduler.inspect('ws', run);
  expect(state.run.coverage.sources).toBe(3);
  expect(state.run.evidence).toHaveLength(6);
  expect(state.run.evidence[0]?.assessment.capture_status).toBe('pending');
  expect(researchSchema.parse(state.run.research).card.recommendable).toBe(false);
  expect(events('OutputValidated')).toHaveLength(6);
  expect(events('AttemptSettled').every((e) => e.event_version === 2)).toBe(true);
});
it('pins workspace overrides once across restart and records only a hash for invalid surfer output', () => {
  const rules = loadRules().rules;
  rules.rules_version = 'fixture';
  writeFileSync(join(dir, 'rules.json'), JSON.stringify(rules));
  const run = scheduler.start('ws', config());
  const version = jobs()[0]!.rules_version;
  writeFileSync(join(dir, 'rules.json'), '{"invalid":true}');
  restart();
  launcher.live.clear();
  scheduler.tick();
  for (let i = 0; i < 2; i++) {
    const o = jobs()[0]!;
    expect(o.rules_version).toBe(version);
    launcher.live.delete(o.binding.attempt_id);
    expect(() =>
      scheduler.settle('ws', o.binding.attempt_id, 'completed', {
        prose: 'SECRET-INVALID-FIXTURE',
      }),
    ).toThrow(/schema/i);
  }
  expect(scheduler.inspect('ws', run).run.state).toBe('failed');
  expect(events('RulesPinned')).toHaveLength(1);
  expect(events('OutputValidated').map((e) => e.payload)).toEqual(
    [0, 1].map(() =>
      expect.objectContaining({
        output_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        checks: [expect.objectContaining({ name: 'schema', passed: false })],
      }),
    ),
  );
  expect(JSON.stringify(writer.readFrom(1))).not.toContain('SECRET-INVALID-FIXTURE');
});

it('replays legacy settlements and researcher bindings without projecting legacy summaries', () => {
  const run = scheduler.start('ws', config());
  const id = submit(jobs()[0]!).evidence_id;
  drain();
  const legacy = writer
    .readFrom(1)
    .filter((e) => !['OutputValidated', 'RulesPinned'].includes(e.event_type))
    .map((e) => {
      const p = e.payload as Record<string, unknown>;
      if (e.event_type === 'AttemptStarted') {
        const binding = { ...(p.binding as WorkOrder['binding']) };
        delete binding.variant;
        return { ...e, payload: { ...(e.payload as object), binding } };
      }
      if (e.event_type === 'AttemptSettled')
        return {
          ...e,
          event_version: 1,
          payload: { ...(p as object), artifact: { summary: '旧格式', evidence_refs: [id] } },
        };
      return e;
    });
  const state = applyEvents(
    emptySchedule(),
    legacy.map((event) => eventSchema.parse(event)),
  );
  expect(state.runs.get(run)?.run.state).toBe('awaiting-decision');
  expect(state.runs.get(run)?.run.research).toBeNull();
  expect([...state.attempts.values()].every((a) => a.end?.artifact === null)).toBe(true);
});
