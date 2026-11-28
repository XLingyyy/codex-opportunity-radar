import { parameterSetSchema } from './operating-parameters.js';
import { scheduleEvents } from './schedule.js';
import { relayRequestSchema } from './relay.js';
import { z } from 'zod';
import {
  bindingSchema,
  count,
  coverage,
  id,
  label,
  marketPreferenceSchema,
  note,
  proposalSchema,
  refs,
  runState,
  stage,
  stageState,
  surfResult,
  timestamp,
} from './domain.js';
import {
  decisionSchema,
  gapSchema,
  materialSchema,
  opportunitySchema,
  runSchema,
  taskSchema,
} from './api.js';

export const evidenceAckSchema = z.strictObject({
  submission_status: z.literal('committed'),
  evidence_id: z.uuid(),
  verification_status: z.literal('pending'),
  commit_seq: count.min(1),
});
export type EvidenceAck = z.infer<typeof evidenceAckSchema>;
export const addressedProposal = z.strictObject({
  binding: bindingSchema,
  model_proposal: proposalSchema,
  received_at: timestamp,
});
export const gapSubmission = z.strictObject({
  message: note,
  next_action: note,
  evidence_refs: refs,
});
export const finishSubmission = z.strictObject({ reason: note, evidence_refs: refs });
export const eventPayloads = {
  ...scheduleEvents,
  RelayRequested: relayRequestSchema,
  OperatingParametersSaved: parameterSetSchema,
  MarketPreferenceSet: z.strictObject({ preference: marketPreferenceSchema.nullable() }),
  OpportunityRegistered: opportunitySchema,
  RunCreated: runSchema,
  StageChanged: z.strictObject({
    state: runState,
    stage_id: stage,
    status: stageState,
    surf_result: surfResult.optional(),
  }),
  SurfProgress: z.strictObject({
    coverage,
    elapsed_seconds: count,
    worker_id: id,
    round: count,
    worker_coverage: coverage,
    new_qualified: count,
  }),
  LeaseGranted: bindingSchema,
  EvidenceSubmitted: addressedProposal,
  GapReported: z.strictObject({ binding: bindingSchema, submission: gapSubmission }),
  FinishRequested: z.strictObject({ binding: bindingSchema, submission: finishSubmission }),
  TaskOpened: taskSchema,
  MaterialSubmitted: materialSchema,
  DecisionRecorded: decisionSchema,
  RunCancelled: z.strictObject({
    reason: label,
    coverage: coverage.optional(),
    coverage_met: z.boolean().optional(),
  }),
};
export type EventName = keyof typeof eventPayloads;

export function currentEventVersion(name: string) {
  return name === 'AttemptSettled' ? 2 : 1;
}
export type Gap = z.infer<typeof gapSchema>;
