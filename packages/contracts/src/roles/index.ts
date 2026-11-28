import { z } from 'zod';
import {
  channel,
  claimSchema,
  claimStatus,
  count,
  id,
  label,
  note,
  numberRecordSchema,
  refs,
  type Binding,
} from '../domain.js';

const object = z.strictObject;
const list = <T extends z.ZodType>(item: T, max = 32) => z.array(item).max(max);
export const queryRole = z.enum([
  'explicit_buyer',
  'pain',
  'supply_change',
  'free_alternative',
  'competition',
  'counterevidence',
  'calendar',
  'recent_trend',
]);
// Preserve NumberRecord's existing refine and historical event format. Bound the role wire format.
const roleNumber = numberRecordSchema.safeExtend({
  assumptions: numberRecordSchema.shape.assumptions.max(32),
  missing_inputs: numberRecordSchema.shape.missing_inputs.max(32),
  limitations: numberRecordSchema.shape.limitations.max(32),
  invalidation_conditions: numberRecordSchema.shape.invalidation_conditions.max(32),
});
function requiredFields<K extends string, T extends z.ZodType>(keys: readonly K[], value: T) {
  return object(Object.fromEntries(keys.map((k) => [k, value])) as Record<K, T>);
}
const risk = object({
  evidence_id: id.nullable(),
  kind: z.enum([
    'instruction_in_content',
    'credential_request',
    'payment_request',
    'identity_mismatch',
    'encoding_anomaly',
    'fake_tool_receipt',
    'other',
  ]),
  note,
});
export const evidenceLevel = z.enum(['E0', 'E1', 'E2', 'E3']);
const level = object({ level: evidenceLevel, basis: refs });
export const vetoKeys = z.enum(['legality', 'privacy', 'ip', 'platform', 'honesty']);
const veto = requiredFields(
  vetoKeys.options,
  object({ result: z.enum(['pass', 'fail', 'unknown']), basis: refs, note: note.nullable() }),
);
export const dimensions = z.enum([
  'demand',
  'timing',
  'competition',
  'acquisition',
  'delivery',
  'automation',
  'aftercare',
]);
export const reviewTopics = z.enum([
  'payer',
  'offering',
  'payment_evidence',
  'demand',
  'competition',
  'timing',
  'delivery',
  'compliance',
]);
const local = z.string().regex(/^C(?:[1-9]|[1-3][0-9]|40)$/);
export const surferReportSchema = object({
  queries: list(
    object({
      text: label,
      query_role: queryRole,
      channel,
      result: z.enum(['evidence_submitted', 'nothing_relevant', 'blocked', 'not_run']),
      evidence_ids: refs,
    }),
    60,
  ),
  blocked_sources: list(
    object({
      locator: label,
      reason: z.enum([
        'login_required',
        'captcha',
        'rate_limited',
        'unreachable',
        'region_restricted',
        'deleted',
      ]),
    }),
    30,
  ),
  risk_signals: list(risk, 30),
  open_gaps: list(note, 20),
  self_assessment: object({ done: z.boolean(), reason: note }),
});
export const buyerMotive = object({
  category: z.enum([
    'curiosity',
    'convenience',
    'urgency',
    'reassurance',
    'social',
    'nostalgia',
    'other',
  ]),
  status: z.enum(['source_statement_checked', 'inferred']),
  evidence_id: id,
  quote: label,
  assumption: label.nullable(),
});
const motives = list(buyerMotive, 8);
export const compliantVariant = object({
  status: z.literal('unverified'),
  payer: label.max(180),
  offering: label.max(240),
  avoids: list(vetoKeys, 5).min(1),
  rationale: label,
});
const variants = list(compliantVariant, 5);
export const deliveryAssessment = object({
  status: z.enum(['fully_online', 'requires_offline', 'unknown']),
  reason: label,
  evidence_refs: refs,
});
export type DeliveryAssessment = z.infer<typeof deliveryAssessment>;
export const hostOutputSchema = object({
  claims: list(
    claimSchema.shape.proposed.extend({
      local_id: local,
      topic: z.enum([
        'payer',
        'offering',
        'demand',
        'price',
        'competition',
        'timing',
        'acquisition',
        'delivery',
        'compliance',
        'other',
      ]),
      critical: z.boolean(),
      assumptions: list(note),
      gaps: list(note),
    }),
    40,
  ),
  conflicts: list(
    object({
      a: local,
      b: local,
      relation: z.enum([
        'contradiction',
        'different_time',
        'different_subject',
        'gross_vs_net',
        'different_unit',
        'insufficient_info',
      ]),
      resolution: z.enum(['resolved', 'kept_open']),
      note,
    }),
    40,
  ),
  follow_ups: list(object({ question: note, claim: local, channel, query_role: queryRole }), 3),
  buyer_motives: motives,
  candidates: list(
    object({
      title: label,
      payer: note,
      offering: note,
      claims: list(local),
      buyer_motives: motives,
      delivery_assessment: deliveryAssessment,
    }),
    5,
  ),
  compliant_variants: variants,
  risk_signals: list(risk),
});
export const reviewerOutputSchema = object({
  buyer_motives: motives,
  questions: list(
    object({
      topic: reviewTopics,
      judgment: note,
      status: claimStatus,
      support: refs,
      opposition: refs,
      assumptions: list(note),
      gaps: list(note),
    }),
    8,
  ).length(8),
  evidence_level: level.extend({ note }),
  veto,
  cost_assumption_checks: list(
    object({ assumption_id: label, holds: z.enum(['yes', 'no', 'unknown']), basis: refs }),
  ),
  verdict: z.enum(['supports_action', 'insufficient', 'against']),
  verdict_reason: note,
  risk_signals: list(risk),
});
const statement = object({ statement: note, claims: refs });
export const allowedEditorMetrics = [
  {
    metric: 'observed_price',
    meaning: '证据中直接出现的单价',
    unit_hint: '注明币种和计价单位，如分 / 次',
  },
  {
    metric: 'reachable_demand',
    meaning: '观察期内通过指定渠道可触达的订单需求量',
    unit_hint: '单 / 观察期',
  },
  {
    metric: 'delivery_capacity',
    meaning: '观察期内按可用工时能够交付的订单数量',
    unit_hint: '单 / 观察期',
  },
  {
    metric: 'reachable_orders',
    meaning: '同时受可触达需求和交付能力限制的订单数量',
    unit_hint: '单 / 观察期',
  },
  {
    metric: 'paid_conversion_rate',
    meaning: '符合条件的已完成试验中实际付费的比例；整理阶段只能标记为不可用',
    unit_hint: '百分比',
  },
  {
    metric: 'delivery_minutes_per_order',
    meaning: '交付一笔订单所需的时间',
    unit_hint: '分钟 / 单',
  },
];
export const editorMetrics = allowedEditorMetrics.map(({ metric }) => metric);
export const editorCardSchema = object({
  selected_candidate_index: count.max(4).nullable(),
  delivery_assessment: deliveryAssessment.nullable(),
  compliant_variants: variants,
  trend: object({
    evidence_id: id,
    window_status: z.enum(['possibly_over', 'possibly_open', 'unknown']),
  }).nullable(),
  summary: note,
  payer: statement,
  offering: statement,
  transaction_event: object({
    channel: label.nullable(),
    buyer_segment: label.nullable(),
    offer: note.nullable(),
    window_days: count.nullable(),
    success_definition: note.nullable(),
  }),
  numbers: list(roleNumber, 30),
  raw_materials: list(object({ item: label, claims: refs, evidence_refs: refs })),
  timing: object({
    signals: list(object({ signal: note, evidence_refs: refs })),
    remaining_heat: z.literal('unavailable'),
    next_review_condition: note,
  }),
  dimensions: requiredFields(
    dimensions.options,
    object({ tier: count.nullable(), basis: refs, reason: note }),
  ),
  evidence_level: level,
  veto,
  dissent: list(object({ topic: label, host: note, reviewer: note, claims: refs })),
  other_candidates: list(object({ title: label, claims: refs })),
  key_gap: note,
  cheapest_test: object({
    action: note,
    observe: note,
    falsified_if: note,
    approver: z.literal('user'),
  }),
});
export const launchResearchD1Schema = object({
  status: z.enum(['completed', 'not_run_insufficient_evidence']),
  answers: list(object({ question_id: label, finding: note, evidence_refs: refs })),
  sourcing: list(
    object({
      material: label,
      options: list(
        object({
          description: note,
          restrictions: note.nullable(),
          evidence_refs: refs,
          cost: roleNumber,
        }),
      ),
    }),
  ),
  acquisition_channels: list(
    object({
      rank: count.min(1),
      channel: label,
      rationale: note,
      evidence_refs: refs,
      rules_to_check: list(note),
    }),
  ),
  workflow: list(
    object({
      step: label,
      kind: z.enum([
        'prepare',
        'produce',
        'publish',
        'quote',
        'message',
        'deliver',
        'payment',
        'refund',
        'dispute',
        'other',
      ]),
      automation: z.enum(['auto', 'auto_with_confirm', 'manual']),
      reason: note,
    }),
  ),
  platform_rules: list(
    object({
      platform: label,
      rule: note,
      status: z.enum(['verified', 'unknown']),
      evidence_refs: refs,
    }),
  ),
  gaps: list(note),
  risk_signals: list(risk),
});
export const formulas = {
  net_contribution_v1: ['price_fen', 'refund_fen', 'platform_fee_fen', 'direct_cost_fen'],
  labor_minutes_v1: [
    'acquisition_min',
    'communication_min',
    'production_min',
    'rework_min',
    'aftercare_min',
  ],
  hourly_return_v1: ['net_contribution_v1', 'labor_minutes_v1'],
  prep_payback_v1: [
    'initial_prep_min',
    'reference_hourly_labor',
    'net_contribution_v1',
    'labor_minutes_v1',
  ],
  reachable_orders_v1: ['reachable_demand', 'available_minutes', 'labor_minutes_v1'],
} as const;
export type FormulaId = keyof typeof formulas;
export const launchEconomicsD2Schema = object({
  status: z.enum(['completed', 'insufficient_inputs']),
  inputs: list(
    object({
      formula_id: z.enum(Object.keys(formulas) as FormulaId[]),
      input: label,
      candidates: list(
        object({
          source: z.enum(['evidence', 'user_param', 'cost_assumption', 'missing']),
          ref: id.nullable(),
          value: z.number().finite().nullable(),
          unit: z.enum(['fen', 'minutes', 'orders', 'count']),
          conversion: note.nullable(),
        }),
      ).min(1),
    }),
  ),
  missing_user_inputs: list(label),
  notes: list(note),
});
export const roleSchemas = {
  surfer: surferReportSchema,
  host: hostOutputSchema,
  reviewer: reviewerOutputSchema,
  editor: editorCardSchema,
  'researcher-d1': launchResearchD1Schema,
  'researcher-d2': launchEconomicsD2Schema,
};
export function roleKey(b: Pick<Binding, 'role' | 'variant'>): keyof typeof roleSchemas {
  if (b.role === 'researcher' && b.variant) return `researcher-${b.variant}`;
  if (b.role !== 'researcher' && b.variant === undefined) return b.role;
  throw new Error('Invalid role variant');
}
export const roleArtifactSchema = z.union([
  object({ role: z.literal('surfer'), output: surferReportSchema }),
  object({ role: z.literal('host'), output: hostOutputSchema }),
  object({ role: z.literal('reviewer'), output: reviewerOutputSchema }),
  object({ role: z.literal('editor'), output: editorCardSchema }),
  object({
    role: z.literal('researcher'),
    variant: z.literal('d1'),
    output: launchResearchD1Schema,
  }),
  object({
    role: z.literal('researcher'),
    variant: z.literal('d2'),
    output: launchEconomicsD2Schema,
  }),
]);
export type SurferReport = z.infer<typeof surferReportSchema>;
export type HostOutput = z.infer<typeof hostOutputSchema>;
export type ReviewerOutput = z.infer<typeof reviewerOutputSchema>;
export type EditorCard = z.infer<typeof editorCardSchema>;
export type LaunchResearchD1 = z.infer<typeof launchResearchD1Schema>;
export type LaunchEconomicsD2 = z.infer<typeof launchEconomicsD2Schema>;
