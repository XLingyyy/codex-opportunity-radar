import type {
  EditorCard,
  NumberRecord,
  OpportunityCard,
  ReviewerOutput,
  Rules,
} from '@radar/contracts';

function hourlyReturnTier(lower: number | null | undefined, reference?: number) {
  if (lower === undefined || lower === null || reference === undefined || reference <= 0)
    return null;
  if (lower <= 0) return 0;
  if (lower < reference) return 1;
  return lower < 2 * reference ? 2 : 3;
}

// Use the rules pinned to this run, including the original hourly-return policy on replay.
export function scoreOpportunity(
  editor: Pick<EditorCard, 'dimensions' | 'evidence_level' | 'veto'>,
  rules: Rules,
  metrics: NumberRecord[],
  independentReview: ReviewerOutput | undefined,
) {
  const hourly = metrics.find((m) => m.metric === 'hourly_return_v1');
  const lower = hourly?.interval?.[0] ?? hourly?.estimate,
    reference = rules.cost_assumptions.find(
      (a) => a.assumption_id === 'reference_hourly_labor' && a.unit === 'fen_per_hour',
    )?.value;
  const hourlyTier = hourlyReturnTier(lower, reference);
  const scored: NonNullable<OpportunityCard['dimensions']> = {};
  let earned = 0;
  let possible = 0;
  const deferred: string[] = [];
  const unknown: string[] = [];
  for (const [name, dim] of Object.entries(rules.dimensions)) {
    if (name === 'hourly_return' && rules.hourly_return_scoring === 'deferred') {
      deferred.push(name);
      scored[name] = { tier: null, points: null, basis: [], reason: '未评，等待补证' };
      continue;
    }
    possible += dim.max;
    const judgment =
      name === 'hourly_return'
        ? {
            tier: hourlyTier,
            basis: hourly?.evidence_refs ?? [],
            reason: '按单位人工小时收益情景下界与参考时薪定档',
          }
        : editor.dimensions[name as keyof EditorCard['dimensions']];
    const tier = dim.tiers.find((t) => t.tier === judgment?.tier);
    if (!tier) unknown.push(name);
    earned += tier?.points ?? 0;
    scored[name] = {
      tier: tier?.tier ?? null,
      points: tier?.points ?? 0,
      basis: judgment?.basis ?? [],
      reason: judgment?.reason ?? '等待整理',
    };
  }
  const score = Math.round((earned * 100) / possible);
  const grade = rules.grades.find((g) => score >= g.min_score)!.grade;
  const recommendable =
    !!independentReview &&
    independentReview.verdict === 'supports_action' &&
    !Object.values(independentReview.veto).some((v) => v.result === 'fail') &&
    score >= rules.recommendation.min_score &&
    editor.evidence_level.level >= rules.recommendation.min_evidence_level &&
    Object.values(editor.veto).every((v) => v.result === 'pass');
  return {
    grade,
    score,
    score_band:
      grade.slice(0, 480) +
      ' 档 · ' +
      unknown.length +
      ' 项未知' +
      (deferred.length ? ' · ' + deferred.length + ' 项未评' : ''),
    score_basis: { earned, possible },
    deferred_dimensions: deferred,
    unknown_dimensions: unknown,
    recommendable,
    dimensions: scored,
    recommendation_threshold: rules.recommendation.min_score,
  };
}
