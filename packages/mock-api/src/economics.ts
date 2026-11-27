import rulesData from '../../core/rules/default-v1.json' with { type: 'json' };
import currentRulesData from '../../core/rules/default-v2.json' with { type: 'json' };
import research from '../../../fixtures/economics-research.json' with { type: 'json' };
import {
  roleArtifactSchema,
  rulesSchema,
  type Artifact,
  type EventName,
  type ParameterSnapshot,
  type Run,
  type LaunchEconomicsD2,
} from '@radar/contracts';
import { computeMetrics, economicsInputGuide } from '@radar/core/projection';

type Emit = (stream: string, type: EventName, payload: unknown) => { event_id: string };
const legacyRules = rulesSchema.parse(rulesData);
export const currentPin = {
  rules: rulesSchema.parse(currentRulesData),
  rules_version: 'default-v2-synthetic',
};
export function settle(
  emit: Emit,
  run: Run,
  artifact: Artifact,
  generation: number,
  rulesVersion: string,
  version?: string | null,
) {
  const attempt_id = crypto.randomUUID();
  const variant = artifact.role === 'researcher' ? artifact.variant : undefined;
  const stage = {
    host: 'roundtable',
    reviewer: 'blind-review',
    editor: 'digesting',
    researcher: 'launch-research',
    surfer: 'surfing',
  } as const;
  const binding = {
    workspace_id: 'synthetic',
    run_id: run.run_id,
    stage_id: stage[artifact.role],
    role: artifact.role,
    ...(variant && { variant }),
    worker_id: variant ?? artifact.role,
    attempt_id,
    lease_generation: generation,
  };
  emit(run.run_id, 'AttemptStarted', {
    binding,
    thread_id: crypto.randomUUID(),
    turn_id: crypto.randomUUID(),
    round: 1,
    tick: generation,
    evidence_snapshot_id: 'demo-snapshot',
    input_artifacts: [],
    gaps: [],
    evidence_ids: run.evidence.map((row) => row.evidence_id),
    profile: run.config.profiles[artifact.role],
    prompt_version: 'synthetic',
    schema_version: 'synthetic',
    rules_version: rulesVersion,
    ...(version !== undefined && { parameter_version: version }),
    ...(variant === 'd2' && generation > 1 && { economics_recalculation: true }),
  });
  const result = emit(run.run_id, 'AttemptSettled', {
    attempt_id,
    outcome: 'completed',
    tick: generation,
    artifact,
    content_hash: null,
  });
  return { attempt_id, result_id: result.event_id };
}
export function simulateEconomics(
  emit: Emit,
  run: Run,
  snapshot: ParameterSnapshot,
  generation: number,
) {
  const guide = economicsInputGuide(undefined, [], legacyRules, snapshot.params);
  const output: LaunchEconomicsD2 = {
    inputs: guide.inputs.map(({ formula_id, input, unit, candidate_options }) => ({
      formula_id,
      input,
      candidates: candidate_options.length
        ? candidate_options
        : [{ source: 'missing', ref: null, value: null, unit, conversion: null }],
    })),
    status: 'insufficient_inputs',
    notes: [],
    missing_user_inputs: [],
  };
  const metrics = computeMetrics(output, !!snapshot.params.length);
  output.missing_user_inputs = [...new Set(metrics.flatMap((m) => m.missing_inputs))];
  if (!output.missing_user_inputs.length) output.status = 'completed';
  const { attempt_id } = settle(
    emit,
    run,
    { role: 'researcher', variant: 'd2', output },
    generation,
    'default-v1-synthetic',
    snapshot.version,
  );
  return { attempt_id };
}
export function seedResearch(emit: Emit, run: Run, generation: 'current' | 'legacy') {
  const pin =
    generation === 'legacy'
      ? { rules: legacyRules, rules_version: 'default-v1-synthetic' }
      : currentPin;
  emit(run.run_id, 'RulesPinned', pin);
  const evidence = emit(run.run_id, 'EvidenceSubmitted', {
    binding: {
      workspace_id: 'synthetic',
      run_id: run.run_id,
      stage_id: 'surfing',
      role: 'surfer',
      worker_id: 'demo',
      attempt_id: 'demo',
      lease_generation: 1,
    },
    model_proposal: {
      source_url: 'https://example.org/synthetic',
      excerpt: generation === 'current' ? '合成样本：买家公开询问交付报价' : '合成试验材料',
      locator: '合成样本',
      language: 'zh',
      proposed_type: generation === 'current' ? 'explicit_paid_request' : 'pain_signal',
      reason_refs: [],
    },
    received_at: run.started_at,
  });
  emit(run.run_id, 'EvidenceSnapshotFrozen', {
    evidence_snapshot_id: 'demo-snapshot',
    content_hash: '0'.repeat(64),
    evidence_ids: [evidence.event_id],
    absent_workers: [],
  });
  const receipts = new Map<string, string>();
  for (const item of research) {
    const artifact = roleArtifactSchema.parse(
      JSON.parse(JSON.stringify(item), (_, v) => (v === 'demo-evidence' ? evidence.event_id : v)),
    );
    if (generation === 'current' && artifact.role === 'editor')
      artifact.output.dimensions.demand = {
        tier: 2,
        basis: [evidence.event_id],
        reason: '样本中有明确询价',
      };
    receipts.set(artifact.role, settle(emit, run, artifact, 1, pin.rules_version).result_id);
    if (artifact.role === 'reviewer')
      emit(run.run_id, 'ReviewRevealed', {
        evidence_snapshot_id: 'demo-snapshot',
        host_result: receipts.get('host'),
        review_result: receipts.get('reviewer'),
      });
  }
  if (generation === 'legacy')
    simulateEconomics(emit, run, { version: null, scope: null, params: [] }, 1);
}
