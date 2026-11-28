import { afterEach, expect, it, vi } from 'vitest';
import { createMockApi, defaultConfig, playbackRunId, workbenchRunId } from '@radar/mock-api';
import type { Envelope } from '@radar/contracts';

import {
  deliveryModeFor,
  relayRequestViewSchema,
  relayPreviewSchema,
  runSchema,
  parameterSetSchema,
} from '@radar/contracts';
import trial from '../../../fixtures/d2-operating-parameters.json' with { type: 'json' };

it('exposes pending and completed relay requests and confirms only a current workspace preview', async () => {
  vi.useFakeTimers();
  const api = createMockApi(30);
  const source = (await api.getRun('RUN-T09'))!;
  const requests = await api.listRelayRequests({ opportunity_id: source.config.opportunity_id! });
  expect(requests.map((r) => relayRequestViewSchema.parse(r).status)).toEqual([
    'pending',
    'completed',
  ]);
  const [pending, completed] = requests;
  const example = (await api.getRun(completed!.new_run_id!))!;
  expect(runSchema.parse(example).research?.card).toMatchObject({
    evidence_level: { level: 'E2' },
    deferred_dimensions: ['hourly_return'],
  });
  const evidence = example.evidence.find((e) => e.external_relay)!;
  expect(example.research?.claims[0]?.relay_evidence_ids).toEqual([evidence.evidence_id]);
  expect(example.research?.card?.relay_evidence_ids).toContain(evidence.evidence_id);
  const request = await api.generateRelayRequest(example.run_id);
  expect(request).toEqual(pending);
  const body = JSON.stringify({
    format_version: 1,
    request_id: request.request_id,
    answers: request.questions.map((q, i) =>
      i
        ? { question_id: q.question_id, status: 'blocked', reason: '验证码' }
        : {
            question_id: q.question_id,
            status: 'found',
            observations: [
              {
                source_url: 'https://shop.example/card',
                excerpt: '标价 18 元',
                locator: '标题',
                observed_at: '2026-11-28T13:00:00Z',
                published_at: null,
                proposed_type: 'seller_offer',
                price: { kind: 'offer', display: '18 元' },
              },
            ],
          },
    ),
  });
  const peek = async () => {
    const p = relayPreviewSchema.parse(await api.previewRelayImport(request.request_id, body));
    if (!p.ok) throw new Error(JSON.stringify(p.errors));
    return p;
  };
  const stale = await peek();
  const current = await peek();
  const row = current.observations[0]!.row_id;
  await expect(api.confirmRelayImport(request.request_id, stale.preview_id, [row])).rejects.toThrow(
    '预览',
  );
  const newRun = await api.confirmRelayImport(request.request_id, current.preview_id, [row]);
  expect(newRun).toMatchObject({
    state: 'roundtable',
    stages: { surfing: 'skipped' },
    relay: { source_run_id: example.run_id },
  });
  await expect(
    api.confirmRelayImport(request.request_id, current.preview_id, [row]),
  ).rejects.toThrow('已完成');
  await api.createWorkspace();
  await vi.advanceTimersByTimeAsync(31);
  expect(await api.getRun(newRun.run_id)).toBeNull();
  await api.openWorkspace({ kind: 'recent', workspace_id: 'synthetic' });
  expect((await api.getRun(newRun.run_id))?.state).toBe('awaiting-decision');
  expect(await api.getRun(example.run_id)).toEqual(example);
});
it('offers the ready mock opportunity a full economics editing and recalculation cycle', async () => {
  const api = createMockApi();
  const ready = (await api.listOpportunities()).find((o) => o.status === '待决策')!;
  const id = ready.opportunity_id,
    run = ready.latest_run_id!;
  const blank = await api.getOperatingParameters(id);
  const parameters = parameterSetSchema.parse(trial);
  const saved = await api.saveOperatingParameters(id, {
    ...blank,
    ...parameters,
    scope: { ...trial.scope, pricing_unit: ' ' + trial.scope.pricing_unit + ' ' },
  });
  expect(saved.scope).toEqual(trial.scope);
  await expect(api.saveOperatingParameters(id, blank)).rejects.toThrow('已更新');
  await expect(api.recalculateEconomics(run, null)).rejects.toThrow('已更新');
  const receipt = await api.recalculateEconomics(run, saved.version);
  const history = await api.getEconomicsHistory(run);
  expect(history[0]).toMatchObject({
    ...receipt,
    version: saved.version,
    output: { status: 'completed' },
  });
  expect(history[0]?.metrics.map((m) => m.estimate)).toEqual([48000, 60, 48000, 1, 10]);
  expect(history[1]?.output?.status).toBe('insufficient_inputs');
  expect((await api.getRun(run))?.research?.card?.launch?.metrics).toEqual(history[0]?.metrics);
  history.length = 0;
  expect(await api.getEconomicsHistory(run)).toHaveLength(2);
  await api.recordDecision({ opportunity_id: id, action: 'approve' });
  const cleared = await api.saveOperatingParameters(id, { ...blank, version: saved.version });
  await api.recalculateEconomics(run, cleared.version);
  expect((await api.getOpportunity(id))?.decisions).toHaveLength(1);
  expect((await api.getEconomicsHistory(run))[0]?.output?.status).toBe('insufficient_inputs');
  expect(await api.getOperatingParameters(id, saved.version)).toEqual(saved);
  await expect(
    api.getOperatingParameters((await api.listOpportunities())[0]!.opportunity_id, saved.version),
  ).rejects.toThrow();
});
it('exposes the deferred dimension and normalized score through both mock read APIs', async () => {
  const api = createMockApi();
  const run = (await api.getRun('RUN-0410'))!;
  const card = run.research!.card!;
  expect(card).toMatchObject({
    score: 15,
    score_basis: { earned: 13, possible: 85 },
    grade: 'C',
    deferred_dimensions: ['hourly_return'],
    dimensions: {
      hourly_return: { tier: null, points: null },
      delivery: { tier: null, points: 0 },
    },
    launch: { d1: { status: 'completed' }, d2: null, metrics: [] },
  });
  expect(card.unknown_dimensions).not.toContain('hourly_return');
  expect((await api.getOpportunity(run.config.opportunity_id!))?.runs[0]?.research?.card).toEqual(
    card,
  );
  await expect(api.recalculateEconomics(run.run_id, null)).rejects.toThrow('仅支持重算');
  expect(await api.getEconomicsHistory(run.run_id)).toEqual([]);
});
afterEach(() => vi.useRealTimers());
it('serves detached opportunity, run, capability, research and task views for UI 01–07', async () => {
  const api = createMockApi();
  const list = await api.listOpportunities();
  expect(list).toHaveLength(8);
  const detail = await api.getOpportunity(list[0]!.opportunity_id);
  expect(detail?.runs[0]?.research?.review?.revealed).toBe(true);
  expect(detail?.opportunity.short_code).toBe('OR-7F3A');
  const run = await api.getRun(workbenchRunId);
  expect(run?.research?.card?.numbers[2]?.estimate).toBeNull();
  expect(run?.research?.card?.score).toBe(64);
  const tasks = await api.listManualTasks(workbenchRunId);
  expect(tasks).toHaveLength(4);
  expect(tasks[3]?.material?.screenshot?.redacted_regions).toBe(2);
  expect(tasks[3]?.confirmation).toBe('human_confirmed');
  expect(JSON.parse(JSON.stringify(detail))).toEqual(detail);
  list[0]!.title = 'changed locally';
  expect((await api.listOpportunities())[0]?.title).toBe('独立开发者产品演示短片');
  expect((await api.getCapabilityReport()).checks.some((c) => c.result === 'partial')).toBe(true);
  expect(await api.getRun('unknown')).toBeNull();
  expect(await api.getOpportunity('unknown')).toBeNull();
});
it('creates both run modes with complete options, cancels once and reports mutations to subscribers', async () => {
  const api = createMockApi();
  const config = defaultConfig();
  const deep = await api.createRun({ ...config, concurrency: 2 });
  expect(deep.config.concurrency).toBe(2);
  expect(deep.workers).toHaveLength(config.surfers);
  expect(config.mode).toBe('deep_dive');
  if (config.mode !== 'deep_dive') throw new Error('Bad fixture config');
  const { mode, opportunity_id, ...options } = config;
  expect((await api.getOpportunity(opportunity_id))?.opportunity.latest_run_id).toBe(deep.run_id);
  const discovery = await api.createRun({ ...options, mode: 'discovery', topic: '合成方向' });
  expect(discovery.config.mode).toBe('discovery');
  const listener = vi.fn();
  const unsubscribe = api.subscribeRun(deep.run_id, listener);
  expect((await api.cancelRun(deep.run_id)).state).toBe('cancelled');
  expect((await api.cancelRun(deep.run_id)).surf_result?.outcome).toBe('cancelled');
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
});
it('accepts redacted human material once and registers decisions as plain events', async () => {
  const api = createMockApi();
  const [task] = await api.listManualTasks();
  const material = {
    task_id: task!.task_id,
    observed_at: '2026-11-26T12:00:00Z',
    excerpt: '合成摘录',
    redacted: true as const,
    price_kind: 'offer' as const,
    screenshot: null,
  };
  await expect(api.submitMaterial({ ...material, redacted: false as true })).rejects.toThrow();
  expect(await api.submitMaterial(material)).toMatchObject({ confirmation: 'human_confirmed' });
  expect((await api.listManualTasks())[0]?.status).toBe('submitted');
  await expect(api.submitMaterial(material)).rejects.toThrow();
  const [opp] = await api.listOpportunities();
  const before = await api.getRun(workbenchRunId);
  await expect(
    api.recordDecision({ opportunity_id: opp!.opportunity_id, action: 'approve' }),
  ).rejects.toThrow('尚未到达待决策');
  for (const action of ['pause', 'abandon'] as const) {
    expect(
      await api.recordDecision({ opportunity_id: opp!.opportunity_id, action }),
    ).toHaveProperty('event_id');
  }
  expect((await api.getRun(workbenchRunId))?.state).toEqual(before?.state);
  expect((await api.getOpportunity(opp!.opportunity_id))?.decisions.map((d) => d.action)).toEqual([
    'pause',
    'abandon',
  ]);
});
it('uses only the latest run for approval and the latest action for duplicate detection', async () => {
  const api = createMockApi();
  const opportunities = await api.listOpportunities();
  const { opportunity_id, latest_run_id } = opportunities.find((o) => o.status === '待决策')!;
  const record = (action: 'approve' | 'pause' | 'abandon', reason?: string) =>
    api.recordDecision({ opportunity_id, action, reason });
  const receipts = [];
  for (const [action, label, status] of [
    ['abandon', '放弃', '已放弃'],
    ['approve', '批准', '已批准试验'],
    ['pause', '暂停', '已暂停'],
    ['approve', '批准', '已批准试验'],
  ] as const) {
    receipts.push((await record(action)).event_id);
    await expect(record(action, '原因有变')).rejects.toThrow('已登记为' + label);
    const detail = (await api.getOpportunity(opportunity_id))!;
    expect(detail.decisions.map((d) => d.event_id)).toEqual(receipts);
    expect(detail.decisions.at(-1)).toMatchObject({
      action,
      recorded_at: detail.opportunity.updated_at,
    });
    expect(
      (await api.listOpportunities()).find((o) => o.opportunity_id === opportunity_id)?.status,
    ).toBe(status);
    expect(await api.getRun(latest_run_id!)).toMatchObject({
      state: 'completed',
      stages: { 'awaiting-decision': 'completed' },
    });
  }
  const { updated_at } = (await api.getOpportunity(opportunity_id))!.opportunity;
  const next = await api.createRun({ ...defaultConfig(), mode: 'deep_dive', opportunity_id });
  expect((await api.getOpportunity(opportunity_id))?.opportunity).toMatchObject({
    latest_run_id: next.run_id,
    status: '已批准试验',
    updated_at,
  });
  await record('pause');
  await expect(record('approve')).rejects.toThrow('尚未到达待决策');
  expect((await api.getRun(next.run_id))?.state).toBe('planned');
  const empty = opportunities.find((o) => o.latest_run_id === null)!;
  await expect(
    api.recordDecision({ opportunity_id: empty.opportunity_id, action: 'approve' }),
  ).rejects.toThrow('尚未到达待决策');
  await api.recordDecision({ opportunity_id: empty.opportunity_id, action: 'abandon' });
});
it('isolates market defaults by workspace and snapshots omitted, explicit and null markets', async () => {
  const api = createMockApi();
  const first = (await api.getWorkspace())!;
  const config = defaultConfig();
  const preference = {
    region: '合成地区',
    currency: null,
    language: null,
    platforms: ['合成平台'],
    notes: null,
  };
  expect(await api.getMarketPreference()).toBeNull();
  expect((await api.createRun(config)).config.market).toBeNull();
  await api.setMarketPreference(preference);
  const inherited = await api.createRun(config);
  expect(inherited.config.market).toEqual(preference);
  expect(deliveryModeFor(inherited.config.market)).toBe('unrestricted');
  expect((await api.createRun({ ...config, market: null })).config.market).toBeNull();
  const override = { ...preference, platforms: [] };
  expect((await api.createRun({ ...config, market: override })).config.market).toEqual(override);
  await api.createWorkspace();
  expect(await api.getMarketPreference()).toBeNull();
  await api.openWorkspace({ kind: 'recent', workspace_id: first.workspace_id });
  expect(await api.getMarketPreference()).toEqual(preference);
  expect(deliveryModeFor(await api.getMarketPreference())).toBe('unrestricted');
  expect(await api.setMarketPreference(null)).toBeNull();
  expect(await api.getMarketPreference()).toBeNull();
  expect((await api.getRun(inherited.run_id))?.config.market).toEqual(preference);
});
it('plays one shared timeline, stops on last unsubscribe and resumes without duplicate steps', async () => {
  vi.useFakeTimers();
  const api = createMockApi(10);
  const seen: Envelope[] = [];
  const cb = (e: Envelope) => seen.push(e);
  const leave = api.subscribeRun(playbackRunId, cb);
  const peer = vi.fn();
  const leavePeer = api.subscribeRun(playbackRunId, peer);
  vi.advanceTimersByTime(10);
  leavePeer();
  vi.advanceTimersByTime(10);
  leave();
  vi.advanceTimersByTime(500);
  expect(seen.map((e) => e.event_type)).toEqual(['SurfProgress', 'EvidenceSubmitted']);
  expect(peer).toHaveBeenCalledTimes(1);
  const off = api.subscribeRun(playbackRunId, cb);
  vi.advanceTimersByTime(50);
  off();
  expect(seen.map((e) => e.event_type)).toEqual([
    'SurfProgress',
    'EvidenceSubmitted',
    'StageChanged',
    'StageChanged',
  ]);
  const run = await api.getRun(playbackRunId);
  expect(run?.state).toBe('roundtable');
  expect(run?.surf_result).toEqual({ outcome: 'exhausted', coverage_met: false });
  expect(run?.evidence.at(-1)?.assessment.quote_match_status).toBe('pending');
  expect(vi.getTimerCount()).toBe(0);
});
it('cancellation stops playback and prevents a later subscription from restarting it', async () => {
  vi.useFakeTimers();
  const api = createMockApi(10);
  const listener = vi.fn();
  const off = api.subscribeRun(playbackRunId, listener);
  await api.cancelRun(playbackRunId);
  const offAgain = api.subscribeRun(playbackRunId, listener);
  vi.advanceTimersByTime(100);
  expect(listener).toHaveBeenCalledTimes(1);
  off();
  offAgain();
});

it('names open discovery by the Beijing date on both sides of midnight UTC+8', async () => {
  vi.useFakeTimers();
  const api = createMockApi();
  for (const [at, date, topic] of [
    ['2026-11-27T15:59:59Z', '2026-11-27', ''],
    ['2026-11-27T16:00:00Z', '2026-11-28', undefined],
  ] as const) {
    vi.setSystemTime(new Date(at));
    const run = await api.createRun({ ...defaultConfig(), mode: 'discovery', topic });
    expect(run.config).not.toHaveProperty('topic');
    expect((await api.getOpportunity(run.config.opportunity_id!))?.opportunity.title).toBe(
      '开放发现 · ' + date,
    );
    await expect(api.retryStage(run.run_id)).rejects.toThrow('没有可重试');
  }
});

it('starts a separate deep dive from the unverified variant on a vetoed card', async () => {
  const api = createMockApi();
  const parent = (await api.getRun('RUN-T11'))!;
  const card = parent.research!.card!;
  expect(card.compliance_veto?.items[0]?.key).toBe('ip');
  expect(card.trend?.time_source).toBe('page_claimed');
  expect(card.launch).toBeUndefined();
  expect(parent.evidence.find((e) => e.proposed_type === 'platform_sales')).toMatchObject({
    sales_notice: '平台展示、未独立核实',
    platform_counter: { kind: 'units_sold', display: '已售 83 件' },
  });
  await expect(
    api.recordDecision({ action: 'approve', opportunity_id: parent.config.opportunity_id! }),
  ).rejects.toThrow('否决');
  const before = await api.listOpportunities();
  await expect(api.createVariantRun(parent.run_id, 1)).rejects.toThrow();
  expect(await api.listOpportunities()).toEqual(before);
  const child = await api.createVariantRun(parent.run_id, 0);
  expect(child.config.mode).toBe('deep_dive');
  expect(child.config.opportunity_id).not.toBe(parent.config.opportunity_id);
  expect(child).toMatchObject({ research: null, evidence: [], state: 'planned' });
  expect(
    (await api.getOpportunity(child.config.opportunity_id!))?.opportunity.variant_hypothesis,
  ).toEqual(card.compliant_variants![0]);
  expect(await api.getRun(parent.run_id)).toEqual(parent);
});

it('exposes the blocked rental and preserves its boundary when a relay runs under new workspace defaults', async () => {
  vi.useFakeTimers();
  const api = createMockApi(30);
  const parent = runSchema.parse(await api.getRun('RUN-T13'));
  const id = parent.config.opportunity_id!;
  const decision = { action: 'approve' as const, opportunity_id: id };
  const detail = (await api.getOpportunity(id))!;
  expect(detail.runs[0]).toEqual(parent);
  expect(detail.opportunity).toMatchObject({ short_code: 'OR-6E13', status: '超出交付边界' });
  expect(parent).toMatchObject({
    config: { market: { delivery_mode: 'online_only' } },
    state: 'awaiting-decision',
    stages: { 'launch-research': 'skipped' },
    research: {
      card: {
        compliance_veto: null,
        recommendable: false,
        launch_plan: null,
        delivery_boundary: {
          kind: 'inferred',
          blocked: true,
          outcome: 'outside_boundary',
          assessment: {
            status: 'requires_offline',
            reason: '需要当面交机和还机。',
            evidence_refs: [parent.evidence[0]!.evidence_id],
          },
        },
      },
    },
  });
  expect(parent.evidence[0]!.title).toContain('当面交机');
  await expect(api.recordDecision(decision)).rejects.toThrow('超出交付边界');
  await api.setMarketPreference({ ...parent.config.market!, delivery_mode: 'unrestricted' });
  const req = await api.generateRelayRequest(parent.run_id);
  const preview = await api.previewRelayImport(
    req.request_id,
    JSON.stringify({
      format_version: 1,
      request_id: req.request_id,
      answers: req.questions.map((q, i) =>
        i
          ? { question_id: q.question_id, status: 'not_found', reason: '未见说明' }
          : {
              question_id: q.question_id,
              status: 'found',
              observations: [
                {
                  source_url: 'https://shop.example/rental',
                  locator: '租赁介绍',
                  excerpt: '挂牌出租长焦手机',
                  proposed_type: 'seller_offer',
                  observed_at: parent.started_at,
                  published_at: null,
                },
              ],
            },
      ),
    }),
  );
  if (!preview.ok) throw new Error(JSON.stringify(preview.errors));
  const child = await api.confirmRelayImport(req.request_id, preview.preview_id, [
    preview.observations[0]!.row_id,
  ]);
  expect(child.config.market).toEqual(parent.config.market);
  await vi.advanceTimersByTimeAsync(31);
  expect(await api.getRun(child.run_id)).toMatchObject({
    state: 'awaiting-decision',
    stages: { 'launch-research': 'skipped' },
    research: {
      card: { delivery_boundary: { outcome: 'needs_evidence', blocked: true }, launch_plan: null },
    },
  });
  await expect(api.recordDecision(decision)).rejects.toThrow('交付待补证');
  await api.recordDecision({ ...decision, action: 'pause' });
  expect((await api.getOpportunity(id))!.opportunity.status).toBe('已暂停');
});
