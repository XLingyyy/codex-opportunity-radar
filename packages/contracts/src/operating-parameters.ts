import { z } from 'zod';
import { count, id, label, numberRecordSchema, timestamp, uuid } from './domain.js';
import { backendFailureKind } from './failure.js';
import { launchEconomicsD2Schema } from './roles/index.js';

export const operatingUnits = {
  price_fen: 'fen',
  refund_fen: 'fen',
  platform_fee_fen: 'fen',
  direct_cost_fen: 'fen',
  acquisition_min: 'minutes',
  communication_min: 'minutes',
  production_min: 'minutes',
  rework_min: 'minutes',
  aftercare_min: 'minutes',
  reachable_demand: 'orders',
  available_minutes: 'minutes',
} as const;
export const operatingKey = z.enum(Object.keys(operatingUnits) as (keyof typeof operatingUnits)[]);
const parameter = z
  .strictObject({
    param_id: operatingKey,
    unit: z.enum(['fen', 'minutes', 'orders']),
    value: count,
    basis: z.enum(['estimate', 'measured']),
  })
  .refine((p) => p.unit === operatingUnits[p.param_id]);
export const parameterSetSchema = z.strictObject({
  params: z
    .array(parameter)
    .max(operatingKey.options.length)
    .refine((ps) => new Set(ps.map((p) => p.param_id)).size === ps.length),
  scope: z
    .strictObject({
      pricing_unit: label.nullable(),
      deliverable: label.nullable(),
      observation_days: count.min(1).nullable(),
    })
    .nullable(),
});
export const parameterSnapshotSchema = parameterSetSchema.extend({ version: uuid.nullable() });
export const economicsHistoryEntrySchema = z.strictObject({
  attempt_id: id,
  version: uuid.nullable(),
  started_at: timestamp,
  finished_at: timestamp.nullable(),
  failure_kind: z.union([backendFailureKind, z.literal('invalid_output')]).nullable(),
  outcome: z.enum([
    'running',
    'unknown',
    'completed',
    'failed',
    'policy_violation',
    'limited',
    'interrupted',
    'aborted',
    'stopped',
    'invalid',
    'blocked',
  ]),
  output: launchEconomicsD2Schema.nullable(),
  metrics: z.array(numberRecordSchema),
});
export type EconomicsHistoryEntry = z.infer<typeof economicsHistoryEntrySchema>;
export type ParameterSnapshot = z.infer<typeof parameterSnapshotSchema>;
export type OperatingParameter = z.infer<typeof parameter>;
