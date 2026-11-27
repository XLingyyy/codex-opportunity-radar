import { newRun, roleSchemas, type EventName, type Run } from '@radar/contracts';
import research from '../../../fixtures/economics-research.json' with { type: 'json' };
import { defaultConfig } from './fixtures.js';
import { currentPin, settle } from './economics.js';

export function seedTrendOpportunity(
  emit: (stream: string, type: EventName, payload: unknown) => { event_id: string },
  getRun: (id: string) => Run,
) {
  const opportunity_id = '10000000-0000-4000-8000-000000000006';
  const at = '2026-11-27T09:00:00+08:00';
  const title = '新游戏剧情录屏转售（合成案例）';
  const run = newRun(
    'RUN-T11',
    {
      ...defaultConfig(),
      mode: 'discovery',
      topic: title,
      discovery_lens: 'trend',
      targets: { sources: 4, channels: 3, buyers: 1, counterevidence: 1 },
      opportunity_id,
    },
    at,
  );
  emit(run.run_id, 'RunScheduled', {
    run,
    workspace_id: 'synthetic',
    initial_rules: currentPin,
    new_opportunity: {
      opportunity_id,
      short_code: 'OR-6E05',
      title,
      status: '发现中',
      latest_run_id: null,
      updated_at: at,
    },
    tick: 0,
    active_ms: 2700000,
    deadline_ms: 2700000,
    grace_ms: 5000,
  });
  emit(run.run_id, 'RulesPinned', currentPin);
  function source(path: string, excerpt: string, fields: Record<string, unknown>) {
    return emit(run.run_id, 'EvidenceSubmitted', {
      received_at: at,
      binding: {
        workspace_id: 'synthetic',
        run_id: run.run_id,
        stage_id: 'surfing',
        role: 'surfer',
        worker_id: 'surfer-1',
        attempt_id: 'demo',
        lease_generation: 1,
      },
      model_proposal: {
        source_url: 'https://example.org/' + path,
        excerpt,
        locator: '合成页面正文',
        language: 'zh',
        reason_refs: [],
        ...fields,
      },
    }).event_id;
  }
  const quote = '懒得自己打，想看现成剧情。';
  const buyer = source('buyer', '愿意付费。' + quote, {
    proposed_type: 'explicit_paid_request',
    source_channel: 'forum',
    buyer_voice: { kind: 'reason', quote },
  });
  const sales = source('sales', '完整剧情录屏 · 已售 83 件', {
    proposed_type: 'platform_sales',
    source_channel: 'marketplace',
    platform_counter: { kind: 'units_sold', display: '已售 83 件' },
  });
  const trigger = source('release', '新游戏剧情章节上线', {
    source_channel: 'official',
    proposed_type: 'trend_trigger',
    claimed_published_at: '2026-11-25T10:00:00+08:00',
  });
  const rights = source('rights', '权利人声明：禁止转售完整剧情录屏。', {
    source_channel: 'official',
    proposed_type: 'counterevidence',
  });
  emit(run.run_id, 'RoundEvaluated', {
    round: 1,
    coverage: {
      sources: 4,
      channels: 3,
      buyers: 2,
      counterevidence: 1,
      trend_queries: 1,
      trend_sources: 1,
    },
    new_qualified: 4,
    stagnant: 0,
    gaps: [],
    result: { outcome: 'covered', coverage_met: true },
  });
  emit(run.run_id, 'StageChanged', {
    state: 'surfing',
    stage_id: 'surfing',
    status: 'completed',
    surf_result: { outcome: 'covered', coverage_met: true },
  });
  emit(run.run_id, 'EvidenceSnapshotFrozen', {
    evidence_snapshot_id: 'demo-snapshot',
    content_hash: '0'.repeat(64),
    evidence_ids: [buyer, sales, trigger, rights],
    absent_workers: [],
  });
  const host = roleSchemas.host.parse(research.find((a) => a.role === 'host')!.output);
  host.claims[0]!.support = [buyer];
  const motive = {
    category: 'convenience',
    status: 'source_statement_checked',
    evidence_id: buyer,
    quote,
    assumption: null,
  } as const;
  host.candidates = [
    {
      title,
      payer: '剧情爱好者',
      offering: '完整剧情录屏',
      claims: ['C1'],
      buyer_motives: [motive],
    },
  ];
  host.compliant_variants = [
    {
      status: 'unverified',
      payer: '剧情爱好者',
      offering: '原创支线路线攻略',
      avoids: ['ip'],
      rationale: '自行撰写路线说明并绘图，避开商业游戏录屏的复制和转售。',
    },
  ];
  const review = roleSchemas.reviewer.parse(research.find((a) => a.role === 'reviewer')!.output);
  review.buyer_motives = [
    {
      ...motive,
      category: 'curiosity',
      status: 'inferred',
      assumption: '假设想看剧情的留言来自对新章节好奇的玩家。',
    },
  ];
  review.evidence_level = { level: 'E2', basis: [sales], note: '平台展示、未独立核实' };
  review.veto.ip = {
    result: 'fail',
    basis: [rights],
    note: '权利人禁止转售完整录屏，候选做法依赖复制并出售该内容。',
  };
  review.verdict = 'against';
  review.verdict_reason = review.veto.ip.note!;
  const editor = roleSchemas.editor.parse(research.find((a) => a.role === 'editor')!.output);
  editor.summary = '平台显示有人购买剧情录屏，权利人禁止转售。';
  editor.trend = { evidence_id: trigger, window_status: 'possibly_over' };
  editor.evidence_level = { level: 'E2', basis: [sales] };
  editor.payer = { statement: '剧情爱好者', claims: [] };
  editor.offering = { statement: '完整剧情录屏', claims: [] };
  editor.raw_materials = [];
  editor.veto.ip = review.veto.ip;
  const live = getRun(run.run_id);
  const h = settle(emit, live, { role: 'host', output: host }, 1, currentPin.rules_version);
  const r = settle(emit, live, { role: 'reviewer', output: review }, 1, currentPin.rules_version);
  emit(run.run_id, 'ReviewRevealed', {
    evidence_snapshot_id: 'demo-snapshot',
    host_result: h.result_id,
    review_result: r.result_id,
  });
  settle(emit, live, { role: 'editor', output: editor }, 1, currentPin.rules_version);
  for (const stage of [
    'roundtable',
    'blind-review',
    'digesting',
    'launch-research',
    'awaiting-decision',
  ])
    emit(run.run_id, 'StageChanged', {
      stage_id: stage,
      status:
        stage === 'launch-research'
          ? 'skipped'
          : stage === 'awaiting-decision'
            ? 'running'
            : 'completed',
      state: stage === 'awaiting-decision' ? stage : 'digesting',
    });
}
