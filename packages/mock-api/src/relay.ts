import {
  newRun,
  roleArtifactSchema,
  type Envelope,
  type EventName,
  type RelayImport,
  type Run,
} from '@radar/contracts';
import {
  prepareRelayRun,
  launchBlockReason,
  snapshotItem,
  supportsPaymentLevel,
  type Projection,
} from '@radar/core/projection';
import research from '../../../fixtures/economics-research.json' with { type: 'json' };
import { currentPin, seedResearch, settle } from './economics.js';
import { defaultConfig } from './fixtures.js';

type Emit = (stream: string, name: EventName, payload: unknown) => Envelope;
export const relaySourceRunId = 'RUN-T09';
export const relayExampleRunId = 'RUN-T09-RELAY';

export function seedRelaySource(emit: Emit, getRun: (id: string) => Run) {
  const opportunity_id = '10000000-0000-4000-8000-000000000009';
  const run = newRun(
    relaySourceRunId,
    { ...defaultConfig(), mode: 'deep_dive', opportunity_id },
    '2026-11-28T08:00:00Z',
  );
  emit(run.run_id, 'RunScheduled', {
    workspace_id: 'synthetic',
    run,
    initial_rules: currentPin,
    tick: 0,
    active_ms: run.config.max_minutes * 60000,
    deadline_ms: run.config.max_minutes * 60000,
    grace_ms: 5000,
    new_opportunity: {
      opportunity_id,
      short_code: 'OR-7E09',
      title: '桌游收纳配件（补证示例）',
      status: '调研中',
      latest_run_id: null,
      updated_at: run.started_at,
    },
  });
  seedResearch(emit, getRun(run.run_id), 'current');
  emit(run.run_id, 'GapReported', {
    binding: {
      workspace_id: 'synthetic',
      run_id: run.run_id,
      role: 'surfer',
      stage_id: 'surfing',
      worker_id: 'surfer-1',
      attempt_id: 'demo-gap',
      lease_generation: 1,
    },
    submission: {
      message: '商品页 https://example.org/organizer 未显示付款人数',
      next_action: '需要核对页面销量',
      evidence_refs: [],
    },
  });
  for (const stage of [
    'surfing',
    'roundtable',
    'blind-review',
    'digesting',
    'launch-research',
    'awaiting-decision',
  ] as const)
    emit(run.run_id, 'StageChanged', {
      stage_id: stage,
      state: stage,
      status: stage === 'awaiting-decision' ? 'running' : 'completed',
    });
}

export function startMockRelay(
  view: Projection,
  batch: RelayImport,
  workspaceId: string,
  emit: Emit,
  example = false,
) {
  const run = prepareRelayRun(view, batch.request_id);
  if (example) run.run_id = relayExampleRunId;
  emit(run.run_id, 'RunScheduled', {
    workspace_id: workspaceId,
    run,
    relay_import: batch,
    initial_rules: currentPin,
    tick: 0,
    active_ms: run.config.max_minutes * 60000,
    deadline_ms: run.config.max_minutes * 60000,
    grace_ms: 5000,
  });
  emit(run.run_id, 'RulesPinned', currentPin);
  const child = view.runs.get(run.run_id)!;
  const snapshot = crypto.randomUUID();
  emit(run.run_id, 'EvidenceSnapshotFrozen', {
    evidence_snapshot_id: snapshot,
    content_hash: '0'.repeat(64),
    evidence_ids: child.evidence.map((e) => e.evidence_id),
    absent_workers: view.frozenInputs.get(run.relay!.source_run_id)!.absent_workers,
  });
  emit(run.run_id, 'StageChanged', {
    stage_id: 'blind-review',
    status: 'running',
    state: 'roundtable',
  });
  return child;
}

// Synthetic role outputs cite a selected observation. Production workers go through Scheduler.
export function finishMockRelay(view: Projection, run: Run, emit: Emit) {
  if (run.state !== 'roundtable') return;
  const row = run.evidence.find((e) => e.external_relay?.request_id === run.relay!.request_id)!;
  const paid = supportsPaymentLevel(snapshotItem(view.evidence.get(row.evidence_id)!), 'E2');
  const snapshot = view.frozenInputs.get(run.run_id)!.evidence_snapshot_id;
  let hostResult: string | undefined;
  for (const item of research) {
    const artifact = roleArtifactSchema.parse(
      JSON.parse(JSON.stringify(item), (_, v) => (v === 'demo-evidence' ? row.evidence_id : v)),
    );
    if (artifact.role === 'reviewer' || artifact.role === 'editor') {
      artifact.output.evidence_level.level = paid ? 'E2' : 'E1';
      artifact.output.evidence_level.basis = [row.evidence_id];
    }
    const stage =
      artifact.role === 'host'
        ? 'roundtable'
        : artifact.role === 'reviewer'
          ? 'blind-review'
          : artifact.role === 'editor'
            ? 'digesting'
            : 'launch-research';
    if (stage === 'launch-research' && launchBlockReason(run.research)) {
      emit(run.run_id, 'StageChanged', { stage_id: stage, status: 'skipped', state: 'digesting' });
      break;
    }
    if (stage === 'digesting' || stage === 'launch-research')
      emit(run.run_id, 'StageChanged', { stage_id: stage, status: 'running', state: stage });
    const result = settle(
      emit,
      run,
      artifact,
      1,
      currentPin.rules_version,
      undefined,
      snapshot,
      stage === 'launch-research' ? [row.evidence_id] : undefined,
    );
    emit(run.run_id, 'StageChanged', {
      stage_id: stage,
      status: 'completed',
      state: stage === 'blind-review' ? 'roundtable' : stage,
    });
    if (artifact.role === 'host') hostResult = result.result_id;
    if (artifact.role === 'reviewer')
      emit(run.run_id, 'ReviewRevealed', {
        evidence_snapshot_id: snapshot,
        host_result: hostResult,
        review_result: result.result_id,
      });
  }
  emit(run.run_id, 'StageChanged', {
    stage_id: 'awaiting-decision',
    status: 'running',
    state: 'awaiting-decision',
  });
}
