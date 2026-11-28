import { decisionLabels, newRun, runConfigSchema, type Run } from '@radar/contracts';
import type {
  RunConfig,
  Decision,
  Opportunity,
  ManualTaskView,
  ParameterSnapshot,
} from '@radar/contracts';
import type { Projection } from './projection.js';

export class EconomicsError extends Error {}

export function operatingParameters(
  view: Projection,
  id: string,
  version?: string | null,
): ParameterSnapshot {
  if (!view.opportunities.has(id)) throw new EconomicsError('找不到机会');
  const versions = view.parameters.get(id);
  const selected = version === undefined ? view.currentParameterVersion.get(id) : version;
  if (!selected) return { version: null, params: [], scope: null };
  const snapshot = versions?.get(selected);
  if (!snapshot) throw new EconomicsError('找不到该机会的参数版本');
  return snapshot;
}
export function checkParameterVersion(view: Projection, id: string, version: string | null) {
  if (operatingParameters(view, id).version !== version)
    throw new EconomicsError('经营参数已更新，请重新读取');
}
export function requireLegacyEconomics(view: Projection, runId: string) {
  const rules = view.results.get(runId)?.pin?.rules;
  if (
    !rules ||
    rules.hourly_return_scoring === 'deferred' ||
    !view.economicsAttempts.get(runId)?.size
  )
    throw new EconomicsError('仅支持重算已有单位经济历史的旧运行');
}
export function recalculationParameters(view: Projection, run: Run, version: string | null) {
  requireLegacyEconomics(view, run.run_id);
  const id = run.config.opportunity_id;
  if (
    !id ||
    !['awaiting-decision', 'completed'].includes(run.state) ||
    run.research?.card?.launch?.d1.status !== 'completed'
  )
    throw new EconomicsError('运行需已到达待决策阶段且已完成公开调研');
  checkParameterVersion(view, id, version);
  return operatingParameters(view, id, version);
}
export function economicsHistory(view: Projection, runId: string) {
  if (!view.runs.has(runId)) throw new EconomicsError('找不到运行');
  return [...(view.economicsAttempts.get(runId)?.values() ?? [])].reverse();
}
export function discoveryOpportunity(view: Projection, topic?: string): Opportunity {
  const used = new Set([...view.opportunities.values()].map((o) => o.short_code));
  const opportunity_id = crypto.randomUUID();
  const digits = opportunity_id.replaceAll('-', '').toUpperCase();
  let length = 4;
  while (used.has('OR-' + digits.slice(0, length))) {
    if (length === digits.length) throw new Error('Duplicate opportunity identity');
    length++;
  }
  const now = new Date();
  return {
    opportunity_id,
    short_code: 'OR-' + digits.slice(0, length),
    title: topic || '开放发现 · ' + now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }),
    status: '发现中',
    latest_run_id: null,
    updated_at: now.toISOString(),
  };
}
export function variantRun(view: Projection, runId: string, index: number) {
  const parent = view.runs.get(runId);
  const result = parent?.research?.card ?? parent?.research?.discovery_exclusion;
  const variant = result?.compliant_variants?.[index];
  if (!parent || !variant || !Number.isSafeInteger(index) || index < 0)
    throw new Error('找不到该运行的合规变体');
  const opportunity = {
    ...discoveryOpportunity(view, variant.payer + ' · ' + variant.offering),
    variant_hypothesis: variant,
  };
  const {
    profiles,
    surfers,
    targets,
    max_rounds,
    max_stagnant_rounds,
    max_minutes,
    concurrency,
    market,
  } = parent.config;
  const config: RunConfig = {
    mode: 'deep_dive',
    opportunity_id: opportunity.opportunity_id,
    profiles,
    surfers,
    targets,
    max_rounds,
    max_stagnant_rounds,
    max_minutes,
    concurrency,
    market: market ?? null,
  };
  return { opportunity, config };
}
export function prepareRun(view: Projection, input: RunConfig | { runId: string; index: number }) {
  if ('runId' in input) return variantRun(view, input.runId, input.index);
  const config = runConfigSchema.parse(input);
  if (config.mode === 'deep_dive') return { config, opportunity: undefined };
  const opportunity = discoveryOpportunity(view, config.topic);
  return { config: { ...config, opportunity_id: opportunity.opportunity_id }, opportunity };
}

export function scheduledRun(view: Projection, config: RunConfig, opportunity?: Opportunity) {
  if (
    opportunity &&
    (config.opportunity_id !== opportunity.opportunity_id ||
      view.opportunities.has(opportunity.opportunity_id) ||
      [...view.opportunities.values()].some((o) => o.short_code === opportunity.short_code))
  )
    throw new Error('Invalid new opportunity');
  if (config.mode === 'deep_dive' && !opportunity && !view.opportunities.has(config.opportunity_id))
    throw new Error('Missing reference: ' + config.opportunity_id);
  return newRun(
    crypto.randomUUID(),
    config.market === undefined ? { ...config, market: view.marketPreference } : config,
    new Date().toISOString(),
  );
}

export function opportunityDetail(view: Projection, id: string) {
  const opportunity = view.opportunities.get(id);
  if (!opportunity) return null;
  return {
    opportunity,
    runs: [...view.runs.values()].filter((r) => r.config.opportunity_id === id).reverse(),
    decisions: view.decisions.get(id) ?? [],
  };
}
export function launchBlockReason(research: Run['research']) {
  if (research?.discovery_exclusion) return research.discovery_exclusion.message;
  const card = research?.card;
  if (card?.compliance_veto) return '该做法已被合规审查否决';
  if (card?.delivery_boundary?.blocked) return card.delivery_boundary.message ?? '交付边界未通过';
  return null;
}
export function decisionError(
  view: Projection,
  opportunity: Opportunity,
  action: Decision['action'],
) {
  if (view.decisions.get(opportunity.opportunity_id)?.at(-1)?.action === action)
    return '已登记为' + decisionLabels[action].action;
  if (action !== 'approve') return null;
  const latest = opportunity.latest_run_id;
  const reason = latest && launchBlockReason(view.runs.get(latest)?.research ?? null);
  if (reason) return reason;
  if (!(latest && view.reachedDecision.has(latest))) return '最近一次运行尚未到达待决策阶段';
  return null;
}
export function manualTasks(view: Projection, runId?: string): ManualTaskView[] {
  const materials = new Map([...view.materials.values()].map((m) => [m.task_id, m]));
  return [...view.tasks.values()]
    .filter((t) => !runId || t.run_id === runId)
    .map((task) => ({
      ...task,
      material: materials.get(task.task_id) ?? null,
      confirmation: materials.has(task.task_id) ? 'human_confirmed' : null,
    }));
}
