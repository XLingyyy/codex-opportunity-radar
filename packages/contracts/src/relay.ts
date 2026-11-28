import { z } from 'zod';
import {
  evidenceType,
  id,
  label,
  note,
  proposalSchema,
  relayPriceSchema,
  timestamp,
  uuid,
} from './domain.js';

export const relayLimits = { questions: 6, observations: 4, json: 131072 } as const;
const version = z.literal(1);
const questionId = z.string().regex(/^Q[1-6]$/);
const rowId = z.string().regex(/^Q[1-6]\.[1-4]$/);
const page = z.url({ protocol: /^https?$/ }).max(2048);
const literalText = (max: number) => z.string().min(1).max(max).regex(/\S/u);
export const relayObservationSchema = z.strictObject({
  source_url: page,
  excerpt: literalText(1024),
  locator: literalText(256),
  published_at: literalText(80).nullable(),
  observed_at: timestamp.max(64),
  proposed_type: evidenceType,
  source_channel: proposalSchema.shape.source_channel,
  platform_counter: proposalSchema.shape.platform_counter
    .unwrap()
    .extend({ display: literalText(128) })
    .optional(),
  buyer_voice: proposalSchema.shape.buyer_voice
    .unwrap()
    .extend({ quote: literalText(512) })
    .optional(),
  transaction_fields: z
    .strictObject({ offering: literalText(512), payment: literalText(512) })
    .optional(),
  price: relayPriceSchema.optional(),
});
const noFinding = z.strictObject({
  question_id: questionId,
  status: z.enum(['not_found', 'blocked']),
  reason: literalText(512),
});
export const relayResponseSchema = z.strictObject({
  format_version: version,
  request_id: uuid,
  answers: z
    .array(
      z.discriminatedUnion('status', [
        noFinding,
        z.strictObject({
          question_id: questionId,
          status: z.literal('found'),
          observations: z.array(relayObservationSchema).min(1).max(relayLimits.observations),
        }),
      ]),
    )
    .min(1)
    .max(relayLimits.questions),
});
const question = z.strictObject({
  question_id: questionId,
  find: label,
  why: note,
  origin: z.enum([
    'reported_gap',
    'card_gap',
    'cheapest_test',
    'claim_gap',
    'review_gap',
    'blocked_page',
  ]),
  origin_ref: id,
  suggested_urls: z.array(page).max(3),
  return_fields: z.array(label).max(16),
});
export const relayRequestSchema = z.strictObject({
  format_version: version,
  request_id: uuid,
  run_id: id,
  opportunity_id: uuid,
  source_snapshot_id: id,
  source_content_hash: z.string().regex(/^[0-9a-f]{64}$/),
  subject: label,
  questions: z.array(question).min(1).max(relayLimits.questions),
  prompt: z.string().min(1).max(131072),
});
export const relayRequestViewSchema = relayRequestSchema.extend({
  created_at: timestamp,
  status: z.enum(['pending', 'completed']),
  new_run_id: id.nullable(),
});
export const relayScopeSchema = z.union([
  z.strictObject({ run_id: id }),
  z.strictObject({ opportunity_id: uuid }),
]);
export const relaySelectionSchema = z
  .array(rowId)
  .min(1)
  .max(relayLimits.questions * relayLimits.observations);
export const relayPreviewSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(false),
    errors: z.array(z.strictObject({ path: label, message: note })).min(1),
  }),
  z.strictObject({
    ok: z.literal(true),
    preview_id: uuid,
    request_id: uuid,
    observations: z.array(
      z.strictObject({
        row_id: rowId,
        question_id: questionId,
        already_frozen: z.boolean(),
        observation: relayObservationSchema,
      }),
    ),
    unanswered: z.array(noFinding),
  }),
]);
export const relayImportSchema = z.strictObject({
  request_id: uuid,
  observations: z
    .array(
      z.strictObject({
        evidence_id: uuid,
        question_id: questionId,
        observation: relayObservationSchema,
      }),
    )
    .min(1)
    .max(relayLimits.questions * relayLimits.observations),
});
export type RelayRequest = z.infer<typeof relayRequestSchema>;
export type RelayRequestView = z.infer<typeof relayRequestViewSchema>;
export type RelayScope = z.infer<typeof relayScopeSchema>;
export type RelayPreview = z.infer<typeof relayPreviewSchema>;
export type RelayObservation = z.infer<typeof relayObservationSchema>;
export type RelayImport = z.infer<typeof relayImportSchema>;
