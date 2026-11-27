import { z } from 'zod';
import { count, id, label, note } from '../domain.js';
import { dimensions, vetoKeys, evidenceLevel } from './index.js';
export const dimensionKeys = z.enum([...dimensions.options, 'hourly_return']);
const dimension = z
  .strictObject({
    max: count,
    computed_by: z.literal('program').optional(),
    tiers: z
      .array(z.strictObject({ tier: count, points: count, anchor: note }))
      .min(1)
      .max(32),
  })
  .refine(
    (d) =>
      new Set(d.tiers.map((t) => t.tier)).size === d.tiers.length &&
      d.tiers.every((t, i) => t.points <= d.max && (!i || t.points > d.tiers[i - 1]!.points)),
  );
export const rulesSchema = z
  .strictObject({
    rules_version: id.max(100),
    hourly_return_scoring: z.literal('deferred').optional(),
    currency: z.literal('CNY'),
    money_unit: z.literal('fen'),
    timezone: label,
    dimensions: z.record(dimensionKeys, dimension),
    unknown_dimension_points: z.literal(0),
    grades: z
      .array(z.strictObject({ grade: label, min_score: count.max(100) }))
      .min(1)
      .max(32),
    recommendation: z.strictObject({
      min_score: count.max(100),
      min_evidence_level: z.enum(['E0', 'E1', 'E2', 'E3', 'E4', 'E5']),
      require_independent_review: z.literal(true),
      require_all_veto_pass: z.literal(true),
      reviewer_verdict: z.literal('supports_action'),
    }),
    veto_checks: z.record(vetoKeys, note),
    evidence_levels: z.record(z.enum(['E0', 'E1', 'E2', 'E3', 'E4', 'E5']), note),
    max_ai_evidence_level: evidenceLevel,
    cost_assumptions: z
      .array(
        z.strictObject({
          assumption_id: id,
          value: z.number().finite(),
          unit: label,
          source: note,
        }),
      )
      .max(32),
  })
  .refine(
    (r) =>
      Object.values(r.dimensions).reduce((sum, d) => sum + d.max, 0) === 100 &&
      (!r.hourly_return_scoring || r.dimensions.hourly_return.max === 15) &&
      r.grades.at(-1)?.min_score === 0 &&
      r.grades.every((g, i) => !i || g.min_score < r.grades[i - 1]!.min_score) &&
      new Set(r.cost_assumptions.map((c) => c.assumption_id)).size === r.cost_assumptions.length,
  );
export type Rules = z.infer<typeof rulesSchema>;
