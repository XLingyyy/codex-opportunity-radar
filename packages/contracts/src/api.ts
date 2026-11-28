import { z } from 'zod';
import { backendFailureKind } from './failure.js';
import type { RelayPreview, RelayRequestView, RelayScope } from './relay.js';
import {
  assessmentSchema,
  claimSchema,
  count,
  coverage,
  trendWindow,
  evidenceType,
  proposalSchema,
  relayProvenanceSchema,
  refs,
  id,
  label,
  note,
  numberRecordSchema,
  opportunityIdentity,
  role,
  runConfigSchema,
  runState,
  stage,
  stageState,
  variant,
  surfResult,
  timestamp,
  uuid,
} from './domain.js';
import type { Binding, Envelope, MarketPreference, RunConfig, StageState } from './domain.js';

export const opportunitySchema = opportunityIdentity.extend({
  variant_hypothesis: compliantVariant.optional(),
  title: label,
  status: label,
  latest_run_id: id.nullable(),
  updated_at: timestamp,
});
export const workerSchema = z.strictObject({
  worker_id: id,
  model: label,
  assignment: label,
  status: stageState,
  round: count,
  coverage,
  new_qualified: count,
  evidence_ids: z.array(id),
  message: note.nullable(),
});
export const evidenceRow = z.strictObject({
  evidence_id: id,
  external_relay: relayProvenanceSchema.optional(),
  title: label,
  domain: label,
  assessment: assessmentSchema,
  proposed_type: evidenceType.optional(),
  platform_counter: proposalSchema.shape.platform_counter,
  published_at_claimed: timestamp.optional(),
  received_at: timestamp.optional(),
  sales_notice: z.literal('平台展示、未独立核实').optional(),
});
export const gapSchema = z.strictObject({ description: note, worker_id: id, next_action: note });
import {
  editorCardSchema,
  deliveryAssessment,
  buyerMotive,
  vetoKeys,
  compliantVariant,
  hostOutputSchema,
  launchResearchD1Schema,
  launchEconomicsD2Schema,
} from './roles/index.js';
const cardFields = editorCardSchema.shape;
const deliveryCandidates = z
  .array(
    z.strictObject({
      title: label,
      assessment: deliveryAssessment.nullable(),
      excluded: z.boolean(),
    }),
  )
  .max(5);
const deliveryBoundary = z.strictObject({
  kind: z.literal('inferred'),
  assessment: deliveryAssessment,
  selected_candidate_index: cardFields.selected_candidate_index,
  candidates: deliveryCandidates,
  outcome: z.enum(['allowed', 'outside_boundary', 'needs_evidence']),
  blocked: z.boolean(),
  message: label.nullable(),
});
export type DeliveryBoundary = z.infer<typeof deliveryBoundary>;
const complianceVeto = z
  .strictObject({
    message: note,
    items: z.array(
      z.strictObject({ key: vetoKeys, rule: note, reason: note.nullable(), basis: refs }),
    ),
  })
  .nullable();
const discoveryExclusion = z.strictObject({
  kind: z.literal('inferred'),
  outcome: z.literal('no_eligible_candidate'),
  blocked: z.literal(true),
  message: label,
  candidates: deliveryCandidates,
  compliance_veto: complianceVeto,
  compliant_variants: z.array(compliantVariant),
});
export const researchSchema = z
  .strictObject({
    discovery_exclusion: discoveryExclusion.optional(),
    snapshot_id: id,
    frozen_at: timestamp,
    host_model: label,
    claims: z.array(
      claimSchema.extend({
        relay_evidence_ids: z.array(id).optional(),
        proposed: claimSchema.shape.proposed.extend({
          topic: hostOutputSchema.shape.claims.element.shape.topic.optional(),
          critical: z.boolean().optional(),
        }),
      }),
    ),
    follow_ups: z
      .array(hostOutputSchema.shape.follow_ups.element.extend({ claim: id }))
      .max(3)
      .optional(),
    claim_totals: z.strictObject({ corroborated: count, inferred: count, disputed: count }),
    conflicts: z.array(
      z.strictObject({ claim_id: id, other_id: id, relation: label, resolution: note }),
    ),
    review_status: z.enum(['pending', 'submitted', 'failed']).default('submitted'),
    review: z
      .strictObject({
        mode: z.enum(['independent', 'ordinary']),
        submitted_at: timestamp,
        revealed: z.boolean(),
        comparison: z.array(
          z.strictObject({
            topic: label.optional(),
            host: note,
            reviewer: note,
            reviewer_assumptions: z.array(note).max(32).optional(),
            differs: z.boolean(),
          }),
        ),
      })
      .nullable(),
    card: z
      .strictObject({
        relay_evidence_ids: z.array(id).optional(),
        delivery_boundary: deliveryBoundary.optional(),
        buyer_motives: z
          .array(
            z.strictObject({
              role: z.enum(['host', 'reviewer']),
              candidate: label.nullable(),
              motives: z.array(buyerMotive),
            }),
          )
          .optional(),
        trend: z
          .strictObject({
            evidence_id: id,
            trigger: note,
            visible_at: timestamp,
            time_source: z.enum(['page_claimed', 'program_receipt']),
            window_status: z.enum(['possibly_open', 'possibly_over', 'unknown']),
            status: z.literal('inferred'),
          })
          .nullable()
          .optional(),
        compliance_veto: complianceVeto.optional(),
        compliant_variants: z.array(compliantVariant).optional(),
        summary: note,
        grade: label,
        score: count,
        score_band: label,
        recommendation_threshold: count,
        numbers: z.array(numberRecordSchema),
        signals: z.array(note),
        next_review: label,
        gap: note,
        cheapest_test: note,
        launch_plan: note.nullable(),
        deferred_dimensions: z.array(label).optional(),
        score_basis: z.strictObject({ earned: count, possible: count.min(1) }).optional(),
        unknown_dimensions: z.array(label).optional(),
        recommendable: z.boolean().optional(),
        dimensions: z
          .record(
            z.string(),
            z.strictObject({
              tier: count.nullable(),
              points: count.nullable(),
              basis: z.array(label),
              reason: note,
            }),
          )
          .optional(),
        payer: cardFields.payer.optional(),
        offering: cardFields.offering.optional(),
        transaction_event: cardFields.transaction_event.optional(),
        dissent: cardFields.dissent.optional(),
        veto: cardFields.veto.optional(),
        evidence_level: cardFields.evidence_level.optional(),
        raw_materials: cardFields.raw_materials.optional(),
        timing: cardFields.timing.optional(),
        cheapest_test_details: cardFields.cheapest_test.optional(),
        other_candidates: cardFields.other_candidates.optional(),
        launch: z
          .strictObject({
            d1: launchResearchD1Schema,
            d2: launchEconomicsD2Schema.nullable(),
            metrics: z.array(numberRecordSchema),
          })
          .optional(),
      })
      .nullable(),
  })
  .refine(
    (r) =>
      (r.review_status === 'submitted') === (r.review !== null) &&
      (!r.review || r.review.revealed || !r.review.comparison.length),
  );
export const runSchema = z.strictObject({
  run_id: id,
  relay: z.strictObject({ request_id: uuid, source_run_id: id, source_snapshot_id: id }).optional(),
  config: runConfigSchema,
  started_at: timestamp,
  trend_window: trendWindow.optional(),
  state: runState,
  failure: z
    .strictObject({
      stage_id: stage,
      role,
      variant: variant.optional(),
      kind: z.union([backendFailureKind, z.literal('invalid_output')]),
      detail: note,
      at: timestamp,
    })
    .nullable()
    .default(null),
  stages: z.record(stage, stageState),
  coverage,
  surf_result: surfResult.nullable(),
  elapsed_seconds: count,
  workers: z.array(workerSchema),
  evidence: z.array(evidenceRow),
  gaps: z.array(gapSchema),
  research: researchSchema.nullable(),
  logs: z.array(z.strictObject({ at: timestamp, message: note })),
});
export const taskSchema = z.strictObject({
  task_id: id,
  run_id: id,
  platform: label,
  instruction: note,
  worker_id: id,
  due_at: timestamp,
  status: z.enum(['pending', 'submitted']),
});
export const materialSchema = z.strictObject({
  task_id: id,
  observed_at: timestamp,
  excerpt: note,
  price_kind: z.enum(['offer', 'budget', 'transaction', 'unknown']),
  redacted: z.literal(true),
  screenshot: z
    .strictObject({
      name: label,
      media_type: z.enum(['image/png', 'image/jpeg']),
      data_base64: z.base64().min(4).max(8_000_000),
      redacted_regions: count,
    })
    .nullable(),
});
export const capabilitySchema = z.strictObject({
  cli_version: label,
  cli_path: z.string().optional(),
  platform: label.optional(),
  certification: z.enum(['uncertified', 'certified']).optional(),
  defense_in_depth: z.enum(['effective', 'weak', 'unknown']).optional(),
  schema_hash: z.string().nullable().optional(),
  pinned_schema_hash: z.string().optional(),
  effective_config: z.record(z.string(), z.json()).optional(),
  enabled: z
    .strictObject({
      research: z.boolean(),
      analysis: z.boolean().optional(),
      independent_review: z.boolean(),
    })
    .optional(),
  os: label,
  sandbox_backend: label,
  checked_at: timestamp,
  checks: z.array(
    z.strictObject({
      name: label,
      result: z.enum(['pass', 'fail', 'partial', 'not_tested', 'passed', 'failed', 'unavailable']),
      observation: note.optional(),
      impact: label.nullable(),
    }),
  ),
  inherited: z.array(z.strictObject({ name: label, blocked: z.boolean() })),
});
export const decisionSchema = z.strictObject({
  opportunity_id: uuid,
  action: z.enum(['approve', 'pause', 'abandon']),
  reason: note.optional(),
});
export type Opportunity = z.infer<typeof opportunitySchema>;
export type Run = z.infer<typeof runSchema>;
export type OpportunityCard = NonNullable<NonNullable<Run['research']>['card']>;
export type ManualTask = z.infer<typeof taskSchema>;
export type ManualMaterial = z.infer<typeof materialSchema>;
export const manualTaskViewSchema = taskSchema.extend({
  material: materialSchema.nullable(),
  confirmation: z.literal('human_confirmed').nullable(),
});
export type ManualTaskView = z.infer<typeof manualTaskViewSchema>;
export const materialReceiptSchema = z.strictObject({
  material_id: uuid,
  confirmation: z.literal('human_confirmed'),
});
export const decisionReceiptSchema = z.strictObject({ event_id: uuid });
export const recalculationReceiptSchema = z.strictObject({ attempt_id: id });
export type Decision = z.infer<typeof decisionSchema>;
export type DecisionAction = Decision['action'];
export const decisionLabels = {
  approve: { action: '批准', status: '已批准试验' },
  pause: { action: '暂停', status: '已暂停' },
  abandon: { action: '放弃', status: '已放弃' },
} as const satisfies Record<DecisionAction, { action: string; status: string }>;
export const recordedDecisionSchema = decisionSchema.extend({
  event_id: uuid,
  recorded_at: timestamp,
});
export type RecordedDecision = z.infer<typeof recordedDecisionSchema>;
export type CapabilityReport = z.infer<typeof capabilitySchema>;
export const opportunityDetailSchema = z.strictObject({
  opportunity: opportunitySchema,
  runs: z.array(runSchema),
  decisions: z.array(recordedDecisionSchema),
});
export type OpportunityDetail = z.infer<typeof opportunityDetailSchema>;
export const workspaceInfoSchema = z.strictObject({
  workspace_id: id,
  name: label,
  display_path: z.string().min(1),
  last_opened_at: timestamp,
});
export const openWorkspaceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('dialog') }),
  z.strictObject({ kind: z.literal('recent'), workspace_id: id }),
]);
export const externalUrlSchema = z.url({ protocol: /^https?$/ });
export type WorkspaceInfo = z.infer<typeof workspaceInfoSchema>;
import type { ParameterSnapshot, EconomicsHistoryEntry } from './operating-parameters.js';
export interface RadarApi {
  generateRelayRequest(runId: string): Promise<RelayRequestView>;
  listRelayRequests(scope: RelayScope): Promise<RelayRequestView[]>;
  previewRelayImport(requestId: string, json: string): Promise<RelayPreview>;
  confirmRelayImport(requestId: string, previewId: string, selected: string[]): Promise<Run>;
  getOperatingParameters(
    opportunityId: string,
    version?: string | null,
  ): Promise<ParameterSnapshot>;
  saveOperatingParameters(
    opportunityId: string,
    snapshot: ParameterSnapshot,
  ): Promise<ParameterSnapshot>;
  recalculateEconomics(
    runId: string,
    version: string | null,
  ): Promise<z.infer<typeof recalculationReceiptSchema>>;
  getEconomicsHistory(runId: string): Promise<EconomicsHistoryEntry[]>;
  getWorkspace(): Promise<WorkspaceInfo | null>;
  getMarketPreference(): Promise<MarketPreference | null>;
  setMarketPreference(preference: MarketPreference | null): Promise<MarketPreference | null>;
  listRecentWorkspaces(): Promise<WorkspaceInfo[]>;
  openWorkspace(input: z.infer<typeof openWorkspaceSchema>): Promise<WorkspaceInfo | null>;
  createWorkspace(): Promise<WorkspaceInfo | null>;
  forgetRecentWorkspace(workspace_id: string): Promise<void>;
  runCapabilityCheck(): Promise<CapabilityReport>;
  openExternal(url: string): Promise<void>;
  listOpportunities(): Promise<Opportunity[]>;
  getOpportunity(id: string): Promise<OpportunityDetail | null>;
  getRun(id: string): Promise<Run | null>;
  createRun(config: RunConfig): Promise<Run>;
  createVariantRun(runId: string, variantIndex: number): Promise<Run>;
  retryStage(run_id: string): Promise<Run>;
  cancelRun(id: string): Promise<Run>;
  subscribeRun(id: string, listener: (event: Envelope) => void): () => void;
  listManualTasks(runId?: string): Promise<ManualTaskView[]>;
  submitMaterial(material: ManualMaterial): Promise<z.infer<typeof materialReceiptSchema>>;
  getCapabilityReport(): Promise<CapabilityReport>;
  recordDecision(input: Decision): Promise<z.infer<typeof decisionReceiptSchema>>;
}

export interface CapabilityProbe {
  probe(): Promise<CapabilityReport>;
}
export interface BackendAttempt {
  binding: Binding;
  thread_id: string | null;
  turn_id: string | null;
}
export interface CodexBackend extends CapabilityProbe {
  readonly capabilities: ReadonlyArray<'start' | 'events' | 'cancel' | 'inspect' | 'continue'>;
  start(
    binding: Binding,
    profile: RunConfig['profiles'][z.infer<typeof role>],
  ): Promise<BackendAttempt>;
  events(attempt: BackendAttempt): AsyncIterable<Envelope>;
  cancel(attempt: BackendAttempt): Promise<void>;
  inspect(attempt: BackendAttempt): Promise<StageState>;
  continue(
    previous: BackendAttempt,
    next: Binding,
    mode?: 'same_thread' | 'rebuild',
  ): Promise<BackendAttempt>;
}
