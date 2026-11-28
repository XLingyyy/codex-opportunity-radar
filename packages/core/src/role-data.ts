import {
  deliveryModeFor,
  type SettledArtifact,
  type StoredEditorCard,
  type StoredHostOutput,
  type ReviewerOutput,
  type LaunchResearchD1,
  type LaunchEconomicsD2,
  type Rules,
  type Run,
  type Binding,
} from '@radar/contracts';
import { scoreOpportunity } from './scoring.js';
import { computeMetrics } from './metrics.js';
import { deliveryCandidates, projectDeliveryBoundary } from './delivery.js';
export interface Results {
  blockedPages?: Map<string, string[]>;
  gapSources?: Map<number, { attempt_id: string; evidence_refs: string[] }>;
  pin?: { rules: Rules; rules_version: string };
  snapshot?: { id: string; at: string };
  host?: { output: StoredHostOutput; result: string };
  review?: { output: ReviewerOutput; at: string; mode: 'ordinary' | 'independent' };
  revealed?: boolean;
  card?: StoredEditorCard;
  d1?: LaunchResearchD1;
  d2?: LaunchEconomicsD2;
  chainEconomics?: boolean;
}
export function register(
  results: Results,
  artifact: SettledArtifact,
  result: string,
  at: string,
  mode: 'ordinary' | 'independent',
  attemptId: string,
) {
  switch (artifact.role) {
    case 'surfer':
      if (artifact.output.blocked_sources.length)
        (results.blockedPages ??= new Map()).set(
          attemptId,
          artifact.output.blocked_sources.map((p) => p.locator),
        );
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
export function questions(card?: StoredEditorCard) {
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
    const { trend, compliant_variants, delivery_assessment, ...launchInputs } = results.card;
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
    review = r.review;
  const metrics = r.d2 ? computeMetrics(r.d2, r.chainEconomics) : [];
  const mode = deliveryModeFor(run.config.market);
  const candidates = deliveryCandidates(mode, r.host?.output.candidates ?? []);
  const allExcluded = r.revealed && candidates.length > 0 && candidates.every((c) => c.excluded);
  const editor = allExcluded ? undefined : r.card;
  const boundary = editor && projectDeliveryBoundary(mode, candidates, editor);
  const vetoItems =
    review && r.revealed
      ? Object.entries(review.output.veto).flatMap(([k, v]) => {
          const key = k as keyof ReviewerOutput['veto'];
          return v.result === 'fail'
            ? [{ key, rule: rules.veto_checks[key], reason: v.note, basis: v.basis }]
            : [];
        })
      : [];
  const level = editor?.evidence_level ?? review?.output.evidence_level;
  const compliance = {
    compliance_veto: vetoItems.length
      ? {
          message:
            level && level.level >= 'E2'
              ? '需求存在，但这个做法被否决。'
              : '付费需求尚待核实，这个做法被否决。',
          items: vetoItems,
        }
      : null,
    compliant_variants: [
      ...(r.host?.output.compliant_variants ?? []),
      ...(editor?.compliant_variants ?? []),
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
  };
  const trigger =
    editor?.trend && run.evidence.find((e) => e.evidence_id === editor.trend!.evidence_id);
  const visible = trigger?.published_at_claimed ?? trigger?.received_at;
  const formal = (local: string) => r.host!.result + '-' + local;
  const relayIds = new Set(run.evidence.filter((e) => e.external_relay).map((e) => e.evidence_id));
  const research: Research = {
    snapshot_id: r.snapshot.id,
    frozen_at: r.snapshot.at,
    host_model: run.config.profiles.host.model,
    claims: claims.map(({ claim_id, local_id, ...proposed }) => ({
      program: { claim_id, snapshot_id: r.snapshot!.id, taxonomy_version: 'v1' },
      proposed,
      ...relayReferences([...proposed.support, ...proposed.opposition], relayIds),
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
    ...(allExcluded && {
      discovery_exclusion: {
        outcome: 'no_eligible_candidate' as const,
        blocked: true as const,
        kind: 'inferred' as const,
        message: '零推荐：所有候选均超出交付边界。',
        candidates,
        ...compliance,
      },
    }),
    card: editor
      ? {
          buyer_motives: [
            ...(r.host
              ? [
                  {
                    role: 'host' as const,
                    candidate: null,
                    motives: r.host.output.buyer_motives,
                  },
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
          ...compliance,
          summary: boundary?.blocked
            ? (boundary.message + '。' + boundary.assessment.reason + '\n' + editor.summary).slice(
                0,
                4096,
              )
            : editor.summary,
          ...(boundary && { delivery_boundary: boundary }),
          ...scoreOpportunity(
            editor,
            rules,
            metrics,
            r.revealed && review?.mode === 'independent' ? review.output : undefined,
          ),
          ...(boundary?.blocked && { recommendable: false }),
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
  if (research.card && relayIds.size) {
    const cited = new Set<string>();
    const claimRefs = new Map(
      research.claims.map((c) => [c.program.claim_id, c.relay_evidence_ids ?? []]),
    );
    walkObjects(research.card, (obj) => {
      for (const key of ['basis', 'claims', 'evidence_refs', 'evidence_id']) {
        for (const ref of [obj[key]].flat()) {
          if (typeof ref !== 'string') continue;
          if (relayIds.has(ref)) cited.add(ref);
          for (const id of claimRefs.get(ref) ?? []) cited.add(id);
        }
      }
    });
    if (cited.size) research.card.relay_evidence_ids = [...cited];
  }
  return research;
}

function relayReferences(refs: string[], relayIds: Set<string>) {
  const cited = [...new Set(refs.filter((id) => relayIds.has(id)))];
  return cited.length ? { relay_evidence_ids: cited } : {};
}
