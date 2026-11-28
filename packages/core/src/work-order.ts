import { randomUUID } from 'node:crypto';
import {
  allowedEditorMetrics,
  deliveryModeFor,
  formulas,
  roleForStage,
  surferSlice,
  type SettledArtifact,
  type AttemptPlan,
  type Binding,
  type DiscoveryLens,
  type DeliveryMode,
  type MarketPreference,
  type Opportunity,
  type ParameterSnapshot,
  type Rules,
  type RunConfig,
  type WorkStage,
} from '@radar/contracts';
import { budgetActiveTime, sameJob, type ScheduledRun } from './schedule-view.js';
import { mustGet, workerKey, type Projection } from './projection.js';
import { snapshotItem, snapshotMatches } from './research.js';
import { rolePrompt } from './prompts.js';
import { questions, registeredClaims, scopedLaunchIds, type Results } from './role-data.js';
import { economicsInputGuide } from './economics-inputs.js';
import { operatingParameters } from './workbench.js';
import { eligibleCandidateIndices } from './delivery.js';

export const workOrderUntrustedFields = Object.freeze([
  'subject',
  'subject.variant_hypothesis',
  'evidence[*].excerpt',
  'evidence[*].context',
  'evidence[*].locator',
  'evidence[*].source_url',
  'evidence[*].model_proposal',
  'evidence[*].model_proposal.proposed_claim',
  'evidence[*].model_proposal.buyer_voice',
  'evidence[*].model_proposal.transaction_fields',
  'evidence[*].model_proposal.platform_counter',
  'evidence[*].model_proposal.claimed_published_at',
  'artifacts',
  'previous_attempt',
  'claims',
  'conflicts',
  'review',
  'card',
  'd1',
  'questions[*].question',
  'gaps',
]);
export interface WorkOrder extends AttemptPlan {
  profile: RunConfig['profiles']['surfer'];
  trend_window?: ScheduledRun['run']['trend_window'];
  discovery_lens?: DiscoveryLens;
  market?: MarketPreference | null;
  delivery_mode?: DeliveryMode;
  eligible_candidate_indices?: number[];
  allowed_metrics?: typeof allowedEditorMetrics;
  previous_validation?: { attempt_id: string; failures: string[] };
  subject?:
    | { topic: string | null }
    | {
        opportunity_id: string;
        topic?: string;
        variant_hypothesis?: Opportunity['variant_hypothesis'];
      };
  untrusted_fields: string[];
  mode: 'deep_dive' | 'discovery';
  limits: { active_ms: number; run_ms: number; max_rounds: number };
  slice?: ReturnType<typeof surferSlice>;
  rules?: Rules;
  cost_assumptions?: Rules['cost_assumptions'];
  claims?: ReturnType<typeof registeredClaims>;
  conflicts?: NonNullable<Results['host']>['output']['conflicts'];
  analysis?: {
    coverage: ScheduledRun['run']['coverage'];
    assessments: ReturnType<typeof snapshotItem>['assessment'][];
  };
  review?: NonNullable<Results['review']>['output'];
  card?: Results['card'];
  questions?: ReturnType<typeof questions>;
  d1?: Results['d1'];
  formulas?: { formula_id: string; inputs: readonly string[] }[];
  economics_input_guide?: ReturnType<typeof economicsInputGuide>;
  user_params?: ParameterSnapshot['params'];
  operating_scope?: ParameterSnapshot['scope'];
  binding: Binding;
  token: string;
  evidence: ReturnType<typeof snapshotItem>[];
  artifacts: SettledArtifact[];
  absent_workers: string[];
  remaining_active_ms: number;
  remaining_run_ms: number;
}
interface OrderRequest {
  stage: WorkStage;
  worker: string;
  round: number;
  recalculate: boolean;
  now: () => number;
  independentReview: boolean;
}

// Construct and verify all role-visible inputs before the scheduler grants a live token.
export function prepareWorkOrder(
  current: ScheduledRun,
  view: Projection,
  { stage, worker, round, recalculate, now, independentReview }: OrderRequest,
) {
  const role = roleForStage(stage);
  const binding: Binding = {
    workspace_id: current.plan.workspace_id,
    run_id: current.run.run_id,
    stage_id: stage,
    role,
    ...(role === 'researcher' && {
      variant: worker === 'researcher-d2' ? ('d2' as const) : ('d1' as const),
    }),
    worker_id: worker,
    attempt_id: randomUUID(),
    lease_generation: 1,
  };
  binding.lease_generation = (view.leases.get(workerKey(binding))?.lease_generation ?? 0) + 1;
  const results = mustGet(view.results, current.run.run_id);
  const pin = results.pin!;
  const instructions = rolePrompt(binding, pin.rules_version);
  const inputs: Binding['stage_id'][] =
    stage === 'digesting'
      ? ['roundtable', 'blind-review']
      : stage === 'launch-research'
        ? binding.variant === 'd2'
          ? ['digesting', 'launch-research']
          : ['digesting']
        : [];
  const parameters =
    binding.variant === 'd2' && current.run.config.opportunity_id
      ? operatingParameters(view, current.run.config.opportunity_id)
      : undefined;
  const plan = {
    ...(binding.variant === 'd2' && { parameter_version: parameters?.version ?? null }),
    ...(recalculate && { economics_recalculation: true as const }),
    thread_id: randomUUID(),
    turn_id: randomUUID(),
    round,
    tick: now(),
    profile: current.run.config.profiles[role],
    prompt_version: instructions.prompt_version,
    schema_version: instructions.schema_version,
    rules_version: pin.rules_version,
    ...(role === 'reviewer' && {
      review_mode: independentReview ? 'independent' : 'ordinary',
    }),
    evidence_snapshot_id: current.snapshot?.evidence_snapshot_id ?? null,
    evidence_ids:
      role === 'researcher'
        ? scopedLaunchIds(
            results,
            binding.variant,
            current.run.evidence.map((e) => e.evidence_id),
          )
        : (current.snapshot?.evidence_ids ?? current.run.evidence.map((item) => item.evidence_id)),
    gaps: stage === 'surfing' ? (current.rounds.at(-1)?.gaps ?? []) : [],
    input_artifacts: current.attempts
      .filter(
        (attempt) =>
          inputs.includes(attempt.binding.stage_id) &&
          attempt.binding.variant !== 'd2' &&
          attempt.end?.outcome === 'completed',
      )
      .map((attempt) => attempt.end!.resultId),
  } satisfies AttemptPlan;
  const evidence = plan.evidence_ids.map((id) => snapshotItem(mustGet(view.evidence, id)));
  if (
    current.snapshot &&
    !snapshotMatches(
      current.snapshot.evidence_ids.map((id) => snapshotItem(mustGet(view.evidence, id))),
      current.snapshot.content_hash,
      !current.plan.initial_rules,
    )
  )
    throw new Error('Evidence snapshot hash mismatch');
  const artifacts = current.attempts.flatMap((attempt) =>
    attempt.end?.artifact && plan.input_artifacts.includes(attempt.end.resultId)
      ? [attempt.end.artifact]
      : [],
  );
  const limits = {
    active_ms: recalculate
      ? current.plan.active_ms
      : Math.max(0, current.activeBudget - budgetActiveTime(current, plan.tick)),
    run_ms: recalculate ? current.plan.deadline_ms : Math.max(0, current.deadline - plan.tick),
    max_rounds: current.run.config.max_rounds,
  };
  const previous = current.attempts
    .filter((a) => sameJob(a, binding, round) && a.failures?.length)
    .at(-1);
  const opportunity =
    current.run.config.mode === 'deep_dive'
      ? mustGet(view.opportunities, current.run.config.opportunity_id)
      : null;
  const delivery_mode = deliveryModeFor(current.run.config.market);
  const order: Omit<WorkOrder, 'token'> = {
    limits,
    ...(role !== 'researcher' && {
      trend_window: current.run.trend_window,
      ...(current.run.config.mode === 'discovery' && {
        discovery_lens: current.run.config.discovery_lens,
      }),
    }),
    ...(!recalculate &&
      previous && {
        previous_validation: {
          attempt_id: previous.binding.attempt_id,
          failures: previous.failures!,
        },
      }),
    mode: current.run.config.mode,
    untrusted_fields: [
      ...workOrderUntrustedFields,
      ...(evidence.some((e) => e.external_relay) ? ['evidence[*].external_relay'] : []),
      ...(binding.variant === 'd2' ? ['operating_scope'] : []),
    ],
    ...(binding.variant !== 'd2' && { market: current.run.config.market ?? null, delivery_mode }),
    ...(role === 'surfer' && {
      slice: surferSlice(
        current.run.workers.findIndex((w) => w.worker_id === worker),
        current.run.workers.length,
        current.run.config.mode === 'discovery' ? current.run.config.discovery_lens : undefined,
      ),
    }),
    ...((role === 'reviewer' || role === 'editor') && {
      rules: pin.rules,
      cost_assumptions: pin.rules.cost_assumptions,
    }),
    ...(role === 'editor' && {
      eligible_candidate_indices: eligibleCandidateIndices(
        delivery_mode,
        results.host?.output.candidates ?? [],
      ),
      allowed_metrics: allowedEditorMetrics,
      claims: registeredClaims(results.host),
      conflicts: results.host?.output.conflicts.map((x) => ({
        ...x,
        a: results.host!.result + '-' + x.a,
        b: results.host!.result + '-' + x.b,
      })),
      review: results.review?.output,
      analysis: {
        coverage: current.run.coverage,
        assessments: evidence.map((e) => e.assessment),
      },
    }),
    ...(role === 'researcher' && { card: results.card }),
    ...(binding.variant === 'd1' && { questions: questions(results.card) }),
    ...(binding.variant === 'd2' && {
      d1: results.d1,
      formulas: Object.entries(formulas).map(([formula_id, inputs]) => ({ formula_id, inputs })),
      economics_input_guide: economicsInputGuide(
        results.card,
        evidence,
        pin.rules,
        parameters?.params,
      ),
      user_params: parameters?.params ?? [],
      operating_scope: parameters?.scope ?? null,
      cost_assumptions: pin.rules.cost_assumptions,
    }),
    ...plan,
    subject:
      current.run.config.mode === 'discovery'
        ? { topic: current.run.config.topic || null }
        : {
            opportunity_id: current.run.config.opportunity_id,
            ...(opportunity?.variant_hypothesis && {
              topic: opportunity.title,
              variant_hypothesis: opportunity.variant_hypothesis,
            }),
          },
    binding,
    evidence,
    artifacts,
    absent_workers: stage === 'roundtable' ? current.snapshot!.absent_workers : [],
    remaining_active_ms: limits.active_ms,
    remaining_run_ms: limits.run_ms,
  };
  return { plan, order };
}
