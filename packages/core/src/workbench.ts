import type { Decision, Opportunity, ManualTaskView } from '@radar/contracts';
import { type Projection } from './projection.js';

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
export function opportunityDetail(view: Projection, id: string) {
  const opportunity = view.opportunities.get(id);
  if (!opportunity) return null;
  return {
    opportunity,
    runs: [...view.runs.values()].filter((r) => r.config.opportunity_id === id).reverse(),
    decisions: view.decisions.get(id) ?? [],
  };
}
export function decisionError(
  view: Projection,
  opportunity: Opportunity,
  action: Decision['action'],
) {
  if (view.decisions.get(opportunity.opportunity_id)?.at(-1)?.action === action)
    return '已登记为' + { approve: '批准', pause: '暂停', abandon: '放弃' }[action];
  if (
    action === 'approve' &&
    !(opportunity.latest_run_id && view.reachedDecision.has(opportunity.latest_run_id))
  )
    return '最近一次运行尚未到达待决策阶段';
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
