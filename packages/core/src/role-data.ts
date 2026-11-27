import {
  type Artifact,
  type EditorCard,
  type HostOutput,
  type ReviewerOutput,
  type LaunchResearchD1,
  type LaunchEconomicsD2,
  type Rules,
  type Run,
  type Binding,
} from '@radar/contracts';
import { computeMetrics } from './metrics.js';
export interface Results {
  pin?: { rules: Rules; rules_version: string };
  snapshot?: { id: string; at: string };
  host?: { output: HostOutput; result: string };
  review?: { output: ReviewerOutput; at: string; mode: 'ordinary' | 'independent' };
  revealed?: boolean;
  card?: EditorCard;
  d1?: LaunchResearchD1;
  d2?: LaunchEconomicsD2;
  chainEconomics?: boolean;
}
export function register(
  results: Results,
  artifact: Artifact,
  result: string,
  at: string,
  mode: 'ordinary' | 'independent',
) {
  switch (artifact.role) {
    case 'surfer':
      break;
    case 'host':
      results.host = { output: artifact.output, result };
      break;
    case 'reviewer':
      results.review = { output: artifact.output, at, mode };
      break;
    case 'editor':
      results.card = artifact.output;
      break;
    case 'researcher':
      if (artifact.variant === 'd1') results.d1 = artifact.output;
      else results.d2 = artifact.output;
  }
}
export function registeredClaims(host?: Results['host']) {
  return (host?.output.claims ?? []).map((c) => ({
    ...c,
    claim_id: host!.result + '-' + c.local_id,
  }));
}
export function questions(card?: EditorCard) {
  return [
    ...(card?.raw_materials ?? []).map((m, i) => ({
      question_id: 'Q-M' + (i + 1),
      question: m.item + ' 从哪里获取，有什么使用限制',
    })),
    { question_id: 'Q-A1', question: '有哪些获客渠道？' },
    { question_id: 'Q-W1', question: '交付流程是什么？' },
    { question_id: 'Q-P1', question: '有哪些平台规则？' },
  ];
}
export function walkObjects(
  value: unknown,
  visit: (obj: Record<string, unknown>, path: string) => void,
  path = '',
) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((v, i) => walkObjects(v, visit, path + '[' + i + ']'));
  } else {
    visit(value as Record<string, unknown>, path);
    for (const [key, child] of Object.entries(value))
      walkObjects(child, visit, path ? path + '.' + key : key);
  }
}
export function scopedLaunchIds(
  results: Results,
  variant: Binding['variant'],
  available: string[],
) {
  const ids = new Set<string>(),
    claims = new Map(registeredClaims(results.host).map((c) => [c.claim_id, c]));
  function collect(obj: Record<string, unknown>) {
    for (const key of ['basis', 'evidence_refs', 'claims', 'evidence_id']) {
      const refs = obj[key];
      for (const id of Array.isArray(refs) ? refs : [refs]) {
        if (typeof id !== 'string') continue;
        if (available.includes(id)) ids.add(id);
        const claim = claims.get(id);
        if (claim)
          for (const ref of [...claim.support, ...claim.opposition])
            if (available.includes(ref)) ids.add(ref);
      }
    }
  }
  if (results.card) {
    const { trend, compliant_variants, ...launchInputs } = results.card;
    walkObjects(launchInputs, collect);
  }
  if (variant === 'd2') walkObjects(results.d1, collect);
  return [...ids];
}
function compareTopics(claims: ReturnType<typeof registeredClaims>, review: ReviewerOutput) {
  const aligned = new Set<string>();
  const comparison = review.questions.flatMap((q) => {
    const matched = claims.filter(
      (c) => c.topic === q.topic || (q.topic === 'payment_evidence' && c.topic === 'price'),
    );
    if (!matched.length)
      return [
        {
          topic: q.topic as string,
          host: '主持人未提出对应主张',
          reviewer: q.judgment,
          reviewer_assumptions: q.assumptions,
          differs: true,
        },
      ];
    return matched.map((c) => {
      aligned.add(c.claim_id);
      return {
        topic: q.topic,
        host: c.statement,
        reviewer: q.judgment,
        reviewer_assumptions: q.assumptions,
        differs: c.status !== q.status || c.statement !== q.judgment,
      };
    });
  });
  for (const c of claims)
    if (!aligned.has(c.claim_id))
      comparison.push({
        topic: c.topic,
        host: c.statement,
        reviewer: '审查员未提交对应话题',
        reviewer_assumptions: [],
        differs: true,
      });
  return comparison;
}
type Research = NonNullable<Run['research']>;
export function projectResearch(run: Run, r: Results): Research | null {
  if (!r.snapshot || !r.pin || (!r.review && !r.host)) return null;
  const { rules } = r.pin,
    claims = registeredClaims(r.host),
    editor = r.card,
    review = r.review;
  const metrics = r.d2 ? computeMetrics(r.d2, r.chainEconomics) : [],
    hourly = metrics.find((m) => m.metric === 'hourly_return_v1');
  const lower = hourly?.interval?.[0] ?? hourly?.estimate,
    reference = rules.cost_assumptions.find(
      (a) => a.assumption_id === 'reference_hourly_labor' && a.unit === 'fen_per_hour',
    )?.value;
  const hourlyTier =
    lower === undefined || lower === null || !reference || reference <= 0
      ? null
      : lower <= 0
        ? 0
        : lower < reference
          ? 1
          : lower < 2 * reference
            ? 2
            : 3;
  const scored: NonNullable<NonNullable<Research['card']>['dimensions']> = {};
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
        : editor?.dimensions[name as keyof EditorCard['dimensions']];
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
    !!editor &&
    !Object.values(review?.output.veto ?? {}).some((v) => v.result === 'fail') &&
    r.revealed === true &&
    review?.mode === 'independent' &&
    review.output.verdict === 'supports_action' &&
    score >= rules.recommendation.min_score &&
    editor.evidence_level.level >= rules.recommendation.min_evidence_level &&
    Object.values(editor.veto).every((v) => v.result === 'pass');
  const vetoItems =
    review && r.revealed
      ? Object.entries(review.output.veto).flatMap(([k, v]) => {
          const key = k as keyof ReviewerOutput['veto'];
          return v.result === 'fail'
            ? [{ key, rule: rules.veto_checks[key], reason: v.note, basis: v.basis }]
            : [];
        })
      : [];
  const trigger =
    editor?.trend && run.evidence.find((e) => e.evidence_id === editor.trend!.evidence_id);
  const visible = trigger?.published_at_claimed ?? trigger?.received_at;
  const formal = (local: string) => r.host!.result + '-' + local;
  return {
    snapshot_id: r.snapshot.id,
    frozen_at: r.snapshot.at,
    host_model: run.config.profiles.host.model,
    claims: claims.map(({ claim_id, local_id, ...proposed }) => ({
      program: { claim_id, snapshot_id: r.snapshot!.id, taxonomy_version: 'v1' },
      proposed,
    })),
    claim_totals: {
      corroborated: claims.filter((c) => c.status === 'corroborated').length,
      inferred: claims.filter((c) => c.status === 'inferred').length,
      disputed: claims.filter((c) => c.status === 'disputed').length,
    },
    conflicts: (r.host?.output.conflicts ?? []).map((c) => ({
      claim_id: formal(c.a),
      other_id: formal(c.b),
      relation: c.relation,
      resolution: (c.resolution + ' · ' + c.note).slice(0, 4096),
    })),
    follow_ups: r.host?.output.follow_ups.map((f) => ({ ...f, claim: formal(f.claim) })),
    review_status: review
      ? 'submitted'
      : run.stages['blind-review'] === 'failed'
        ? 'failed'
        : 'pending',
    review: review
      ? {
          mode: review.mode,
          submitted_at: review.at,
          revealed: !!r.revealed,
          comparison: r.revealed ? compareTopics(claims, review.output) : [],
        }
      : null,
    card: editor
      ? {
          buyer_motives: [
            ...(r.host
              ? [
                  { role: 'host' as const, candidate: null, motives: r.host.output.buyer_motives },
                  ...r.host.output.candidates.map((c) => ({
                    role: 'host' as const,
                    candidate: c.title,
                    motives: c.buyer_motives,
                  })),
                ]
              : []),
            ...(r.revealed && review
              ? [
                  {
                    role: 'reviewer' as const,
                    candidate: null,
                    motives: review.output.buyer_motives,
                  },
                ]
              : []),
          ],
          trend:
            trigger && visible && editor.trend
              ? {
                  ...editor.trend,
                  trigger: trigger.title,
                  visible_at: visible,
                  time_source: trigger.published_at_claimed ? 'page_claimed' : 'program_receipt',
                  status: 'inferred',
                }
              : null,
          compliance_veto: vetoItems.length
            ? {
                message:
                  editor.evidence_level.level >= 'E2'
                    ? '需求存在，但这个做法被否决。'
                    : '付费需求尚待核实，这个做法被否决。',
                items: vetoItems,
              }
            : null,
          compliant_variants: [
            ...(r.host?.output.compliant_variants ?? []),
            ...editor.compliant_variants,
          ]
            .filter((v) => vetoItems.every(({ key }) => v.avoids.includes(key)))
            .filter(
              (v, i, all) =>
                all.findIndex(
                  (other) =>
                    other.offering === v.offering &&
                    other.payer === v.payer &&
                    other.rationale === v.rationale,
                ) === i,
            ),
          summary: editor.summary,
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
          numbers: editor.numbers,
          signals: editor.timing.signals.map((s) => s.signal),
          next_review: (editor.timing.next_review_condition.trim() || '等待整理').slice(0, 512),
          gap: editor.key_gap,
          cheapest_test: editor.cheapest_test.action,
          payer: editor.payer,
          offering: editor.offering,
          transaction_event: editor.transaction_event,
          dissent: editor.dissent,
          veto: editor.veto,
          evidence_level: editor.evidence_level,
          raw_materials: editor.raw_materials,
          timing: editor.timing,
          cheapest_test_details: editor.cheapest_test,
          other_candidates: editor.other_candidates,
          launch_plan: r.d1
            ? r.d1.status === 'not_run_insufficient_evidence'
              ? '因证据不足未运行'
              : '公开调研已完成，记录了' +
                r.d1.acquisition_channels.length +
                '个获客渠道和' +
                r.d1.workflow.length +
                '个交付步骤。' +
                (r.d2
                  ? r.d2.status === 'completed'
                    ? '单位经济已整理。'
                    : '单位经济缺少输入。'
                  : run.stages['launch-research'] === 'blocked'
                    ? '单位经济交卷未通过校验，无可用计算结果。'
                    : '')
            : null,
          ...(r.d1 && { launch: { d1: r.d1, d2: r.d2 ?? null, metrics } }),
        }
      : null,
  };
}
