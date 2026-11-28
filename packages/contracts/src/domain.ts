import { z } from 'zod';

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const uuid = z.uuid();
export const timestamp = z.iso.datetime({ offset: true });
export const label = z.string().trim().min(1).max(512);
export const note = z.string().min(1).max(4096);
export const count = z.number().int().nonnegative().safe();
const positive = count.min(1);
export const role = z.enum(['surfer', 'host', 'reviewer', 'editor', 'researcher']);
export const stage = z.enum([
  'surfing',
  'roundtable',
  'blind-review',
  'digesting',
  'launch-research',
  'awaiting-decision',
]);
export type WorkStage = Exclude<z.infer<typeof stage>, 'awaiting-decision'>;
export const stageForRole = {
  surfer: 'surfing',
  host: 'roundtable',
  reviewer: 'blind-review',
  editor: 'digesting',
  researcher: 'launch-research',
} as const satisfies Record<z.infer<typeof role>, WorkStage>;
export function roleForStage(stageId: WorkStage) {
  const owner = role.options.find((name) => stageForRole[name] === stageId);
  if (!owner) throw new Error('No role assigned to stage ' + stageId);
  return owner;
}

export const runState = z.enum([
  'planned',
  ...stage.options,
  'paused',
  'failed',
  'unknown',
  'cancelled',
  'completed',
]);
export const stageState = z.enum([
  'pending',
  'running',
  'completed',
  'blocked',
  'failed',
  'paused',
  'unknown',
  'cancelled',
  'skipped',
]);
export const surfResult = z.strictObject({
  outcome: z.enum(['covered', 'exhausted', 'blocked', 'cancelled', 'failed']),
  coverage_met: z.boolean(),
});
export const variant = z.enum(['d1', 'd2']);
export const bindingSchema = z
  .strictObject({
    workspace_id: id,
    run_id: id,
    stage_id: stage,
    role,
    variant: variant.optional(),
    worker_id: id,
    attempt_id: id,
    lease_generation: positive,
  })
  .refine(
    (b) => (b.role === 'researcher') === (b.variant !== undefined),
    'Only researcher requires a variant',
  );
export type StageState = z.infer<typeof stageState>;
export type SurfResult = z.infer<typeof surfResult>;
export type RunState = z.infer<typeof runState>;
export type Binding = z.infer<typeof bindingSchema>;
export const opportunityIdentity = z.strictObject({
  opportunity_id: uuid,
  short_code: z.string().regex(/^OR-[0-9A-F]{4,}$/),
});
export type OpportunityIdentity = Readonly<z.infer<typeof opportunityIdentity>>;
export const manifestSchema = z.strictObject({
  format_version: positive,
  min_reader_version: positive,
  min_writer_version: positive,
  last_committed_seq: count,
  projection_version: positive,
});
export type WorkspaceManifest = z.infer<typeof manifestSchema>;
export const eventSchema = z.strictObject({
  event_id: uuid,
  stream_id: id,
  seq: positive,
  event_type: id,
  event_version: positive,
  recorded_at: timestamp,
  causation_id: uuid.nullable(),
  idempotency_key: z.string().min(1).max(2048),
  payload: z.json(),
});
export type Envelope = z.infer<typeof eventSchema>;
export type Json = z.infer<ReturnType<typeof z.json>>;
export const refs = z.array(id).max(32);
export const evidenceType = z.enum([
  'explicit_paid_request',
  'seller_offer',
  'free_help_request',
  'pain_signal',
  'reported_transaction',
  'buyer_budget',
  'seller_claim',
  'platform_sales',
  'trend_trigger',
  'counterevidence',
  'unknown',
]);
export const channel = z.enum(['forum', 'marketplace', 'official', 'community', 'publication']);
export const proposalSchema = z.strictObject({
  source_url: z.string().max(2048),
  source_channel: channel.optional(),
  source_record_id: id.optional(),
  excerpt: note,
  locator: label,
  context: note.optional(),
  language: z.string().min(1).max(32),
  claimed_observed_at: timestamp.optional(),
  claimed_published_at: timestamp.optional(),
  proposed_type: evidenceType,
  platform_counter: z
    .strictObject({ kind: z.enum(['payers', 'units_sold']), display: label })
    .optional(),
  buyer_voice: z.strictObject({ kind: z.enum(['reason', 'other']), quote: label }).optional(),
  transaction_fields: z.strictObject({ offering: label, payment: label }).optional(),
  proposed_claim: note.optional(),
  reason_refs: refs,
});
export const relayPriceSchema = z.strictObject({
  kind: z.enum(['offer', 'budget', 'transaction']),
  display: z.string().min(1).max(128).regex(/\S/u),
});
export const relayProvenanceSchema = z.strictObject({
  max_evidence_level: z.literal('E2'),
  request_id: uuid,
  question_id: id,
  observed_at: timestamp,
  published_at: z.string().min(1).max(80).nullable(),
  price: relayPriceSchema.optional(),
});
const observationReceipt = {
  evidence_id: id,
  submission_id: uuid,
  received_at: timestamp,
  committed_at: timestamp,
  commit_seq: positive,
  observed_at: timestamp.nullable(),
  published_at: timestamp.nullable(),
  capture_id: id.nullable(),
  confirmed_source_url: z.string().nullable(),
  captured_content: z
    .strictObject({
      source_record_id: id.nullable(),
      excerpt: note,
      locator: label,
      context: note.nullable(),
      language: label,
    })
    .nullable(),
  content_hash: id.nullable(),
  redaction_status: z.enum(['unknown', 'redacted']),
};
export const sourceObservationSchema = z.strictObject({
  model_proposal: proposalSchema,
  program: z.union([
    bindingSchema.safeExtend(observationReceipt),
    z.strictObject({
      workspace_id: id,
      run_id: id,
      external_relay: relayProvenanceSchema,
      ...observationReceipt,
    }),
  ]),
});
export type SourceObservation = z.infer<typeof sourceObservationSchema>;
export const assessmentSchema = z.strictObject({
  evidence_id: id,
  verifier_version: id,
  taxonomy_version: id,
  snapshot_id: id.nullable(),
  basis_refs: refs,
  schema_status: z.enum(['pending', 'passed', 'invalid']),
  capture_status: z.enum([
    'pending',
    'captured',
    'human_confirmed',
    'unreachable',
    'login_required',
    'search_snippet_only',
  ]),
  quote_match_status: z.enum(['pending', 'matched', 'quote_mismatch']),
  assessed_type: evidenceType.nullable().optional(),
  source_relations: z
    .array(
      z.strictObject({
        other_evidence_id: id,
        relation: z.enum(['derived_from', 'quotes', 'same_observation', 'independence_unknown']),
      }),
    )
    .optional(),
  semantic_status: z.enum(['pending', 'assessed', 'semantic_disputed']),
  provenance_status: z.enum(['pending', 'independent', 'derived', 'provenance_unknown']),
});
export type EvidenceAssessment = z.infer<typeof assessmentSchema>;
export const claimStatus = z.enum([
  'source_statement_checked',
  'corroborated',
  'inferred',
  'disputed',
  'unknown',
]);
export const claimSchema = z.strictObject({
  program: z.strictObject({ claim_id: id, snapshot_id: id, taxonomy_version: id }),
  proposed: z.strictObject({
    statement: note,
    status: claimStatus,
    support: refs,
    opposition: refs,
    scope: z.strictObject({
      buyer_segment: label.nullable(),
      region: label.nullable(),
      channel: label.nullable(),
      time_window: label.nullable(),
      currency: label.nullable(),
      basis: label.nullable(),
    }),
    assumptions: z.array(note),
    gaps: z.array(note),
  }),
});
export type Claim = z.infer<typeof claimSchema>;
export const numberRecordSchema = z
  .strictObject({
    kind: z.enum(['observed', 'scenario', 'empirical_estimate', 'unavailable']),
    metric: label,
    unit: label,
    scope: z.strictObject({
      buyer_segment: label.nullable(),
      channel: label.nullable(),
      observation_window: label.nullable(),
    }),
    estimate: z.number().nullable(),
    interval: z.tuple([z.number(), z.number()]).nullable(),
    interval_kind: z
      .enum(['observed_range', 'scenario_bounds', 'confidence_interval', 'credible_interval'])
      .nullable(),
    sample: z.strictObject({
      successes: count.nullable(),
      eligible_completed_trials: count.nullable(),
    }),
    formula_id: id.nullable(),
    evidence_refs: refs,
    assumptions: z.array(z.strictObject({ value: note, source: label })),
    missing_inputs: z.array(label),
    limitations: z.array(note),
    invalidation_conditions: z.array(note),
  })
  .refine((record) => {
    if (record.kind === 'unavailable')
      return (
        record.estimate === null &&
        record.interval === null &&
        record.interval_kind === null &&
        record.missing_inputs.length > 0
      );
    if (record.missing_inputs.length || (record.estimate === null && !record.interval))
      return false;
    if (
      !!record.interval !== !!record.interval_kind ||
      (record.interval && record.interval[0] > record.interval[1])
    )
      return false;
    if (record.kind === 'scenario')
      return (
        record.assumptions.length > 0 &&
        !!record.formula_id &&
        (!record.interval || record.interval_kind === 'scenario_bounds')
      );
    if (!record.evidence_refs.length) return false;
    if (record.kind === 'observed')
      return !record.interval || record.interval_kind === 'observed_range';
    const { successes, eligible_completed_trials: trials } = record.sample;
    if (record.metric === 'paid_conversion_rate') {
      const defined =
        record.scope.buyer_segment && record.scope.channel && record.scope.observation_window;
      const upper = record.unit === '%' ? 100 : 1;
      if (
        !defined ||
        successes === null ||
        record.estimate === null ||
        record.estimate < 0 ||
        record.estimate > upper ||
        (record.interval && (record.interval[0] < 0 || record.interval[1] > upper))
      )
        return false;
    }
    return (
      !!record.formula_id &&
      !!trials &&
      (successes === null || successes <= trials) &&
      (!record.interval ||
        record.interval_kind === 'confidence_interval' ||
        record.interval_kind === 'credible_interval')
    );
  }, 'Inconsistent metric inputs, result or interval');
export type NumberRecord = z.infer<typeof numberRecordSchema>;

export const coverageTargets = z.strictObject({
  sources: count,
  channels: count,
  buyers: count,
  counterevidence: count,
});
export const coverage = coverageTargets.extend({
  trend_queries: count.optional(),
  trend_sources: count.optional(),
});
export const discoveryLens = z.enum(['demand', 'trend', 'combined']);
export type DiscoveryLens = z.infer<typeof discoveryLens>;
export const trendWindow = z.strictObject({
  start_date: z.iso.date(),
  end_date: z.iso.date(),
  days: positive,
  timezone: z.literal('Asia/Shanghai'),
});
export const reasoningLevel = z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const profile = z.strictObject({
  model: label,
  reasoning: reasoningLevel,
});
export const deliveryMode = z.enum(['unrestricted', 'online_only']);
export type DeliveryMode = z.infer<typeof deliveryMode>;
export const marketPreferenceSchema = z.strictObject({
  region: label.nullable(),
  currency: label.nullable(),
  language: label.nullable(),
  platforms: z.array(label).max(12),
  notes: note.nullable(),
  delivery_mode: deliveryMode.optional(),
});
export type MarketPreference = z.infer<typeof marketPreferenceSchema>;
export function deliveryModeFor(market: MarketPreference | null | undefined): DeliveryMode {
  return market?.delivery_mode ?? 'unrestricted';
}
const options = {
  market: marketPreferenceSchema.nullable().optional(),
  surfers: positive.max(64),
  targets: coverageTargets,
  max_rounds: positive.default(3),
  max_stagnant_rounds: positive.default(2),
  max_minutes: positive,
  concurrency: positive.default(3),
  profiles: z.record(role, profile),
};
export const runConfigSchema = z
  .discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('deep_dive'), opportunity_id: uuid, ...options }),
    z.strictObject({
      mode: z.literal('discovery'),
      discovery_lens: discoveryLens.optional(),
      topic: z.string().trim().max(512).optional(),
      opportunity_id: uuid.optional(),
      ...options,
    }),
  ])
  .transform((config) => {
    if (config.mode === 'discovery' && !config.topic) delete config.topic;
    return config;
  });
export type RunConfigInput = z.input<typeof runConfigSchema>;
export type RunConfig = z.infer<typeof runConfigSchema>;
