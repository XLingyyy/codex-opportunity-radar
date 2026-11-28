import {
  copyFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  Scheduler,
  decisionError,
  prepareRun,
  followProjection,
  listRelayRequests,
  WorkspaceWriter,
  loadRules,
  operatingParameters,
  economicsHistory,
  opportunityDetail,
  type WorkOrder,
  type WorkerLauncher,
} from '@radar/core';
import { defaultConfig } from '@radar/mock-api';
import {
  addressedProposal,
  editorMetrics,
  roleSchemas,
  vetoKeys,
  parameterSetSchema,
  launchEconomicsD2Schema,
  evidenceAckSchema,
  eventSchema,
  scheduleEvents,
  researchSchema,
  reviewerOutputSchema,
  type Tool,
  type Envelope,
  type RunConfig,
  type RelayObservation,
  type RelayRequest,
} from '@radar/contracts';
import { proposal } from '../../gateway/test/support.js';

import syntheticParameters from '../../../fixtures/d2-operating-parameters.json' with { type: 'json' };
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
const submit = (
  order: WorkOrder,
  url = proposal.source_url,
  fields: Partial<typeof proposal> = {},
) =>
  evidenceAckSchema.parse(
    writer.submit(order.token, 'submit_evidence', { ...proposal, ...fields, source_url: url }),
  );
function finish(
  order: WorkOrder,
  outcome: 'completed' | 'failed' | 'blocked' | 'limited' = 'completed',
) {
  launcher.live.delete(order.binding.attempt_id);
  scheduler.settle('ws', order.binding.attempt_id, outcome, roleFixture(order));
}
function settleOutput(order: WorkOrder, output: unknown) {
  launcher.live.delete(order.binding.attempt_id);
  scheduler.settle('ws', order.binding.attempt_id, 'completed', output);
}
function drain() {
  for (let step = 0; jobs().length; step++) {
    if (step > 40) throw new Error('Unbounded run');
    finish(jobs()[0]!);
  }
}
function restart(path = dir) {
  scheduler.close();
  writer.close();
  writer = WorkspaceWriter.open(path);
  scheduler = open();
}
const events = (name: string) => writer.readFrom(1).filter((event) => event.event_type === name);
function relayIntake() {
  return scheduler.relay('ws');
}
function completedRelaySource() {
  const { config: input, opportunity } = prepareRun(followProjection(writer)(), config());
  const parent = scheduler.start(
    'ws',
    input,
    { activeMs: 120000, deadlineMs: 180000 },
    opportunity,
  );
  const surfer = jobs()[0]!;
  const page = 'https://shop.example/listing?item=41';
  const first = submit(surfer, page).evidence_id;
  const other = submit(surfer, page + '#details', {
    idempotency_key: 'second',
    excerpt: '公开规格与交付介绍。',
  }).evidence_id;
  const duplicate = submit(surfer, page + '#copy', { idempotency_key: 'dup' }).evidence_id;
  writer.submit(surfer.token, 'report_gap', {
    idempotency_key: 'gap',
    message: '缺少平台销量',
    next_action: '需要脱敏材料',
    evidence_refs: [first],
  });
  writer.submit(surfer.token, 'report_gap', {
    idempotency_key: 'gap-repeat',
    message: '缺少平台销量',
    next_action: '需要脱敏材料',
    evidence_refs: [first],
  });
  writer.submit(surfer.token, 'report_gap', {
    idempotency_key: 'hours',
    message: '需补时薪回报',
    next_action: '需要经营资料',
    evidence_refs: [],
  });
  const report = roleSchemas.surfer.parse(roleFixture(surfer));
  report.blocked_sources = [{ locator: 'https://shop.example/blocked', reason: 'login_required' }];
  launcher.live.delete(surfer.binding.attempt_id);
  scheduler.settle('ws', surfer.binding.attempt_id, 'completed', report);
  while (jobs()[0]!.binding.role !== 'researcher') finish(jobs()[0]!);
  const extra = submit(jobs()[0]!, 'https://research.example/d1').evidence_id;
  drain();
  return { parent, page, first, other, duplicate, extra };
}
const relayRow = {
  source_url: 'https://shop.example/listing?item=41',
  locator: '页面计数',
  excerpt: '83 人付款',
  observed_at: '2026-11-28T12:00:00+08:00',
  published_at: '2026年11月27日',
  proposed_type: 'platform_sales',
  source_channel: 'marketplace',
  platform_counter: { kind: 'payers', display: '83 人付款' },
} as const;
function relayResponse(request: RelayRequest, rows: RelayObservation[] = [relayRow]) {
  return {
    format_version: 1,
    request_id: request.request_id,
    answers: request.questions.map((q, i) =>
      i === 0
        ? { question_id: q.question_id, status: 'found', observations: rows }
        : {
            question_id: q.question_id,
            status: i % 2 ? 'blocked' : 'not_found',
            reason: i % 2 ? '需要验证码' : '页面没有价格',
          },
    ),
  };
}
it('pins observable gaps and the copyable template on the request stream across a workspace reopen', () => {
  const { parent, page } = completedRelaySource();
  const original = scheduler.inspect('ws', parent).run;
  const intake = relayIntake();
  const request = intake.generate(parent);
  expect(request.questions.slice(0, 2).map((q) => q.origin)).toEqual(['card_gap', 'cheapest_test']);
  expect(request.questions[2]).toMatchObject({
    question_id: 'Q3',
    origin: 'reported_gap',
    suggested_urls: [page],
    return_fields: expect.arrayContaining(['platform_counter']),
  });
  expect(request.questions.map((q) => q.origin)).toEqual(
    expect.arrayContaining(['reported_gap', 'card_gap', 'cheapest_test', 'blocked_page']),
  );
  expect(request.questions.filter((q) => q.origin === 'reported_gap')).toHaveLength(1);
  expect(request.prompt).toContain(request.request_id);
  expect(request.prompt).toContain('"additionalProperties": false');
  expect(request.prompt).not.toContain('时薪回报');
  expect(request.prompt).not.toContain('{{request_json}}');
  expect(intake.generate(parent)).toEqual(request);
  expect(events('RelayRequested')).toHaveLength(1);
  expect(events('RelayRequested')[0]!.stream_id).toBe(request.request_id);
  restart();
  const view = followProjection(writer)();
  expect(listRelayRequests(view, { run_id: parent })).toEqual([request]);
  expect(listRelayRequests(view, { opportunity_id: request.opportunity_id })).toEqual([request]);
  expect(view.runs.get(parent)).toEqual(original);
});
it('reopens a previously issued v1 request verbatim and admits a v1 reply against its original question IDs', () => {
  const { parent } = completedRelaySource();
  const before = scheduler.inspect('ws', parent);
  const id = randomUUID();
  const historic: RelayRequest = {
    format_version: 1,
    request_id: id,
    run_id: parent,
    opportunity_id: before.run.config.opportunity_id!,
    source_snapshot_id: before.snapshot!.evidence_snapshot_id,
    source_content_hash: before.snapshot!.content_hash,
    subject: '开放发现 · 2026-11-28',
    questions: ['付款人数', '公开价格'].map((field, i) => ({
      question_id: 'Q' + (i + 1),
      find: '查找' + field,
      why: '同一条旧缺口',
      origin: 'reported_gap',
      origin_ref: 'gap-1',
      suggested_urls: ['https://weibo.com/'],
      return_fields: [i ? 'price' : 'platform_counter'],
    })),
    prompt: '旧模板签发的原文，{{request_json}} 也属于已保存的文本。',
  };
  writer.append({
    stream_id: id,
    event_type: 'RelayRequested',
    idempotency_key: id,
    payload: historic,
  });
  restart();
  const intake = relayIntake();
  const [saved] = listRelayRequests(followProjection(writer)(), { run_id: parent });
  expect(saved).toMatchObject({ ...historic, status: 'pending' });
  expect(intake.generate(parent)).toEqual(saved);
  const prefix = writer.readFrom(1);
  const preview = intake.preview(
    id,
    JSON.stringify({
      format_version: 1,
      request_id: id,
      answers: [
        { question_id: 'Q2', status: 'not_found', reason: '无公开价格' },
        { question_id: 'Q1', status: 'found', observations: [relayRow] },
      ],
    }),
  );
  if (!preview.ok) throw new Error(JSON.stringify(preview.errors));
  expect(writer.readFrom(1)).toEqual(prefix);
  const child = intake.confirm(id, preview.preview_id, ['Q1.1']);
  expect(child.evidence.at(-1)?.external_relay).toMatchObject({
    request_id: id,
    question_id: 'Q1',
    max_evidence_level: 'E2',
  });
  expect(scheduler.inspect('ws', parent)).toEqual(before);
  expect(events('RelayRequested').map((e) => e.payload)).toEqual([historic]);
  expect(listRelayRequests(followProjection(writer)(), { run_id: parent })[0]).toMatchObject({
    ...historic,
    status: 'completed',
    new_run_id: child.run_id,
  });
});
it('rejects malformed, out-of-scope, private or fabricated relay fields without any durable side effects', () => {
  const { parent } = completedRelaySource();
  const intake = relayIntake();
  const req = intake.generate(parent);
  const before = writer.readFrom(1);
  const response = relayResponse(req);
  const withRow = (row: object) => ({
    ...response,
    answers: [{ ...response.answers[0], observations: [row] }, ...response.answers.slice(1)],
  });
  const unknown = randomUUID();
  const cases: [unknown, string][] = [
    [{ ...response, format_version: 2 }, 'format_version'],
    [{ ...response, request_id: unknown }, 'request_id'],
    [
      {
        ...response,
        answers: [{ ...response.answers[0], question_id: 'Q6' }, ...response.answers.slice(1)],
      },
      'question_id',
    ],
    [{ ...response, answers: [response.answers[0], response.answers[0]] }, 'question_id'],
    [{ ...response, answers: response.answers.slice(1) }, 'answers'],
    [{ ...response, approve: true }, '$'],
    [{ ...response, config: config() }, '$'],
    [withRow({ ...relayRow, source_url: 'file:///private' }), 'source_url'],
    [withRow({ ...relayRow, source_url: 'https://user:pass@shop.example/path' }), 'source_url'],
    [withRow({ ...relayRow, source_url: 'http://127.1/private' }), 'source_url'],
    [withRow({ ...relayRow, source_url: 'https://shop.example/path?token=secret' }), 'source_url'],
    [withRow({ ...relayRow, locator: undefined }), 'locator'],
    [withRow({ ...relayRow, excerpt: '长'.repeat(1025) }), 'excerpt'],
    [withRow({ ...relayRow, observed_at: '昨天' }), 'observed_at'],
    [
      withRow({ ...relayRow, observed_at: '2026-11-28T00:00:00.' + '1'.repeat(70) + 'Z' }),
      'observed_at',
    ],
    [withRow({ ...relayRow, locator: 18 }), 'locator'],
    [
      withRow({ ...relayRow, platform_counter: { kind: 'payers', display: '3 人付款' } }),
      'platform_counter',
    ],
    [withRow({ ...relayRow, buyer_voice: { kind: 'other', quote: '伪造' } }), 'buyer_voice'],
    [withRow({ ...relayRow, price: { kind: 'offer', display: '99元' } }), 'price.display'],
    [
      withRow({ ...relayRow, excerpt: '报价 129元', price: { kind: 'offer', display: '29元' } }),
      'price.display',
    ],
    [
      withRow({ ...relayRow, platform_counter: { ...relayRow.platform_counter, account: '私密' } }),
      'platform_counter',
    ],
  ];
  for (const field of [
    'nickname',
    'avatar',
    'contact',
    'chat',
    'order_id',
    'account',
    'evidence_id',
    'binding',
    'approval',
    'rules',
    'budget',
    'enabled',
  ])
    cases.push([withRow({ ...relayRow, [field]: 'private' }), 'observations']);
  for (const [bad, field] of cases) {
    const result = intake.preview(req.request_id, JSON.stringify(bad));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.path.includes(field))).toBe(true);
  }
  for (const body of ['{', ' '.repeat(131073)])
    expect(intake.preview(req.request_id, body).ok).toBe(false);
  expect(intake.preview(unknown, JSON.stringify(response))).toMatchObject({
    ok: false,
    errors: [{ path: '$.request_id' }],
  });
  const preview = intake.preview(req.request_id, JSON.stringify(response));
  if (!preview.ok) throw new Error('Expected valid preview');
  for (const selected of [[], ['Q6.4'], ['Q1.1', 'Q1.1']])
    expect(() => intake.confirm(req.request_id, preview.preview_id, selected)).toThrow();
  expect(() => intake.confirm(req.request_id, unknown, ['Q1.1'])).toThrow();
  const empty = intake.preview(
    req.request_id,
    JSON.stringify({
      ...response,
      answers: req.questions.map((q) => ({
        question_id: q.question_id,
        status: 'not_found',
        reason: '页面无记录',
      })),
    }),
  );
  expect(empty).toMatchObject({ ok: true, observations: [] });
  if (empty.ok)
    expect(() => intake.confirm(req.request_id, empty.preview_id, [])).toThrow('至少选择');
  intake.preview(req.request_id, '{');
  expect(() => intake.confirm(req.request_id, preview.preview_id, ['Q1.1'])).toThrow('预览');
  expect(writer.readFrom(1)).toEqual(before);
});
it('rejects selected duplicates and a changed parent digest before accepting the relay', () => {
  const { parent, page } = completedRelaySource();
  const intake = relayIntake();
  const request = intake.generate(parent);
  const old = {
    source_url: page + '#extra',
    excerpt: proposal.excerpt,
    locator: '原文',
    published_at: null,
    observed_at: relayRow.observed_at,
    proposed_type: 'unknown' as const,
  };
  const json = JSON.stringify(
    relayResponse(request, [old, relayRow, { ...relayRow, source_url: page + '#sales' }]),
  );
  const preview = intake.preview(request.request_id, '\uFEFF' + json);
  if (!preview.ok) throw new Error(JSON.stringify(preview.errors));
  expect(preview.observations.map((r) => r.already_frozen)).toEqual([true, false, false]);
  const original = writer.readFrom(1);
  for (const selection of [['Q1.1'], ['Q1.2', 'Q1.3']])
    expect(() => intake.confirm(request.request_id, preview.preview_id, selection)).toThrow('重复');
  expect(writer.readFrom(1)).toEqual(original);
  const snapshot = scheduler.inspect('ws', parent).snapshot!;
  writer.append({
    stream_id: parent,
    event_type: 'EvidenceSnapshotFrozen',
    idempotency_key: 'invalid-digest-fixture',
    payload: { ...snapshot, content_hash: '0'.repeat(64) },
  });
  const prefix = writer.readFrom(1);
  expect(() => intake.confirm(request.request_id, preview.preview_id, ['Q1.2'])).toThrow('摘要');
  expect(writer.readFrom(1)).toEqual(prefix);
  expect(followProjection(writer)().relayRequests.get(request.request_id)?.status).toBe('pending');
});
it('atomically admits selected relay excerpts, recovers the child and keeps inherited gateway reads inside the blind snapshot', () => {
  const { parent, page, first, other, duplicate, extra } = completedRelaySource();
  const baseline = scheduler.inspect('ws', parent);
  const intake = relayIntake();
  const req = intake.generate(parent);
  const excludedText = '剔除的私有测试串';
  const chosen: RelayObservation = {
    source_url: page + '#price',
    locator: '公开买方需求',
    excerpt: '买方预算29元。' + injection,
    price: { kind: 'budget', display: '29元' },
    buyer_voice: { kind: 'other', quote: '买方预算29元。' },
    proposed_type: 'buyer_budget',
    observed_at: relayRow.observed_at,
    published_at: null,
  };
  const response = JSON.stringify(
    relayResponse(req, [
      { ...chosen, excerpt: excludedText, price: undefined, buyer_voice: undefined },
      chosen,
      relayRow,
    ]),
  );
  const prefix = writer.readFrom(1);
  const preview = intake.preview(req.request_id, response);
  if (!preview.ok) throw new Error(JSON.stringify(preview.errors));
  expect(preview.unanswered.length).toBe(req.questions.length - 1);
  preview.observations[1]!.observation.excerpt = 'UI 修改';
  expect(writer.readFrom(1)).toEqual(prefix);
  const child = intake.confirm(req.request_id, preview.preview_id, ['Q1.2', 'Q1.3']).run_id;
  expect(intake.preview(req.request_id, response)).toMatchObject({
    ok: false,
    errors: [{ message: '请求已完成' }],
  });
  expect(() => intake.confirm(req.request_id, preview.preview_id, ['Q1.2'])).toThrow('已完成');
  expect(events('RelayRequested')).toHaveLength(1);
  const orders = jobs();
  expect(orders.map((o) => o.binding.role)).toEqual(['host', 'reviewer']);
  const [budgetId, counterId] = scheduler
    .inspect('ws', child)
    .run.evidence.filter((e) => e.external_relay)
    .map((e) => e.evidence_id) as [string, string];
  const ids = [first, other, budgetId, counterId];
  const state = scheduler.inspect('ws', child);
  expect(state.run).toMatchObject({
    config: baseline.run.config,
    trend_window: baseline.run.trend_window,
    stages: { surfing: 'skipped' },
    workers: [],
    coverage: { sources: 1, buyers: 0 },
  });
  expect(state.plan.active_ms).toBe(baseline.plan.active_ms);
  expect(state.plan.initial_rules).toEqual(baseline.plan.initial_rules);
  expect(state.snapshot?.evidence_snapshot_id).not.toBe(baseline.snapshot?.evidence_snapshot_id);
  expect(state.snapshot?.evidence_ids).toEqual(ids);
  for (const order of orders) {
    expect(order.evidence_ids).toEqual(ids);
    expect(order.untrusted_fields).toEqual(
      expect.arrayContaining([
        'evidence[*].external_relay',
        'evidence[*].excerpt',
        'evidence[*].model_proposal',
      ]),
    );
    expect(order.evidence[2]).toMatchObject({
      excerpt: chosen.excerpt,
      external_relay: { request_id: req.request_id, price: chosen.price },
      verification_status: 'pending',
    });
    expect(order.evidence[3]).toMatchObject({
      external_relay: { published_at: relayRow.published_at },
      published_at: null,
      sales_notice: '平台展示、未独立核实',
    });
    expect(order.artifacts).toEqual([]);
    expect(order.input_artifacts).toEqual([]);
    expect(writer.submit(order.token, 'read_evidence', { id: first })).toEqual(order.evidence[0]);
    for (const id of [duplicate, extra])
      expect(() => writer.submit(order.token, 'read_evidence', { id })).toThrow('reference');
    expect(() => writer.submit(order.token, 'submit_evidence', proposal)).toThrow();
  }
  const host = orders[0]!,
    reviewer = orders[1]!;
  const hostOutput = roleSchemas.host.parse(roleFixture(host));
  hostOutput.claims[0]!.support = [budgetId];
  launcher.live.delete(host.binding.attempt_id);
  scheduler.settle('ws', host.binding.attempt_id, 'completed', hostOutput);
  expect(() =>
    writer.submit(reviewer.token, 'read_evidence', {
      id: events('AttemptSettled').at(-1)!.event_id,
    }),
  ).toThrow('reference');
  finish(reviewer);
  finish(jobs()[0]!);
  const d1 = jobs()[0]!;
  expect(d1.binding.variant).toBe('d1');
  expect(writer.submit(d1.token, 'read_evidence', { id: budgetId })).toMatchObject({
    excerpt: chosen.excerpt,
  });
  expect(() => writer.submit(d1.token, 'read_evidence', { id: counterId })).toThrow('reference');
  drain();
  const done = scheduler.inspect('ws', child).run;
  expect(done.research?.claims[0]?.relay_evidence_ids).toEqual([budgetId]);
  expect(done.research?.card).toMatchObject({
    relay_evidence_ids: [budgetId],
    deferred_dimensions: ['hourly_return'],
    launch: { d2: null },
  });
  expect(done.state).toBe('awaiting-decision');
  expect(JSON.stringify(writer.readFrom(prefix.length + 1))).not.toContain(excludedText);
  expect(scheduler.inspect('ws', parent)).toEqual(baseline);
  const all = writer.readFrom(1);
  restart();
  expect(scheduler.inspect('ws', child).run).toEqual(done);
  expect(writer.readFrom(1)).toEqual(all);
  const commit = all.find((e) => e.stream_id === child)!;
  const recoveryPath = mkdtempSync(join(dir, 'relay-prefix-'));
  writeFileSync(
    join(recoveryPath, 'events.jsonl'),
    all
      .slice(0, commit.seq)
      .map((e) => JSON.stringify(e) + '\n')
      .join(''),
  );
  restart(recoveryPath);
  expect(scheduler.inspect('ws', child).snapshot).toMatchObject({
    evidence_ids: ids,
    content_hash: state.snapshot!.content_hash,
  });
  expect(jobs().map((o) => o.binding.role)).toEqual(['host', 'reviewer']);
  expect(listRelayRequests(followProjection(writer)(), { run_id: parent })[0]).toMatchObject({
    status: 'completed',
    new_run_id: child,
  });
});

it('runs five surfers in three slots, freezes actual submissions and reveals only after both results', () => {
  const run = scheduler.start('ws', { ...config(), surfers: 5 });
  expect(jobs()).toHaveLength(3);
  const first = jobs()[0]!;
  expect(first.market).toBeNull();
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
  const metrics = jobs()[0]!.allowed_metrics!;
  expect(metrics.map((row) => row.metric)).toEqual(editorMetrics);
  expect(new Set(editorMetrics).size).toBe(metrics.length);
  for (const row of metrics) {
    expect(row.meaning).toMatch(/\p{Script=Han}/u);
    expect(row.unit_hint).toMatch(/\p{Script=Han}/u);
  }
  drain();
  const current = scheduler.inspect('ws', run);
  expect(current.run.state).toBe('awaiting-decision');
  expect(
    current.attempts.filter((a) => a.binding.role === 'researcher').map((a) => a.binding.variant),
  ).toEqual(['d1']);
  expect(current.run.research?.card).toMatchObject({
    launch: { d1: { status: 'completed' }, d2: null, metrics: [] },
    score_basis: { earned: 0, possible: 85 },
  });
  expect(current.run.research!.card!.launch_plan).not.toContain('单位经济');
  expect(current.run.surf_result).toEqual({ outcome: 'covered', coverage_met: true });
  expect(current.rounds).toHaveLength(1);
  const reviewer = current.attempts.find((attempt) => attempt.binding.role === 'reviewer')!;
  const result = writer.readFrom(1).find((event) => event.event_id === reviewer.end!.resultId)!;
  expect(result.seq).toBeLessThan(events('ReviewRevealed')[0]!.seq);
  expect(launcher.peak).toBe(3);
});
it('freezes distinct page excerpts in commit order and grants D1 only cited evidence', () => {
  const run = scheduler.start('ws', { ...config(), surfers: 2 });
  const [first, peer] = jobs() as [WorkOrder, WorkOrder];
  const page = proposal.source_url;
  const status = '发布方上次确认于 2026/11/27';
  const delivery = '交付内容包括分镜、音画样片和工程文件。';
  const firstId = submit(first, page + '&utm_source=feed').evidence_id;
  const otherPageId = submit(peer, 'https://forum.example/post?id=2').evidence_id;
  const statusId = submit(peer, page + '#status', {
    idempotency_key: 'status',
    excerpt: status,
    locator: '状态栏',
  }).evidence_id;
  const duplicateId = submit(first, page + '&utm_medium=link', {
    idempotency_key: 'same-status',
    excerpt: status,
    locator: '页首',
  }).evidence_id;
  const deliveryId = submit(first, page, {
    idempotency_key: 'delivery',
    excerpt: delivery,
  }).evidence_id;
  finish(peer);
  finish(first);

  const ids = [firstId, otherPageId, statusId, deliveryId];
  const texts = [proposal.excerpt, proposal.excerpt, status, delivery];
  const snapshot = scheduler.inspect('ws', run).snapshot!;
  expect(snapshot.evidence_ids).toEqual(ids);
  const [host, reviewer] = jobs() as [WorkOrder, WorkOrder];
  expect(reviewer.artifacts).toEqual([]);
  expect(reviewer.input_artifacts).toEqual([]);
  expect(writer.submit(reviewer.token, 'read_evidence', { id: statusId })).toMatchObject({
    excerpt: status,
    locator: '状态栏',
  });
  expect(() => writer.submit(reviewer.token, 'read_evidence', { id: duplicateId })).toThrow(
    /reference/,
  );
  finish(host);
  finish(reviewer);
  const editor = jobs()[0]!;
  expect([host, reviewer, editor].map((order) => order.binding.role)).toEqual([
    'host',
    'reviewer',
    'editor',
  ]);
  for (const order of [host, reviewer, editor]) {
    expect(order.evidence_snapshot_id).toBe(snapshot.evidence_snapshot_id);
    expect(order.evidence_ids).toEqual(ids);
    expect(order.evidence.map((item) => item.excerpt)).toEqual(texts);
    expect(createHash('sha256').update(JSON.stringify(order.evidence)).digest('hex')).toBe(
      snapshot.content_hash,
    );
  }

  const card = roleSchemas.editor.parse(roleFixture(editor));
  card.raw_materials[0]!.evidence_refs = [statusId];
  card.delivery_assessment = {
    status: 'fully_online',
    reason: '可传送工程文件',
    evidence_refs: [deliveryId],
  };
  launcher.live.delete(editor.binding.attempt_id);
  scheduler.settle('ws', editor.binding.attempt_id, 'completed', card);
  const d1 = jobs()[0]!;
  expect(d1.binding.variant).toBe('d1');
  expect(new Set(d1.evidence_ids)).toEqual(new Set([firstId, statusId]));
  expect(() => writer.submit(d1.token, 'read_evidence', { id: deliveryId })).toThrow(/reference/);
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
  expect(current.run.state).toBe('awaiting-decision');
  expect(current.run.research?.card?.launch?.d1.status).toBe('not_run_insufficient_evidence');
  expect(current.run.research?.card?.launch_plan).toBe('因证据不足未运行');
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
  submit(next, proposal.source_url + '#budget', {
    excerpt: '另有样片预算',
    proposed_type: 'buyer_budget',
  });
  scheduler.cancel('ws', run);
  expect(scheduler.inspect('ws', run).run.coverage).toMatchObject({ sources: 1, buyers: 0 });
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
      expect(commits(writer.readFrom(1))).toHaveLength(5);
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
      source_channel: 'community',
      proposed_type: 'counterevidence',
      source_url: proposal.source_url + '&utm_campaign=dup',
      excerpt: '本轮征集已结束',
      idempotency_key: 'dup',
    },
    {
      source_channel: 'official',
      proposed_type: 'counterevidence',
      source_url: 'https://public.example/policy',
      idempotency_key: 'original',
    },
    {
      source_channel: 'marketplace',
      proposed_type: 'buyer_budget',
      source_url: 'https://public.example/policy#budget',
      excerpt: '本页另列预算',
      idempotency_key: 'budget',
    },
    {
      source_channel: 'publication',
      proposed_type: 'trend_trigger',
      source_url: 'https://public.example/policy#news',
      excerpt: '平台刚发布了新公告',
      idempotency_key: 'trend',
    },
  ])
    writer.submit(order.token, 'submit_evidence', { ...proposal, ...fields });
  finish(order);
  expect(scheduler.inspect('ws', run).rounds[0]).toMatchObject({
    coverage: { sources: 2, channels: 2, buyers: 1, counterevidence: 1, trend_sources: 0 },
    new_qualified: 2,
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

it('enforces the five pipeline role/tool rows and scoped evidence throughout the injection pipeline', () => {
  const run = scheduler.start('ws', config());
  const allow: Record<string, Tool[]> = {
    surfer: ['read_evidence', 'submit_evidence', 'report_gap', 'request_finish'],
    host: ['read_evidence'],
    reviewer: ['read_evidence'],
    editor: ['read_evidence'],
    d1: ['read_evidence', 'submit_evidence', 'report_gap'],
  };
  let first = '',
    extra = '',
    linked = '';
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
      expect(b.variant).toBe('d1');
      linked = submit(order, 'https://d1.example/rules').evidence_id;
      evidenceAckSchema.parse(
        writer.submit(order.token, 'submit_evidence', {
          ...proposal,
          idempotency_key: 'unlinked',
          source_url: 'https://d1.example/unused',
        }),
      );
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
    finish(order);
  }
  const state = scheduler.inspect('ws', run);
  expect(state.run.coverage.sources).toBe(3);
  expect(state.run.evidence).toHaveLength(6);
  expect(state.run.evidence[0]?.assessment.capture_status).toBe('pending');
  expect(researchSchema.parse(state.run.research).card?.recommendable).toBe(false);
  expect(events('OutputValidated')).toHaveLength(5);
  expect(events('AttemptSettled').every((e) => e.event_version === 2)).toBe(true);
});
it('pins workspace overrides once across restart and records only a hash for invalid surfer output', () => {
  const rules = loadRules(undefined, 'legacy').rules;
  rules.rules_version = 'fixture';
  writeFileSync(join(dir, 'rules.json'), JSON.stringify(rules));
  const run = scheduler.start('ws', config());
  const version = jobs()[0]!.rules_version;
  expect(
    scheduleEvents.RulesPinned.parse(events('RulesPinned')[0]!.payload).rules.hourly_return_scoring,
  ).toBe('deferred');
  expect(JSON.parse(readFileSync(join(dir, 'rules.json'), 'utf8'))).toEqual(rules);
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

function invalid(order: WorkOrder, output: unknown = {}) {
  launcher.live.delete(order.binding.attempt_id);
  expect(() => scheduler.settle('ws', order.binding.attempt_id, 'completed', output)).toThrow();
  return scheduleEvents.OutputValidated.parse(events('OutputValidated').at(-1)!.payload);
}
it('recovers the first-run discovery timeline after two invalid blind reviews', () => {
  const run = scheduler.start('ws', { ...config(), mode: 'discovery', topic: '随机', surfers: 2 });
  const surfers = jobs();
  const channels = ['forum', 'marketplace', 'official', 'community', 'publication'];
  for (let i = 0; i < 49; i++)
    writer.submit(surfers[i % 2]!.token, 'submit_evidence', {
      ...proposal,
      source_url: 'https://fixture.example/' + i,
      idempotency_key: 'sample-' + i,
      source_channel: channels[i % 5],
      proposed_type: i < 12 ? 'explicit_paid_request' : i < 26 ? 'counterevidence' : 'pain_signal',
    });
  surfers.forEach((o) => finish(o));
  expect(scheduler.inspect('ws', run).rounds[0]?.coverage).toEqual({
    sources: 49,
    trend_sources: 0,
    trend_queries: 0,
    channels: 5,
    buyers: 12,
    counterevidence: 14,
  });
  finish(jobs().find((o) => o.binding.role === 'host')!);
  const inspect = () => scheduler.inspect('ws', run).run;
  const claims = inspect().research!.claims;
  expect(claims).toHaveLength(1);
  expect(inspect().research).toMatchObject({ review_status: 'pending', review: null, card: null });
  const first = jobs()[0]!;
  const review = reviewerOutputSchema.parse(roleFixture(first));
  const demand = review.questions.find((q) => q.topic === 'demand')!;
  demand.status = 'inferred';
  const v = invalid(first, review);
  const second = jobs()[0]!;
  expect(second.previous_validation).toEqual({
    attempt_id: v.attempt_id,
    failures: v.checks.flatMap((c) => c.detail.split('\n')),
  });
  expect(second.untrusted_fields).not.toContain('previous_validation');
  invalid(second, review);
  expect(inspect()).toMatchObject({
    state: 'failed',
    failure: {
      stage_id: 'blind-review',
      role: 'reviewer',
      kind: 'invalid_output',
      detail: v.checks[0]!.detail,
    },
    research: { claims, review_status: 'failed', review: null, card: null },
  });
  const history = writer.readFrom(1);
  // Replay the pre-fix validation event shape and message in a separate fixture workspace.
  const legacy = history.map((e) => {
    if (e.event_type !== 'OutputValidated') return e;
    const v = scheduleEvents.OutputValidated.parse(e.payload);
    if (v.role !== 'reviewer') return e;
    return {
      ...e,
      payload: {
        ...v,
        checks: [{ name: 'structure', passed: false, detail: 'Incomplete review judgments' }],
      },
    };
  });
  scheduler.close();
  writer.close();
  const path = mkdtempSync(join(dir, 'first-run-'));
  writeFileSync(join(path, 'events.jsonl'), legacy.map((e) => JSON.stringify(e)).join('\n') + '\n');
  writer = WorkspaceWriter.open(path);
  time += 24 * 60 * 60 * 1000;
  scheduler = open();
  expect(scheduler.retryStage('ws', run)).toMatchObject({
    state: 'blind-review',
    research: { claims, review_status: 'pending', review: null, card: null },
  });
  const retry = jobs()[0]!;
  expect(retry).toMatchObject({
    binding: { role: 'reviewer' },
    artifacts: [],
    input_artifacts: [],
    evidence_snapshot_id: first.evidence_snapshot_id,
    previous_validation: {
      attempt_id: second.binding.attempt_id,
      failures: ['Incomplete review judgments'],
    },
  });
  expect(retry).not.toHaveProperty('claims');
  expect(retry).not.toHaveProperty('review');
  expect(() => scheduler.retryStage('ws', run)).toThrow();
  demand.assumptions = ['买方条件可比'];
  launcher.live.delete(retry.binding.attempt_id);
  scheduler.settle('ws', retry.binding.attempt_id, 'completed', review);
  expect(jobs()[0]?.review?.questions).toContainEqual(demand);
  expect(inspect().research?.review?.comparison).toContainEqual(
    expect.objectContaining({ topic: 'demand', reviewer_assumptions: demand.assumptions }),
  );
  const timeline = writer.readFrom(1);
  const preReveal = timeline.slice(
    0,
    timeline.findIndex((e) => e.event_type === 'ReviewRevealed'),
  );
  expect(applyEvents(emptySchedule(), preReveal).runs.get(run)?.run.research).toMatchObject({
    review_status: 'submitted',
    review: { revealed: false, comparison: [] },
    card: null,
  });
  drain();
  const completed = inspect();
  expect(completed.state).toBe('awaiting-decision');
  expect(completed.research?.claims).toEqual(claims);
  expect(events('EvidenceSnapshotFrozen')).toHaveLength(1);
  expect(launcher.history.filter((o) => o.binding.role === 'host')).toHaveLength(1);
  expect(writer.readFrom(1).slice(0, legacy.length)).toEqual(legacy);
  restart(path);
  expect(inspect()).toEqual(completed);
});
it('restores both attempts per user retry and enforces the per-stage limit across restart', () => {
  const run = scheduler.start('ws', { ...config(), mode: 'discovery', topic: '  ' });
  expect(jobs()[0]!.subject).toEqual({ topic: null });
  expect(() => scheduler.retryStage('ws', run)).toThrow();
  for (let i = 0; i <= 3; i++) {
    invalid(jobs()[0]!);
    invalid(jobs()[0]!);
    expect(scheduler.inspect('ws', run).run.state).toBe('failed');
    restart();
    if (i < 3) scheduler.retryStage('ws', run);
  }
  expect(() => scheduler.retryStage('ws', run)).toThrow('该阶段已重试多次，请检查失败原因');
  expect(events('StageRetryRequested')).toHaveLength(3);
  expect(events('AttemptStarted')).toHaveLength(8);
});
it('retries a backend failure in surfing and requires a failed stage', () => {
  const run = scheduler.start('ws', config());
  finish(jobs()[0]!, 'failed');
  expect(scheduler.retryStage('ws', run)).toMatchObject({ state: 'surfing', failure: null });
  expect(jobs()[0]!.binding.lease_generation).toBe(2);
  finish(jobs()[0]!, 'failed');
  writer.append({
    stream_id: run,
    event_type: 'StageChanged',
    payload: { stage_id: 'surfing', status: 'completed', state: 'failed' },
    idempotency_key: 'no-failed-stage',
  });
  expect(() => scheduler.retryStage('ws', run)).toThrow();
  expect(events('StageRetryRequested')).toHaveLength(1);
});

it.each([
  'invalid',
  'limited',
  'interrupted',
  'aborted',
  'stopped',
  'blocked',
  'completed',
] as const)('checks the last settlement of a historical failed stage (%s)', (outcome) => {
  const run = scheduler.start('ws', config());
  finish(jobs()[0]!, 'failed');
  const history = writer
    .readFrom(1)
    .map((e) =>
      e.event_type === 'AttemptSettled'
        ? { ...e, payload: { ...(e.payload as object), outcome } }
        : e,
    );
  scheduler.close();
  writer.close();
  const path = mkdtempSync(join(dir, 'historical-'));
  writeFileSync(
    join(path, 'events.jsonl'),
    history.map((e) => JSON.stringify(e)).join('\n') + '\n',
  );
  writer = WorkspaceWriter.open(path);
  scheduler = open();
  if (outcome === 'blocked' || outcome === 'completed') {
    expect(() => scheduler.retryStage('ws', run)).toThrow();
    expect(events('StageRetryRequested')).toHaveLength(0);
    return;
  }
  scheduler.retryStage('ws', run);
  if (outcome === 'limited') scheduler.resumeQueue();
  expect(jobs()[0]?.binding.lease_generation).toBe(2);
  expect(events('StageRetryRequested')).toHaveLength(1);
});

it('restarts only D1 after a durable launch-stage retry request', () => {
  const run = scheduler.start('ws', config());
  submit(jobs()[0]!);
  while (jobs()[0]?.binding.variant !== 'd1') finish(jobs()[0]!);
  const d1 = jobs()[0]!;
  finish(d1, 'failed');
  scheduler.stopStartingAttempts();
  scheduler.retryStage('ws', run);
  expect(jobs()).toHaveLength(0);
  restart();
  expect(jobs()).toHaveLength(1);
  expect(jobs()[0]).toMatchObject({
    binding: { variant: 'd1' },
    input_artifacts: d1.input_artifacts,
  });
  invalid(jobs()[0]!);
  finish(jobs()[0]!);
  expect(scheduler.inspect('ws', run).run.state).toBe('awaiting-decision');
  expect(
    launcher.history.filter((o) => o.binding.role === 'researcher').map((o) => o.binding.variant),
  ).toEqual(['d1', 'd1', 'd1']);
});

const legacyLog = readFileSync(resolve('fixtures/legacy-d2-events.jsonl'), 'utf8')
  .trimEnd()
  .split('\n')
  .map((line) => eventSchema.parse(JSON.parse(line)));
function openLegacy(events: Envelope[]) {
  const path = mkdtempSync(join(dir, 'legacy-'));
  writeFileSync(join(path, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  restart(path);
  return path;
}
it.each(['full', 'six-field'] as const)(
  'replays the %s hash and IDs of a page-only snapshot',
  (format) => {
    const frozen = legacyLog.find((e) => e.event_type === 'EvidenceSnapshotFrozen')!;
    const snapshot = scheduleEvents.EvidenceSnapshotFrozen.parse(frozen.payload);
    const submitted = legacyLog.find((e) => e.event_type === 'EvidenceSubmitted')!;
    const body = addressedProposal.parse(submitted.payload);
    const extra = {
      ...submitted,
      event_id: randomUUID(),
      idempotency_key: 'later-excerpt',
      payload: { ...body, model_proposal: { ...body.model_proposal, excerpt: '同页的另一条原话' } },
    };
    const history = legacyLog.slice(0, frozen.seq);
    history.splice(submitted.seq, 0, extra);
    const prefix = history.map((event, index) => {
      let payload = event.payload;
      if (format === 'six-field' && event.event_type === 'RunScheduled') {
        const plan = scheduleEvents.RunScheduled.parse(payload);
        delete plan.initial_rules;
        payload = plan;
      }
      if (format === 'six-field' && event === frozen) {
        // SHA-256 of the archived item's original six JSON fields, in their stored order.
        payload = {
          ...snapshot,
          content_hash: '5e291687a23de81ee1ed2d192cf1683535914bedadec96fd4d4243cbdd119e3d',
        };
      }
      return { ...event, seq: index + 1, payload };
    });
    openLegacy(prefix);
    const [host, reviewer] = jobs() as [WorkOrder, WorkOrder];
    expect([host.delivery_mode, reviewer.delivery_mode]).toEqual(['unrestricted', 'unrestricted']);
    expect(host.evidence_ids).toEqual([submitted.event_id]);
    expect(reviewer.evidence_ids).toEqual(host.evidence_ids);
    expect(() => writer.submit(reviewer.token, 'read_evidence', { id: extra.event_id })).toThrow(
      /reference/,
    );
    expect(events('EvidenceSnapshotFrozen')).toEqual([prefix.at(-1)]);
    expect(writer.readFrom(1).slice(0, prefix.length)).toEqual(prefix);
  },
);
it('recovers an interrupted historical launch retry using only the public D1 work order', () => {
  const retry = legacyLog.findIndex((e) => e.event_type === 'StageRetryRequested');
  const prefix = legacyLog.slice(0, retry + 1);
  openLegacy(prefix);
  const run = prefix.at(-1)!.stream_id;
  expect(jobs()[0]?.binding.variant).toBe('d1');
  finish(jobs()[0]!);
  expect(launcher.history.map((o) => o.binding.variant)).toEqual(['d1']);
  expect(scheduler.inspect('ws', run).run.state).toBe('awaiting-decision');
  expect(writer.readFrom(1).slice(0, prefix.length)).toEqual(prefix);
});

it('keeps a launch policy violation terminal across restart', () => {
  const run = scheduler.start('ws', config());
  submit(jobs()[0]!);
  while (jobs()[0]?.binding.variant !== 'd1') finish(jobs()[0]!);
  invalid(jobs()[0]!);
  const retry = jobs()[0]!;
  launcher.live.delete(retry.binding.attempt_id);
  scheduler.settle(
    'ws',
    retry.binding.attempt_id,
    'policy_violation',
    undefined,
    'policy_violation',
  );
  restart();
  expect(scheduler.inspect('ws', run).run.state).toBe('failed');
  expect(() => scheduler.retryStage('ws', run)).toThrow('策略违规');
  expect(jobs()).toHaveLength(0);
});

it('replays settled v1 D2 output, failed attempts, scores and decisions without appending events', () => {
  const path = openLegacy(legacyLog);
  const run = events('RunScheduled')[0]!.stream_id;
  const view = applyEvents(emptySchedule(), writer.readFrom(1)).view;
  const state = scheduler.inspect('ws', run).run;
  expect(state.research?.card).not.toHaveProperty('delivery_boundary');
  expect(state.research).not.toHaveProperty('discovery_exclusion');
  expect(state).toMatchObject({
    state: 'completed',
    stages: { 'launch-research': 'completed', 'awaiting-decision': 'completed' },
    research: {
      card: {
        score: 15,
        grade: 'C',
        score_basis: { earned: 15, possible: 100 },
        dimensions: { hourly_return: { tier: 3, points: 15 } },
        deferred_dimensions: [],
        launch: { d1: { status: 'completed' }, d2: { status: 'completed' } },
      },
    },
  });
  const history = economicsHistory(view, run);
  expect(history.map((h) => h.outcome)).toEqual(['completed', 'completed', 'failed', 'invalid']);
  expect(history[0]?.metrics.map((m) => m.estimate)).toEqual([48000, 60, 48000, 1, 10]);
  expect(history[1]?.output?.status).toBe('insufficient_inputs');
  expect(history[3]).toMatchObject({ failure_kind: 'invalid_output', output: null, metrics: [] });
  expect(history[0]?.metrics).toEqual(state.research?.card?.launch?.metrics);
  expect(
    opportunityDetail(view, state.config.opportunity_id!)?.decisions.map((d) => d.action),
  ).toEqual(['approve']);
  restart(path);
  expect(scheduler.inspect('ws', run).run).toEqual(state);
  expect(writer.readFrom(1)).toEqual(legacyLog);
  expect(launcher.history).toHaveLength(0);
});
it('pins opportunity parameters for D2 only and replays isolated recalculations and decisions', () => {
  const view = () => applyEvents(emptySchedule(), writer.readFrom(1)).view;
  const end = legacyLog.findIndex((e) => e.event_type === 'DecisionRecorded');
  const path = openLegacy(legacyLog.slice(0, end));
  const run = events('RunScheduled')[0]!.stream_id;
  const item = view().opportunities.values().next().value!;
  const save = (set: typeof syntheticParameters) =>
    writer.append({
      stream_id: item.opportunity_id,
      event_type: 'OperatingParametersSaved',
      payload: parameterSetSchema.parse(set),
      idempotency_key: crypto.randomUUID(),
    }).event_id;
  function output(order: WorkOrder) {
    const d2 = launchEconomicsD2Schema.parse(roleFixture(order));
    for (const [i, row] of d2.inputs.entries()) {
      const guide = order.economics_input_guide!.inputs[i]!;
      if (guide.candidate_options.length) row.candidates = structuredClone(guide.candidate_options);
    }
    return d2;
  }
  function settle(order: WorkOrder, d2 = output(order)) {
    launcher.live.delete(order.binding.attempt_id);
    scheduler.settle('ws', order.binding.attempt_id, 'completed', d2);
  }
  const first = scheduler.inspect('ws', run).attempts.at(-1)!;
  const original = scheduler.inspect('ws', run).run;
  expect(original.research?.card?.launch?.d2?.status).toBe('insufficient_inputs');
  const legacy = writer.readFrom(1).map((event) => {
    if (
      event.event_type === 'AttemptStarted' &&
      event.payload &&
      typeof event.payload === 'object' &&
      !Array.isArray(event.payload)
    )
      delete event.payload.parameter_version;
    return event;
  });
  expect(applyEvents(emptySchedule(), legacy).runs.get(run)?.run).toEqual(original);
  const timeline = writer.readFrom(1);
  const partial = save({ ...syntheticParameters, params: syntheticParameters.params.slice(0, 4) });
  const before = launcher.history.length;
  expect(() => scheduler.recalculateEconomics('ws', run, null)).toThrow('已更新');
  scheduler.recalculateEconomics('ws', run, partial);
  const active = jobs()[0]!;
  expect(active.input_artifacts).toEqual(first.input_artifacts);
  expect(active.user_params).toHaveLength(4);
  expect(active.operating_scope).toEqual(syntheticParameters.scope);
  expect(active.untrusted_fields).toContain('operating_scope');
  expect(
    writer.submit(active.token, 'read_evidence', { id: active.evidence_ids[0] }),
  ).toMatchObject({ evidence_id: active.evidence_ids[0] });
  expect(() => writer.submit(active.token, 'read_evidence', { id: partial })).toThrow();
  expect(() => submit(active)).toThrow();
  expect(() =>
    writer.submit(active.token, 'report_gap', {
      idempotency_key: 'legacy-gap',
      message: '缺口',
      next_action: '核对',
      evidence_refs: [],
    }),
  ).toThrow(/unavailable/);
  expect(() =>
    writer.submit(active.token, 'request_finish', {
      idempotency_key: 'legacy-finish',
      reason: '收工',
      evidence_refs: [],
    }),
  ).toThrow(/unavailable/);
  expect(() => scheduler.recalculateEconomics('ws', run, partial)).toThrow('正忙');
  const full = save(syntheticParameters);
  // Edit a previously pinned value, too. This running attempt must still accept the old quote.
  const next = save({
    ...syntheticParameters,
    params: syntheticParameters.params.map((p) =>
      p.param_id === 'price_fen' ? { ...p, value: p.value + 1000 } : p,
    ),
  });
  const partialOutput = output(active);
  partialOutput.notes = ['合成核对表，报价为 48763'];
  partialOutput.missing_user_inputs = ['合成核对表'];
  settle(active, partialOutput);
  const partialEntry = economicsHistory(view(), run)[0]!;
  expect(partialEntry).toMatchObject({
    version: partial,
    output: { status: 'insufficient_inputs', notes: [] },
  });
  expect(partialEntry.metrics.map((m) => m.kind)).toEqual([
    'scenario',
    'unavailable',
    'unavailable',
    'unavailable',
    'unavailable',
  ]);
  expect(partialEntry.metrics[0]?.estimate).toBe(48000);
  expect(partialEntry.metrics[2]?.missing_inputs).toContain('production_min');
  expect(JSON.stringify(partialEntry.metrics[0]?.assumptions)).not.toContain('48763');
  expect(partialEntry.output?.missing_user_inputs).not.toContain('合成核对表');
  writer.append({
    stream_id: run,
    event_type: 'DecisionRecorded',
    idempotency_key: 'approve',
    payload: { opportunity_id: item.opportunity_id, action: 'approve' },
  });
  scheduler.recalculateEconomics('ws', run, next);
  settle(jobs()[0]!);
  let history = economicsHistory(view(), run);
  expect(history[0]?.output?.status).toBe('completed');
  expect(history[0]?.metrics.map((m) => [m.kind, m.estimate])).toEqual(
    [49000, 60, 49000, 1, 10].map((v) => ['scenario', v]),
  );
  expect(history.map((h) => h.version)).toEqual([next, partial, null, null, null]);
  expect(scheduler.inspect('ws', run).run.research?.card?.launch?.metrics).toEqual(
    history[0]?.metrics,
  );
  for (const mutate of ['ref', 'value', 'input', 'conversion'] as const) {
    scheduler.recalculateEconomics('ws', run, next);
    const attempt = jobs()[0]!;
    const invalid = output(attempt);
    const p = invalid.inputs[0]!.candidates[0]!;
    if (mutate === 'ref') p.ref = 'private-unknown';
    if (mutate === 'value') p.value!++;
    if (mutate === 'conversion') p.conversion = '元→分';
    if (mutate === 'input') invalid.inputs[1]!.candidates = [p];
    expect(() => settle(attempt, invalid)).toThrow(/user parameter/);
    expect(jobs()).toHaveLength(0);
    expect(economicsHistory(view(), run)[0]).toMatchObject({
      failure_kind: 'invalid_output',
      outcome: 'failed',
      output: null,
      metrics: [],
    });
  }
  expect(launcher.history.slice(before).every((o) => o.binding.variant === 'd2')).toBe(true);
  expect(events('DecisionRecorded')).toHaveLength(1);
  expect(view().opportunities.get(item.opportunity_id)?.status).toBe('已批准试验');
  expect(scheduler.inspect('ws', run).run.state).toBe('completed');
  expect(writer.readFrom(1).slice(0, timeline.length)).toEqual(timeline);
  expect(operatingParameters(view(), item.opportunity_id, full).params).toEqual(
    syntheticParameters.params,
  );
  history = economicsHistory(view(), run);
  restart(path);
  expect(economicsHistory(view(), run)).toEqual(history);
  expect(jobs()).toHaveLength(0);
  const modern = scheduler.start('ws', { ...config(), opportunity_id: item.opportunity_id });
  submit(jobs()[0]!);
  while (jobs().length) {
    expect(jobs()[0]).not.toHaveProperty('user_params');
    expect(jobs()[0]).not.toHaveProperty('operating_scope');
    expect(JSON.stringify(jobs()[0])).not.toContain(syntheticParameters.scope.pricing_unit);
    expect(JSON.stringify(jobs()[0])).not.toMatch(/49763|合成核对表/);
    finish(jobs()[0]!);
  }
  expect(() => scheduler.recalculateEconomics('ws', modern, next)).toThrow('仅支持重算');
  expect(economicsHistory(view(), modern)).toEqual([]);
  // The original deadline has passed. A separate recalculation has a bounded budget of its own.
  time += scheduler.inspect('ws', run).plan.deadline_ms + 1;
  scheduler.recalculateEconomics('ws', run, next);
  const expired = jobs()[0]!;
  time += expired.limits.run_ms;
  scheduler.tick();
  expect(launcher.cancelled).toContain(expired.binding.attempt_id);
  expect(() =>
    writer.submit(expired.token, 'read_evidence', { id: expired.evidence_ids[0] }),
  ).toThrow();
  settle(expired);
  expect(economicsHistory(view(), run)[0]?.outcome).toBe('interrupted');
  expect(view().runs.get(run)?.state).toBe('completed');
  const scopeOnly = save({ ...syntheticParameters, params: [] });
  scheduler.recalculateEconomics('ws', run, scopeOnly);
  const scopedOrder = jobs()[0]!;
  expect(scopedOrder.user_params).toEqual([]);
  expect(scopedOrder.operating_scope).toEqual(syntheticParameters.scope);
  expect(scopedOrder.untrusted_fields).toContain('operating_scope');
  const scopedOutput = output(scopedOrder);
  scopedOutput.notes = [syntheticParameters.scope.pricing_unit];
  scopedOutput.missing_user_inputs = [syntheticParameters.scope.deliverable];
  settle(scopedOrder, scopedOutput);
  const entry = economicsHistory(view(), run)[0]!;
  expect(entry.output?.notes).toEqual([]);
  expect(entry.output?.missing_user_inputs).not.toContain(syntheticParameters.scope.deliverable);
});

const incidentLog = resolve('workspace/incidents/2026-11-27-d2/events.jsonl');
it.skipIf(!existsSync(incidentLog))(
  'recovers the November D2 incident from a copy of its original event stream',
  () => {
    const path = mkdtempSync(join(dir, 'incident-'));
    copyFileSync(incidentLog, join(path, 'events.jsonl'));
    restart(path);
    const prefix = writer.readFrom(1);
    const run = events('RunScheduled').at(-1)!.stream_id;
    const old = scheduler.inspect('ws', run);
    expect(old.run.state).toBe('failed');
    expect(old.retries['launch-research']?.count).toBe(1);
    expect(old.attempts.filter((a) => a.binding.variant === 'd2')).toHaveLength(4);
    scheduler.retryStage('ws', run);
    const order = jobs()[0]!;
    expect(order.binding.variant).toBe('d1');
    expect(order).not.toHaveProperty('user_params');
    expect(order).not.toHaveProperty('previous_validation');
    finish(order);
    const final = scheduler.inspect('ws', run).run;
    expect(final.state).toBe('awaiting-decision');
    expect(final.research?.card?.launch).toMatchObject({
      d1: { status: 'completed' },
      d2: null,
      metrics: [],
    });
    expect(launcher.history).toHaveLength(1);
    expect(writer.readFrom(1).slice(0, prefix.length)).toEqual(prefix);
    restart(path);
    expect(scheduler.inspect('ws', run).run).toEqual(final);
  },
);

it.each(vetoKeys.options)(
  'pins trend inputs, keeps review blind and skips public research for a %s veto',
  (key) => {
    const base = config();
    if (base.mode !== 'discovery') throw new Error('Expected discovery fixture');
    const runId = scheduler.start('ws', { ...base, discovery_lens: 'trend', concurrency: 1 });
    const surfer = jobs()[0]!;
    const plan = scheduleEvents.RunScheduled.parse(events('RunScheduled')[0]!.payload);
    expect(plan.run.config).toMatchObject({ discovery_lens: 'trend' });
    expect(plan.run.trend_window?.end_date).toBe(
      new Date(plan.run.started_at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }),
    );
    expect(surfer.slice?.query_roles).toContain('recent_trend');
    function source(path: string, excerpt: string, fields: Record<string, unknown>) {
      return evidenceAckSchema.parse(
        writer.submit(surfer.token, 'submit_evidence', {
          ...proposal,
          idempotency_key: path,
          source_url: 'https://example.org/' + path,
          excerpt,
          ...fields,
        }),
      ).evidence_id;
    }
    const trend = source('trigger', '新章节已上线', { proposed_type: 'trend_trigger' });
    const quote = '求现成的攻略';
    const buyer = source('buyer', quote, {
      proposed_type: 'explicit_paid_request',
      buyer_voice: { quote, kind: 'reason' },
    });
    const sales = source('sales', '已售 86 件', {
      proposed_type: 'platform_sales',
      platform_counter: { kind: 'units_sold', display: '已售 86 件' },
    });
    const report = roleSchemas.surfer.parse(roleFixture(surfer));
    report.queries.push({
      text: '近期发布',
      query_role: 'recent_trend',
      channel: 'official',
      result: 'evidence_submitted',
      evidence_ids: [trend],
    });
    settleOutput(surfer, report);
    const host = jobs()[0]!;
    const h = roleSchemas.host.parse(roleFixture(host));
    const motive = {
      category: 'convenience',
      status: 'source_statement_checked',
      quote,
      evidence_id: buyer,
      assumption: null,
    } as const;
    h.candidates = [
      {
        title: 'HOST-CANDIDATE',
        delivery_assessment: { status: 'unknown', reason: '需核实交付流程', evidence_refs: [] },
        payer: '玩家',
        offering: '录屏',
        claims: ['C1'],
        buyer_motives: [motive],
      },
    ];
    settleOutput(host, h);
    const reviewer = jobs()[0]!;
    expect(reviewer.binding.role).toBe('reviewer');
    expect(reviewer.artifacts).toEqual([]);
    expect(reviewer.input_artifacts).toEqual([]);
    expect(JSON.stringify(reviewer)).not.toMatch(/HOST-CANDIDATE|buyer_motives|convenience/);
    expect(reviewer.evidence).toEqual(host.evidence);
    const r = roleSchemas.reviewer.parse(roleFixture(reviewer));
    r.evidence_level = { level: 'E2', basis: [sales], note: '平台展示、未独立核实' };
    r.veto[key] = { result: 'fail', basis: [buyer], note: '合成审查理由' };
    r.buyer_motives = [{ ...motive, status: 'inferred', assumption: '假设留言者想节省准备时间' }];
    settleOutput(reviewer, r);
    const editor = jobs()[0]!;
    const card = roleSchemas.editor.parse(roleFixture(editor));
    card.selected_candidate_index = 0;
    card.delivery_assessment = null;
    card.veto = r.veto;
    card.evidence_level = { level: 'E2', basis: [sales] };
    card.trend = { evidence_id: trend, window_status: 'unknown' };
    card.compliant_variants = [
      {
        status: 'unverified',
        payer: '玩家',
        offering: '原创攻略',
        avoids: [key],
        rationale: '自行撰写攻略。',
      },
    ];
    settleOutput(editor, card);
    for (const order of [surfer, host, reviewer, editor]) {
      expect(order.discovery_lens).toBe('trend');
      expect(order.trend_window).toEqual(plan.run.trend_window);
    }
    expect(launcher.history.some((o) => o.binding.role === 'researcher')).toBe(false);
    const current = scheduler.inspect('ws', runId).run;
    expect(current).toMatchObject({
      state: 'awaiting-decision',
      stages: { 'launch-research': 'skipped' },
      coverage: { trend_queries: 1, trend_sources: 1, buyers: 2 },
    });
    expect(researchSchema.parse(current.research).card).toMatchObject({
      compliance_veto: {
        message: '需求存在，但这个做法被否决。',
        items: [{ key, reason: '合成审查理由', rule: plan.initial_rules!.rules.veto_checks[key] }],
      },
      trend: {
        evidence_id: trend,
        visible_at: host.evidence.find((e) => e.evidence_id === trend)!.received_at,
        time_source: 'program_receipt',
        status: 'inferred',
      },
      recommendable: false,
      launch_plan: null,
      compliant_variants: card.compliant_variants,
    });
    expect(current.research?.card?.buyer_motives).toContainEqual({
      role: 'host',
      candidate: 'HOST-CANDIDATE',
      motives: [motive],
    });
    restart();
    expect(scheduler.inspect('ws', runId).run).toEqual(current);
    expect(jobs()).toEqual([]);
  },
);

const onlineMarket = {
  delivery_mode: 'online_only' as const,
  region: null,
  currency: null,
  language: null,
  platforms: [],
  notes: null,
};
it.each([
  ['online_only', 'requires_offline', 'outside_boundary', '需要当面归还手机'],
  ['unrestricted', 'requires_offline', 'allowed', '需要当面归还手机'],
  ['online_only', 'unknown', 'needs_evidence', '交付流程缺少公开说明'],
  ['unrestricted', 'unknown', 'allowed', '交付流程缺少公开说明'],
  ['online_only', 'fully_online', 'allowed', '买家通过网络下载文件'],
] as const)(
  'gates a deep dive with %s and %s before issuing D1',
  (mode, status, outcome, reason) => {
    const view = followProjection(writer);
    const opportunity = prepareRun(view(), config()).opportunity!;
    const runId = scheduler.start(
      'ws',
      {
        ...defaultConfig(),
        mode: 'deep_dive',
        opportunity_id: opportunity.opportunity_id,
        surfers: 1,
        targets: config().targets,
        market: { ...onlineMarket, delivery_mode: mode },
      },
      {},
      opportunity,
    );
    const surfer = jobs()[0]!;
    const ref = submit(surfer, proposal.source_url, { excerpt: reason }).evidence_id;
    finish(surfer);
    for (const order of jobs()) finish(order);
    const editor = jobs()[0]!;
    const card = roleSchemas.editor.parse(roleFixture(editor));
    card.delivery_assessment = { status, reason, evidence_refs: status === 'unknown' ? [] : [ref] };
    settleOutput(editor, card);
    const blocked = outcome !== 'allowed';
    expect(jobs().map((o) => o.binding.variant)).toEqual(blocked ? [] : ['d1']);
    drain();
    const run = view().runs.get(runId)!;
    expect(run.state).toBe('awaiting-decision');
    expect(run.stages['launch-research']).toBe(blocked ? 'skipped' : 'completed');
    expect(run.research?.card).toMatchObject({
      compliance_veto: null,
      evidence_level: card.evidence_level,
      delivery_boundary: {
        kind: 'inferred',
        selected_candidate_index: null,
        assessment: card.delivery_assessment,
        outcome,
        blocked,
      },
    });
    const item = view().opportunities.get(opportunity.opportunity_id)!;
    if (blocked) {
      expect(run.research!.card!.summary).toContain(reason);
      expect(run.research!.card!.recommendable).toBe(false);
      expect(item.status).toBe(status === 'unknown' ? '交付待补证' : '超出交付边界');
      expect(decisionError(view(), item, 'approve')).toBe(item.status);
      expect(decisionError(view(), item, 'pause')).toBeNull();
      if (status === 'unknown')
        expect(relayIntake().generate(runId).questions[0]?.origin_ref).toBe('delivery_assessment');
    } else expect(decisionError(view(), item, 'approve')).toBeNull();
    for (const order of launcher.history) {
      expect(order.delivery_mode).toBe(mode);
      expect(order.untrusted_fields).not.toContain('delivery_mode');
    }
    restart();
    expect(scheduler.inspect('ws', runId).run).toEqual(run);
  },
);

it.each(['mixed', 'all_offline'] as const)(
  'filters %s discovery candidates before selecting a main offering',
  (scenario) => {
    const view = followProjection(writer);
    const prepared = prepareRun(view(), { ...config(), market: onlineMarket, concurrency: 1 });
    const item = prepared.opportunity!;
    const runId = scheduler.start('ws', prepared.config, {}, item);
    const surfer = jobs()[0]!;
    const ref = submit(surfer, proposal.source_url, {
      excerpt: '须当面交还手机。攻略可在线下载。',
    }).evidence_id;
    finish(surfer);
    const host = jobs()[0]!;
    const output = roleSchemas.host.parse(roleFixture(host));
    const offline = {
      title: '手机短租',
      payer: '现场观众',
      offering: '租借手机',
      claims: ['C1'],
      buyer_motives: [],
      delivery_assessment: {
        status: 'requires_offline' as const,
        reason: '须当面交还手机',
        evidence_refs: [ref],
      },
    };
    const online = {
      ...offline,
      title: '观演攻略',
      offering: '下载攻略',
      delivery_assessment: {
        status: 'fully_online' as const,
        reason: '攻略可在线下载',
        evidence_refs: [ref],
      },
    };
    output.candidates =
      scenario === 'mixed'
        ? [
            offline,
            online,
            {
              ...offline,
              title: '未明确的服务',
              delivery_assessment: { status: 'unknown', reason: '未见交付说明', evidence_refs: [] },
            },
          ]
        : [offline, { ...offline, title: '现场归还相机', offering: '短租相机' }];
    if (scenario === 'all_offline')
      output.compliant_variants = [
        {
          status: 'unverified',
          payer: online.payer,
          offering: online.offering,
          avoids: ['ip'],
          rationale: '自行编写攻略',
        },
        {
          status: 'unverified',
          payer: online.payer,
          offering: '现场咨询',
          avoids: ['privacy'],
          rationale: '避免收集身份信息',
        },
      ];
    settleOutput(host, output);
    const reviewer = jobs()[0]!;
    expect(reviewer.artifacts).toEqual([]);
    expect(reviewer).not.toHaveProperty('eligible_candidate_indices');
    if (scenario === 'all_offline') {
      const review = roleSchemas.reviewer.parse(roleFixture(reviewer));
      review.veto.ip = { result: 'fail', basis: [ref], note: '需取得授权' };
      settleOutput(reviewer, review);
    } else {
      finish(reviewer);
    }
    if (scenario === 'mixed') {
      const editor = jobs()[0]!;
      expect(editor.eligible_candidate_indices).toEqual([1]);
      const card = roleSchemas.editor.parse(roleFixture(editor));
      card.selected_candidate_index = 0;
      card.delivery_assessment = null;
      card.payer.statement = offline.payer;
      card.offering.statement = offline.offering;
      expect(
        invalid(editor, card).checks.some((c) => c.detail.includes('selected_candidate_index')),
      ).toBe(true);
      const retry = jobs()[0]!;
      expect(retry.eligible_candidate_indices).toEqual([1]);
      card.selected_candidate_index = 1;
      card.offering.statement = online.offering;
      settleOutput(retry, card);
      expect(jobs()[0]!.binding.variant).toBe('d1');
      drain();
      const stored = view().runs.get(runId)!.research!.card!;
      expect(stored.offering?.statement).toBe(online.offering);
      expect(stored.delivery_boundary).toMatchObject({
        outcome: 'allowed',
        selected_candidate_index: 1,
        assessment: online.delivery_assessment,
        candidates: [{ excluded: true }, { excluded: false }, { excluded: false }],
      });
      expect(relayIntake().generate(runId).subject).toContain(online.title);
    } else {
      expect(launcher.history.map((o) => o.binding.role)).toEqual(['surfer', 'host', 'reviewer']);
      const run = view().runs.get(runId)!;
      expect(run).toMatchObject({
        state: 'awaiting-decision',
        stages: { digesting: 'skipped', 'launch-research': 'skipped' },
        research: {
          card: null,
          discovery_exclusion: {
            outcome: 'no_eligible_candidate',
            blocked: true,
            kind: 'inferred',
            compliance_veto: { items: [{ key: 'ip' }] },
            candidates: output.candidates.map((c) => ({
              title: c.title,
              assessment: c.delivery_assessment,
              excluded: true,
            })),
          },
        },
      });
      const message = run.research!.discovery_exclusion!.message;
      expect(message).toContain('零推荐');
      const opportunity = view().opportunities.get(item.opportunity_id)!;
      expect(opportunity.status).toBe(message);
      expect(decisionError(view(), opportunity, 'approve')).toBe(message);
      expect(run.research!.discovery_exclusion!.compliant_variants).toEqual([
        output.compliant_variants[0],
      ]);
      expect(prepareRun(view(), { runId, index: 0 }).config.market).toEqual(onlineMarket);
      const timeline = writer.readFrom(1);
      // Resume after reveal and after each skipped stage, before the decision event.
      const reveal = timeline.findIndex((e) => e.event_type === 'ReviewRevealed');
      for (let end = reveal + 1; end < timeline.length; end++) {
        openLegacy(timeline.slice(0, end));
        expect(scheduler.inspect('ws', runId).run.research).toEqual(run.research);
        expect(scheduler.inspect('ws', runId).run.state).toBe('awaiting-decision');
        expect(
          events('StageChanged').filter(
            (e) => (e.payload as { status: string }).status === 'skipped',
          ),
        ).toHaveLength(2);
        expect(jobs()).toEqual([]);
      }
    }
  },
);
