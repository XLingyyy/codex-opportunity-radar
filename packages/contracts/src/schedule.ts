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
  surfResult,
} from './domain.js';
import { runSchema } from './api.js';

const tick = count;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const artifactSchema = z.strictObject({ summary: note, evidence_refs: refs });
export const attemptPlan = z.strictObject({
  thread_id: id,
  turn_id: id,
  round: count.min(1),
  tick,
  evidence_snapshot_id: id.nullable(),
  input_artifacts: z.array(id),
  gaps: z.array(note),
  evidence_ids: z.array(id),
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
  RunScheduled: z.strictObject({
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
    tick,
    artifact: artifactSchema.nullable(),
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
  ReviewRevealed: z.strictObject({ evidence_snapshot_id: id, host_result: id, review_result: id }),
  RunSuspended: z.strictObject({ previous: runState, reason: label }),
  RunContinued: z.strictObject({ state: runState }),
  QueueResumed: z.strictObject({}),
};
export type AttemptPlan = z.infer<typeof attemptPlan>;
export type Artifact = z.infer<typeof artifactSchema>;
export type AttemptOutcome = z.infer<typeof attemptOutcome>;
