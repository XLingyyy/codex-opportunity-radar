import { z } from 'zod';
import {
  bindingSchema,
  count,
  coverage,
  id,
  label,
  note,
  refs,
  runState,
  role,
  variant,
  surfResult,
} from './domain.js';
import { opportunitySchema, runSchema } from './api.js';
import { attemptFailureSchema } from './failure.js';

import {
  editorCardSchema,
  hostOutputSchema,
  reviewerOutputSchema,
  roleArtifactSchema,
} from './roles/index.js';
import { rulesSchema } from './roles/rules.js';
import { relayImportSchema } from './relay.js';
const pinned = z.strictObject({ rules_version: id, rules: rulesSchema });
const tick = count;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const legacyArtifactSchema = z.strictObject({ summary: note, evidence_refs: refs });
export const attemptPlan = z.strictObject({
  parameter_version: z.uuid().nullable().optional(),
  economics_recalculation: z.literal(true).optional(),
  thread_id: id,
  turn_id: id,
  round: count.min(1),
  tick,
  evidence_snapshot_id: id.nullable(),
  input_artifacts: z.array(id),
  gaps: z.array(note),
  evidence_ids: z.array(id),
  review_mode: z.enum(['ordinary', 'independent']).optional(),
  profile: z.strictObject({ model: label, reasoning: label }),
  prompt_version: id,
  schema_version: id,
  rules_version: id,
});
export const attemptOutcome = z.enum([
  'completed',
  'blocked',
  'failed',
  'policy_violation',
  'limited',
  'interrupted',
  'aborted',
  'stopped',
  'invalid',
]);
export const scheduleEvents = {
  WriterLockRecovered: z.strictObject({
    host: label,
    pid: count.min(1),
    nonce: z.uuid().optional(),
  }),
  RulesPinned: pinned,
  OutputValidated: z.strictObject({
    attempt_id: id,
    role,
    variant: variant.optional(),
    schema_version: id,
    output_hash: digest,
    checks: z
      .array(z.strictObject({ name: label, passed: z.boolean(), detail: note }))
      .min(1)
      .max(5),
  }),
  RunScheduled: z.strictObject({
    relay_import: relayImportSchema.optional(),
    initial_rules: pinned.optional(),
    new_opportunity: opportunitySchema.optional(),
    workspace_id: id,
    run: runSchema,
    tick,
    active_ms: count.min(1),
    deadline_ms: count.min(1),
    grace_ms: count,
  }),
  AttemptStarted: attemptPlan.extend({ binding: bindingSchema }),
  AttemptUnknown: z.strictObject({ attempt_id: id }),
  AttemptForceRequested: z.strictObject({ attempt_id: id }),
  AttemptCancelRequested: z.strictObject({ attempt_id: id, tick }),
  AttemptSettled: z.strictObject({
    attempt_id: id,
    outcome: attemptOutcome,
    failure: attemptFailureSchema.optional(),
    tick,
    artifact: roleArtifactSchema.nullable(),
    content_hash: digest.nullable(),
  }),
  RoundEvaluated: z.strictObject({
    round: count,
    coverage,
    new_qualified: count,
    stagnant: count,
    gaps: z.array(note),
    result: surfResult.nullable(),
  }),
  EvidenceSnapshotFrozen: z.strictObject({
    evidence_snapshot_id: id,
    content_hash: digest,
    evidence_ids: z.array(id),
    absent_workers: z.array(id),
  }),
  StageRetryRequested: z.strictObject({
    stage_id: z.enum(['surfing', 'roundtable', 'blind-review', 'digesting', 'launch-research']),
    reason: z.literal('user'),
    tick,
  }),
  ReviewRevealed: z.strictObject({ evidence_snapshot_id: id, host_result: id, review_result: id }),
  RunSuspended: z.strictObject({ previous: runState, reason: label }),
  RunContinued: z.strictObject({ state: runState }),
  QueueResumed: z.strictObject({}),
};
export type AttemptPlan = z.infer<typeof attemptPlan>;
export type Artifact = z.infer<typeof roleArtifactSchema>;
const legacySettled = scheduleEvents.AttemptSettled.extend({
  artifact: legacyArtifactSchema.nullable(),
});
const historicalQuestion = reviewerOutputSchema.shape.questions.element;
const migratedMotives = reviewerOutputSchema.shape.buyer_motives.default([]);
const historicalHost = hostOutputSchema.extend({
  buyer_motives: migratedMotives,
  compliant_variants: hostOutputSchema.shape.compliant_variants.default([]),
  candidates: z
    .array(
      hostOutputSchema.shape.candidates.element.extend({
        buyer_motives: migratedMotives,
        delivery_assessment:
          hostOutputSchema.shape.candidates.element.shape.delivery_assessment.optional(),
      }),
    )
    .max(5),
});
const historicalEditor = editorCardSchema.extend({
  selected_candidate_index: editorCardSchema.shape.selected_candidate_index.optional(),
  delivery_assessment: editorCardSchema.shape.delivery_assessment.optional(),
  trend: editorCardSchema.shape.trend.default(null),
  compliant_variants: editorCardSchema.shape.compliant_variants.default([]),
});
const historicalReviewSettlement = scheduleEvents.AttemptSettled.extend({
  artifact: z.union([
    z.strictObject({ role: z.literal('host'), output: historicalHost }),
    z.strictObject({ role: z.literal('editor'), output: historicalEditor }),
    z.strictObject({
      role: z.literal('reviewer'),
      output: reviewerOutputSchema.extend({
        buyer_motives: migratedMotives,
        questions: z
          .array(
            historicalQuestion.extend({
              assumptions: historicalQuestion.shape.assumptions.default([]),
            }),
          )
          .length(8),
      }),
    }),
  ]),
});
export function readSettlement(version: number, body: unknown) {
  if (version === 1) return { ...legacySettled.parse(body), artifact: null };
  if (version === 2) {
    const result = scheduleEvents.AttemptSettled.safeParse(body);
    if (result.success) return result.data;
    // Earlier settlements predate required fields on host, reviewer and editor output.
    return historicalReviewSettlement.parse(body);
  }
  throw new Error('Unsupported settlement version');
}
export type AttemptOutcome = z.infer<typeof attemptOutcome>;
export type StoredHostOutput = z.infer<typeof historicalHost>;
export type StoredEditorCard = z.infer<typeof historicalEditor>;
export type SettledArtifact = NonNullable<ReturnType<typeof readSettlement>['artifact']>;
