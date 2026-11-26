import { z } from 'zod';
import { id, proposalSchema } from './domain.js';
import { finishSubmission, gapSubmission } from './events.js';
const key = { idempotency_key: id };
export const toolInputs = {
  submit_evidence: proposalSchema.extend(key),
  report_gap: gapSubmission.extend(key),
  request_finish: finishSubmission.extend(key),
  read_evidence: z.strictObject({ id }),
};
export type Tool = keyof typeof toolInputs;
