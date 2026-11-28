import {
  newRun,
  type Envelope,
  type RelayImport,
  type Run,
  type SourceObservation,
} from '@radar/contracts';
import type { Projection } from './projection.js';
import { evidenceListRow, evidenceReceipt, inTrendWindow, measureCoverage } from './evidence.js';
import { relayProposal } from './relay-import.js';
import { RelayError } from './relay-request.js';
import { canonicalSource } from './source-url.js';

function relaySource(view: Projection, requestId: string) {
  const request = view.relayRequests.get(requestId);
  if (!request || request.status !== 'pending') throw new RelayError('补证请求不存在或已完成');
  const parent = view.runs.get(request.run_id);
  const snapshot = view.frozenInputs.get(request.run_id);
  if (
    !parent ||
    parent.config.opportunity_id !== request.opportunity_id ||
    snapshot?.evidence_snapshot_id !== request.source_snapshot_id ||
    snapshot.content_hash !== request.source_content_hash
  )
    throw new RelayError('原运行的冻结快照编号或摘要与请求不符');
  return { request, parent, snapshot };
}

export function prepareRelayRun(view: Projection, requestId: string) {
  const { request, parent } = relaySource(view, requestId);
  const config = structuredClone(parent.config);
  const run = newRun(crypto.randomUUID(), config, new Date().toISOString());
  run.config = config;
  if (parent.trend_window) run.trend_window = parent.trend_window;
  else delete run.trend_window;
  run.relay = {
    request_id: requestId,
    source_run_id: parent.run_id,
    source_snapshot_id: request.source_snapshot_id,
  };
  run.state = 'roundtable';
  run.stages.surfing = 'skipped';
  run.stages.roundtable = 'running';
  run.workers = [];
  return run;
}

// One durable RunScheduled closes the request, registers the child and admits only the selected evidence.
export function applyRelayImport(
  view: Projection,
  run: Run,
  workspaceId: string,
  batch: RelayImport,
  event: Envelope,
) {
  const { request, parent, snapshot } = relaySource(view, batch.request_id);
  if (
    run.config.opportunity_id !== request.opportunity_id ||
    run.relay?.request_id !== request.request_id ||
    run.relay.source_run_id !== parent.run_id ||
    run.relay.source_snapshot_id !== snapshot.evidence_snapshot_id
  )
    throw new Error('Relay run identity mismatch');
  const observations = snapshot.evidence_ids.map((id) => {
    const item = view.evidence.get(id);
    if (!item || item.program.workspace_id !== workspaceId)
      throw new Error('Unknown relay snapshot evidence');
    return item;
  });
  for (const { evidence_id, question_id, observation } of batch.observations) {
    if (
      view.evidence.has(evidence_id) ||
      !request.questions.some((q) => q.question_id === question_id)
    )
      throw new Error('Invalid relay observation identity');
    const item: SourceObservation = {
      model_proposal: relayProposal(observation),
      program: {
        ...evidenceReceipt(event, evidence_id, event.recorded_at),
        workspace_id: workspaceId,
        run_id: run.run_id,
        external_relay: {
          max_evidence_level: 'E2',
          request_id: batch.request_id,
          question_id,
          observed_at: observation.observed_at,
          published_at: observation.published_at,
          ...(observation.price && { price: observation.price }),
        },
      },
    };
    view.evidence.set(evidence_id, item);
    observations.push(item);
  }
  run.evidence = observations.map(evidenceListRow);
  const byPage = new Map<string, SourceObservation>();
  for (const item of observations) {
    const key = canonicalSource(item.model_proposal.source_url);
    if (!byPage.has(key)) byPage.set(key, item);
  }
  const pages = [...byPage.values()];
  run.coverage = measureCoverage(pages, run.config.targets).coverage;
  if (parent.coverage.trend_queries !== undefined)
    run.coverage.trend_queries = parent.coverage.trend_queries;
  if (parent.coverage.trend_sources !== undefined && run.trend_window)
    run.coverage.trend_sources = pages.filter(
      (e) =>
        e.model_proposal.proposed_type === 'trend_trigger' &&
        inTrendWindow(
          e.model_proposal.claimed_published_at ?? e.program.received_at,
          run.trend_window!,
        ),
    ).length;
  request.status = 'completed';
  request.new_run_id = run.run_id;
}
