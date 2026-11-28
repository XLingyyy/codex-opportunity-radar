import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMockApi, defaultConfig, fixtureEvents } from '@radar/mock-api';
import { createHash } from 'node:crypto';
import { deliveryModeFor, eventPayloads, newRun } from '@radar/contracts';
import { WorkspaceWriter, loadRules, pinRulesForGeneration } from '@radar/core';
import { BackendError, capabilityGates } from '@radar/codex-backend';
import { binding } from '../../../packages/gateway/test/support.js';
import { DesktopHost } from '../src/main/host.js';
import { Capabilities, unchecked } from '../src/main/capabilities.js';

let base: string,
  path: string | null,
  host: DesktopHost,
  report = unchecked();
const external = vi.fn(async () => {}),
  log = vi.fn();
const dialog = { kind: 'dialog' } as const;
const onlineMarket = {
  region: '合成地区',
  currency: null,
  language: null,
  platforms: ['合成平台'],
  notes: null,
  delivery_mode: 'online_only' as const,
};
const config = {
  ...defaultConfig(),
  mode: 'discovery' as const,
  topic: '合成主题',
  concurrency: 12,
  surfers: 5,
};
const start = vi.fn(),
  cancel = vi.fn();
function folder(name: string) {
  const p = join(base, name);
  mkdirSync(p, { recursive: true });
  return p;
}
it('logs only the attempt ID and backend category for launcher errors', async () => {
  host = new DesktopHost({
    data: join(base, 'data'),
    excluded: [],
    choose: async () => path,
    external,
    log,
    capabilities: { cached: async () => ({ report, cmd: undefined }), check: async () => report },
    launcher: ({ onError }) => {
      onError!(binding, 'output_schema_rejected');
      onError!(binding, new BackendError('timeout', 'PRIVATE-SERVER-TEXT'));
      onError!(binding, new Error('PRIVATE-SERVER-TEXT'));
      // A promise rejection can carry an arbitrary value at runtime.
      onError!(binding, 'PRIVATE-SERVER-TEXT' as never);
      return {
        start,
        requestCancel: cancel,
        confirmedStopped: () => true,
        forceStopTree: () => true,
        close() {},
        updateCapability() {},
      };
    },
  });
  await host.createWorkspace();
  expect(log.mock.calls).toEqual(
    ['output_schema_rejected', 'timeout', 'backend', 'backend'].map((kind) => [
      'backend',
      binding.attempt_id,
      kind,
    ]),
  );
});
function make() {
  return new DesktopHost({
    data: join(base, 'data'),
    excluded: ['tmp', 'repo', 'app'].map((n) => join(base, n)),
    choose: async () => path,
    external,
    log,
    capabilities: { cached: async () => ({ report, cmd: undefined }), check: async () => report },
    launcher: () => ({
      start,
      requestCancel: cancel,
      confirmedStopped: () => false,
      forceStopTree: () => true,
      updateCapability() {},
      close() {},
    }),
  });
}
beforeEach(() => {
  mkdirSync(resolve('workspace/tests'), { recursive: true });
  base = mkdtempSync(resolve('workspace/tests/desktop-'));
  report = unchecked();
  path = folder('工作区');
  host = make();
  vi.clearAllMocks();
});
afterEach(async () => {
  await host.close(0);
  rmSync(base, { recursive: true, force: true, maxRetries: 3 });
});

it('rejects unsafe or nonempty directories, non-workspaces and cancelled dialogs', async () => {
  await expect(host.openWorkspace(dialog)).rejects.toThrow('工作区清单');
  writeFileSync(join(path!, 'occupied'), 'x');
  await expect(host.createWorkspace()).rejects.toThrow('空目录');
  for (const dir of ['tmp/sub', 'repo', 'app/sub']) {
    path = folder(dir);
    await expect(host.createWorkspace()).rejects.toThrow('临时目录');
    expect(readdirSync(path)).toEqual([]);
  }
  path = null;
  expect(await host.createWorkspace()).toBeNull();
  expect(await host.openWorkspace(dialog)).toBeNull();
  await expect(host.listOpportunities()).rejects.toThrow('尚未打开工作区');
  await expect(host.openExternal('https://example.org')).rejects.toThrow('尚未打开工作区');
});
it('keeps ten most recent directories, restores, forgets and reopens a moved workspace with its identity', async () => {
  const first = await host.createWorkspace();
  for (let i = 0; i < 10; i++) {
    path = folder('space-' + i);
    await host.createWorkspace();
  }
  const recent = await host.listRecentWorkspaces();
  expect(recent).toHaveLength(10);
  expect(recent[0]?.name).toBe('space-9');
  expect(recent).not.toContainEqual(first);
  await host.openWorkspace({ kind: 'recent', workspace_id: recent[3]!.workspace_id });
  expect((await host.listRecentWorkspaces()).map((i) => i.name)).toEqual([
    recent[3]!.name,
    ...recent.filter((_, i) => i !== 3).map((i) => i.name),
  ]);
  await host.close();
  host = make();
  await host.restore();
  expect((await host.getWorkspace())?.name).toBe(recent[3]!.name);
  await host.forgetRecentWorkspace(recent[3]!.workspace_id);
  const moved = join(base, 'moved');
  await host.close();
  renameSync(join(base, recent[3]!.name), moved);
  path = moved;
  host = make();
  expect((await host.openWorkspace(dialog))?.workspace_id).toBe(recent[3]!.workspace_id);
  await host.close();
  renameSync(moved, join(base, 'missing'));
  host = make();
  await host.restore();
  expect(await host.getWorkspace()).toBeNull();
});
it('preserves a corrupt recent file and starts without a workspace', async () => {
  folder('data');
  const file = join(base, 'data/recent-workspaces.json');
  writeFileSync(file, '[{"invalid":1}]');
  host = make();
  await host.restore();
  expect(await host.listRecentWorkspaces()).toEqual([]);
  expect(readFileSync(file + '.bak', 'utf8')).toBe('[{"invalid":1}]');
});
it('gates creation, links discovery, enforces global slots and isolates live subscriptions', async () => {
  await host.createWorkspace();
  await expect(host.createRun(config)).rejects.toThrow('完成检查');
  expect(await host.listOpportunities()).toEqual([]);
  expect(start).not.toHaveBeenCalled();
  report.checks.forEach((c) => {
    c.result = 'pass';
  });
  report.enabled = capabilityGates(report.checks);
  const first = await host.createRun(config),
    second = await host.createRun(config);
  expect(start).toHaveBeenCalledTimes(3);
  const [item] = await host.listOpportunities();
  expect(item).toMatchObject({
    title: config.topic,
    status: '发现中',
    latest_run_id: first.run_id,
  });
  expect((await host.getOpportunity(item!.opportunity_id))?.runs[0]?.run_id).toBe(first.run_id);
  path = folder('next');
  await expect(host.createWorkspace()).rejects.toThrow('请先取消运行');
  const listener = vi.fn(),
    off = host.subscribeRun(first.run_id, listener);
  await host.cancelRun(second.run_id);
  expect(listener).not.toHaveBeenCalled();
  await host.cancelRun(first.run_id);
  expect(listener.mock.calls.length).toBeGreaterThan(0);
  expect(listener.mock.calls.every(([e]) => e.stream_id === first.run_id)).toBe(true);
  off();
  listener.mockClear();
  await host.recordDecision({ opportunity_id: item!.opportunity_id, action: 'pause' });
  expect(listener).not.toHaveBeenCalled();
});
it.each(['online_only', 'legacy'] as const)(
  'creates a gated variant with the parent delivery preference (%s)',
  async (mode) => {
    const mock = createMockApi();
    const parent = (await mock.getRun('RUN-T11'))!;
    if (mode === 'online_only') parent.config.market = onlineMarket;
    else delete parent.config.market;
    const parentOpportunity = (await mock.getOpportunity(parent.config.opportunity_id!))!
      .opportunity;
    const writer = WorkspaceWriter.open(path!);
    writer.append({
      event_type: 'OpportunityRegistered',
      stream_id: parentOpportunity.opportunity_id,
      payload: parentOpportunity,
      idempotency_key: 'parent',
    });
    writer.append({
      event_type: 'RunCreated',
      stream_id: parent.run_id,
      payload: parent,
      idempotency_key: 'run',
    });
    writer.close();
    await host.openWorkspace(dialog);
    await host.setMarketPreference({
      ...onlineMarket,
      delivery_mode: mode === 'legacy' ? 'online_only' : 'unrestricted',
    });
    await expect(host.createVariantRun(parent.run_id, 0)).rejects.toThrow('完成检查');
    report.checks.forEach((c) => {
      c.result = 'pass';
    });
    report.enabled = capabilityGates(report.checks);
    await expect(host.createVariantRun(parent.run_id, 1)).rejects.toThrow();
    expect(await host.listOpportunities()).toHaveLength(1);
    const child = await host.createVariantRun(parent.run_id, 0);
    expect(deliveryModeFor(child.config.market)).toBe(mode === 'legacy' ? 'unrestricted' : mode);
    expect(child).toMatchObject({ config: { mode: 'deep_dive' }, research: null, evidence: [] });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ run_id: child.run_id }),
        delivery_mode: mode === 'legacy' ? 'unrestricted' : mode,
        subject: expect.objectContaining({
          variant_hypothesis: parent.research!.card!.compliant_variants![0],
        }),
        evidence: [],
        artifacts: [],
      }),
    );
    expect(
      (await host.getOpportunity(parentOpportunity.opportunity_id))?.opportunity.latest_run_id,
    ).toBe(parent.run_id);
  },
);
it('gates relay confirmation, binds a detached preview to its session and starts exactly one child', async () => {
  const writer = WorkspaceWriter.open(path!);
  const item = (await createMockApi().listOpportunities())[0]!;
  const seed = newRun(
    'relay-parent',
    { ...defaultConfig(), market: onlineMarket },
    item.updated_at,
  );
  const legacy = loadRules(undefined, 'legacy').rules;
  legacy.rules_version = 'retained-workspace';
  legacy.max_ai_evidence_level = 'E1';
  const inherited = pinRulesForGeneration(legacy, 'current');
  seed.state = 'awaiting-decision';
  seed.gaps = [{ worker_id: 'surfer-1', description: '缺少公开买家原话', next_action: '查看平台' }];
  for (const [stream, event_type, payload] of [
    [item.opportunity_id, 'OpportunityRegistered', item],
    [seed.run_id, 'RunCreated', seed],
    [seed.run_id, 'RulesPinned', pinRulesForGeneration(legacy, 'legacy')],
    [
      seed.run_id,
      'EvidenceSnapshotFrozen',
      {
        evidence_snapshot_id: 'snapshot',
        evidence_ids: [],
        absent_workers: [],
        content_hash: createHash('sha256').update('[]').digest('hex'),
      },
    ],
  ] as const)
    writer.append({
      stream_id: stream,
      event_type,
      payload: eventPayloads[event_type].parse(payload),
      idempotency_key: event_type,
    });
  writer.close();
  await host.openWorkspace(dialog);
  const req = await host.generateRelayRequest(seed.run_id);
  await host.setMarketPreference({ ...onlineMarket, delivery_mode: 'unrestricted' });
  const input = JSON.stringify({
    format_version: 1,
    request_id: req.request_id,
    answers: [
      {
        question_id: 'Q1',
        status: 'found',
        observations: [
          {
            source_url: 'https://shop.example/buyer',
            excerpt: '我愿意付费。',
            buyer_voice: { kind: 'other', quote: '我愿意付费。' },
            locator: '公开问答',
            observed_at: item.updated_at,
            published_at: null,
            proposed_type: 'explicit_paid_request',
          },
        ],
      },
    ],
  });
  const preview = async () => {
    const p = await host.previewRelayImport(req.request_id, input);
    if (!p.ok) throw new Error(JSON.stringify(p.errors));
    return p;
  };
  const before = await preview();
  const rows = before.observations.map((r) => r.row_id);
  await expect(host.confirmRelayImport(req.request_id, before.preview_id, rows)).rejects.toThrow(
    '完成检查',
  );
  await host.openWorkspace(dialog);
  expect(await host.listRelayRequests({ run_id: seed.run_id })).toEqual([req]);
  report.checks.forEach((c) => {
    c.result = 'pass';
  });
  report.enabled = capabilityGates(report.checks);
  await expect(host.confirmRelayImport(req.request_id, before.preview_id, rows)).rejects.toThrow(
    '预览',
  );
  expect(start).not.toHaveBeenCalled();
  expect((await host.getOpportunity(item.opportunity_id))!.runs).toHaveLength(1);
  const current = await preview();
  const [first, second] = await Promise.allSettled(
    [1, 2].map(() => host.confirmRelayImport(req.request_id, current.preview_id, rows)),
  );
  expect(first?.status).toBe('fulfilled');
  expect(second?.status).toBe('rejected');
  const [child] = (await host.getOpportunity(item.opportunity_id))!.runs;
  expect(child).toMatchObject({
    state: 'roundtable',
    config: { market: onlineMarket },
    relay: { request_id: req.request_id, source_run_id: seed.run_id },
  });
  expect(start).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      rules_version: inherited.rules_version,
      delivery_mode: 'online_only',
      rules: expect.objectContaining({
        max_ai_evidence_level: 'E1',
        hourly_return_scoring: 'deferred',
      }),
    }),
  );
  expect(external).not.toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain('我愿意付费');
  expect((await host.getRun(seed.run_id))!.evidence).toEqual([]);
});
it('validates pending redacted material, records decisions and only logs IDs and event types', async () => {
  const writer = WorkspaceWriter.open(path!);
  for (const e of fixtureEvents()) writer.append(e);
  writer.close();
  await host.openWorkspace(dialog);
  const [task] = await host.listManualTasks();
  const item = (await host.listOpportunities()).find((o) => o.status === '待决策')!;
  const input = {
    task_id: task!.task_id,
    observed_at: new Date().toISOString(),
    excerpt: '隐私测试文字',
    redacted: true as const,
    price_kind: 'unknown' as const,
    screenshot: null,
  };
  await expect(host.submitMaterial({ ...input, redacted: false as true })).rejects.toThrow();
  await expect(host.submitMaterial({ ...input, task_id: 'missing' })).rejects.toThrow();
  await host.submitMaterial(input);
  await expect(host.submitMaterial(input)).rejects.toThrow();
  await host.recordDecision({
    opportunity_id: item!.opportunity_id,
    action: 'approve',
    reason: input.excerpt,
  });
  expect(log.mock.calls.map(([name]) => name)).toEqual(['MaterialSubmitted', 'DecisionRecorded']);
  expect(JSON.stringify(log.mock.calls)).not.toContain(input.excerpt);
  expect(external).not.toHaveBeenCalled();
  expect((await host.listManualTasks()).find((t) => t.task_id === task!.task_id)?.material).toEqual(
    input,
  );
  await expect(host.openExternal('file:///private')).rejects.toThrow();
  expect(external).not.toHaveBeenCalled();
  await host.openExternal('https://example.org');
  expect(external).toHaveBeenCalledTimes(1);
});
it('replays repeated historical decisions and appends only a change of action', async () => {
  const writer = WorkspaceWriter.open(path!);
  const fixture = fixtureEvents();
  for (const e of fixture) writer.append(e);
  const ready = fixture
    .filter((e) => e.event_type === 'RunCreated')
    .map((e) => eventPayloads.RunCreated.parse(e.payload))
    .find((run) => run.state === 'awaiting-decision')!;
  const opportunity_id = ready.config.opportunity_id!;
  const payload = { opportunity_id, action: 'abandon' as const };
  const prior = Array.from({ length: 4 }, (_, i) =>
    writer.append({
      stream_id: ready.run_id,
      event_type: 'DecisionRecorded',
      payload,
      idempotency_key: 'legacy-' + i,
    }),
  );
  writer.close();
  await host.openWorkspace(dialog);
  const before = (await host.getOpportunity(opportunity_id))!;
  expect(before.decisions).toEqual(
    prior.map(({ event_id, recorded_at }) => ({ ...payload, event_id, recorded_at })),
  );
  expect(before.opportunity).toMatchObject({
    status: '已放弃',
    updated_at: prior.at(-1)!.recorded_at,
  });
  expect(before.runs[0]).toMatchObject({
    state: 'completed',
    stages: { 'awaiting-decision': 'completed' },
  });
  await expect(host.recordDecision(payload)).rejects.toThrow('已登记为放弃');
  const attempts = await Promise.allSettled(
    [1, 2].map(() => host.recordDecision({ opportunity_id, action: 'approve' })),
  );
  expect(attempts.map((attempt) => attempt.status)).toEqual(['fulfilled', 'rejected']);
  const after = (await host.getOpportunity(opportunity_id))!;
  expect(after.decisions).toHaveLength(5);
  expect(after.opportunity.status).toBe('已批准试验');
  expect(after.runs[0]?.stages).toEqual(before.runs[0]?.stages);
  await host.close();
  const reopened = WorkspaceWriter.open(path!);
  try {
    expect(reopened.readFrom(prior[0]!.seq).slice(0, 4)).toEqual(prior);
  } finally {
    reopened.close();
  }
  host = make();
  await host.restore();
  expect(await host.getOpportunity(opportunity_id)).toEqual(after);
});
it('appends private parameter versions once and restores them without logging the payload', async () => {
  const writer = WorkspaceWriter.open(path!);
  for (const e of fixtureEvents()) writer.append(e);
  writer.close();
  await host.openWorkspace(dialog);
  const id = (await host.listOpportunities())[0]!.opportunity_id;
  const before = await host.getOperatingParameters(id);
  const input = {
    ...before,
    params: [
      {
        param_id: 'price_fen' as const,
        value: 98765,
        unit: 'fen' as const,
        basis: 'estimate' as const,
      },
    ],
    scope: {
      pricing_unit: 'synthetic-private-pricing-unit',
      deliverable: 'synthetic-private-deliverable',
      observation_days: null,
    },
  };
  const outcomes = await Promise.allSettled([
    host.saveOperatingParameters(id, input),
    host.saveOperatingParameters(id, input),
  ]);
  expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'rejected']);
  const saved = await host.getOperatingParameters(id);
  expect(saved.version).toEqual(expect.any(String));
  expect(saved.params).toEqual(input.params);
  expect(log.mock.calls).toEqual([['OperatingParametersSaved', saved.version]]);
  await expect(
    host.saveOperatingParameters(id, {
      ...saved,
      params: [{ ...input.params[0]!, unit: 'minutes' }],
    }),
  ).rejects.toThrow('参数无效');
  // The projected object is detached from the renderer-facing return value.
  saved.params.length = 0;
  await host.close();
  host = make();
  await host.restore();
  expect(await host.getOperatingParameters(id, saved.version)).toEqual({
    ...input,
    version: saved.version,
  });
  expect(await host.getOperatingParameters(id, null)).toEqual(before);
  await expect(host.recalculateEconomics('missing', saved.version)).rejects.toThrow('找不到运行');
});
it('stores workspace market changes and freezes effective markets in RunScheduled', async () => {
  await host.createWorkspace();
  report.checks.forEach((check) => {
    check.result = 'pass';
  });
  report.enabled = capabilityGates(report.checks);
  const preference = onlineMarket;
  const override = { ...preference, region: '其他地区', delivery_mode: 'unrestricted' as const };
  expect(await host.getMarketPreference()).toBeNull();
  expect(deliveryModeFor(await host.getMarketPreference())).toBe('unrestricted');
  expect(await host.setMarketPreference(preference)).toEqual(preference);
  await host.close();
  host = make();
  await host.restore();
  expect(await host.getMarketPreference()).toEqual(preference);
  const inherited = await host.createRun(config);
  const other = await host.createRun({ ...config, market: override });
  const unrestricted = await host.createRun({ ...config, market: null });
  expect(await host.setMarketPreference(null)).toBeNull();
  expect(await host.getMarketPreference()).toBeNull();
  expect((await host.getRun(inherited.run_id))?.config.market).toEqual(preference);
  expect(other.config.market).toEqual(override);
  expect(unrestricted.config.market).toBeNull();
  await host.close(0);
  host = make();
  await host.restore();
  expect((await host.getRun(inherited.run_id))?.config.market).toEqual(preference);
  expect((await host.getRun(other.run_id))?.config.market).toEqual(override);
  await host.close(0);
  const reopened = WorkspaceWriter.open(path!);
  try {
    const events = reopened.readFrom(1);
    expect(
      events
        .filter((e) => e.event_type === 'MarketPreferenceSet')
        .map((e) => [e.stream_id, e.payload]),
    ).toEqual([
      ['workspace', { preference }],
      ['workspace', { preference: null }],
    ]);
    expect(
      events
        .filter((e) => e.event_type === 'RunScheduled')
        .map((e) => eventPayloads.RunScheduled.parse(e.payload).run.config.market),
    ).toEqual([preference, override, null]);
  } finally {
    reopened.close();
  }
});
it('coalesces probes, removes scratch and binds cache reads to both CLI path and version', async () => {
  let version = '1.0.0',
    cliPath = 'synthetic';
  let probedir = '';
  const identity = async () => ({ version, cmd: { file: cliPath, path: cliPath, args: [] } });
  const probe = vi.fn(async (dir: string) => {
    probedir = dir;
    expect(existsSync(dir)).toBe(true);
    return { ...unchecked(version, cliPath), sandbox_backend: 'tested' };
  });
  const store = new Capabilities(base, identity, probe);
  expect((await store.cached()).report.checks.every((c) => c.result === 'not_tested')).toBe(true);
  expect(probe).not.toHaveBeenCalled();
  const [a, b] = await Promise.all([store.check(), store.check()]);
  expect(probe).toHaveBeenCalledTimes(1);
  expect(a).toEqual(b);
  expect(existsSync(probedir)).toBe(false);
  expect((await store.cached()).report).toEqual(a);
  version = '2.0.0';
  expect((await store.cached()).report.enabled?.research).toBe(false);
  cliPath = 'changed';
  version = '1.0.0';
  expect((await store.cached()).report.sandbox_backend).toBe('unknown');
});

it('drains running attempts on quit, waits for settlement and leaves queued work recoverable', async () => {
  report.checks.forEach((c) => {
    c.result = 'pass';
  });
  report.enabled = capabilityGates(report.checks);
  const stopped = vi.fn();
  host = new DesktopHost({
    data: folder('data'),
    excluded: [],
    choose: async () => path,
    external,
    capabilities: { cached: async () => ({ report, cmd: undefined }), check: async () => report },
    launcher: ({ settle }) => ({
      start,
      confirmedStopped: () => false,
      forceStopTree: () => false,
      requestCancel(binding) {
        setTimeout(() => {
          settle(binding.workspace_id, binding.attempt_id, 'interrupted');
          stopped();
        }, 10);
      },
      updateCapability() {},
      close() {
        expect(stopped).toHaveBeenCalledTimes(3);
      },
    }),
  });
  await host.createWorkspace();
  const active = await host.createRun(config),
    queued = await host.createRun(config);
  await host.close(1000);
  const reopened = WorkspaceWriter.open(path!);
  try {
    const events = reopened.readFrom(1);
    expect(events.filter((e) => e.event_type === 'RunCancelled').map((e) => e.stream_id)).toEqual([
      active.run_id,
    ]);
    expect(
      events.filter((e) => e.event_type === 'AttemptStarted' && e.stream_id === queued.run_id),
    ).toHaveLength(0);
    expect(events.filter((e) => e.event_type === 'AttemptSettled')).toHaveLength(3);
  } finally {
    reopened.close();
  }
});
