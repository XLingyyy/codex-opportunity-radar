import {
  addressedProposal,
  decisionLabels,
  readSettlement,
  eventPayloads,
  failureDetails,
  type Binding,
  type ParameterSnapshot,
  type EconomicsHistoryEntry,
  type AttemptOutcome,
  type MarketPreference,
  type RecordedDecision,
  type RelayRequestView,
  type Envelope,
  type StageState,
  type ManualMaterial,
  type ManualTask,
  type Opportunity,
  type Run,
  type SourceObservation,
} from '@radar/contracts';

import { register, scopedLaunchIds, projectResearch, type Results } from './role-data.js';
export {
  decisionError,
  launchBlockReason,
  operatingParameters,
  economicsHistory,
  EconomicsError,
  checkParameterVersion,
  requireLegacyEconomics,
  recalculationParameters,
  scheduledRun,
  prepareRun,
  discoveryOpportunity,
  variantRun,
  opportunityDetail,
  manualTasks,
} from './workbench.js';
import { operatingParameters } from './workbench.js';
import { computeMetrics } from './metrics.js';
export { economicsInputGuide } from './economics-inputs.js';
export { computeMetrics, economicsAvailability } from './metrics.js';
import { evidenceReceipt, evidenceListRow } from './evidence.js';
import { applyRelayImport } from './relay-run.js';
export { RelayIntake } from './relay-import.js';
export { listRelayRequests, RelayError } from './relay-request.js';
export { prepareRelayRun } from './relay-run.js';
export { snapshotItem } from './evidence.js';
export { supportsPaymentLevel } from './assessment.js';
export function emptyProjection() {
  return {
    scheduledWorkspaceId: null as string | null,
    relayRequests: new Map<string, RelayRequestView>(),
    parameters: new Map<string, Map<string, ParameterSnapshot>>(),
    currentParameterVersion: new Map<string, string>(),
    recalculationReads: new Set<string>(),
    economicsAttempts: new Map<string, Map<string, EconomicsHistoryEntry>>(),
    opportunities: new Map<string, Opportunity>(),
    runs: new Map<string, Run>(),
    results: new Map<string, Results>(),
    reviewModes: new Map<string, 'independent' | 'ordinary'>(),
    evidence: new Map<string, SourceObservation>(),
    evidenceScopes: new Map<string, ReadonlySet<string>>(),
    frozenInputs: new Map<string, ReturnType<typeof eventPayloads.EvidenceSnapshotFrozen.parse>>(),
    leases: new Map<string, Binding>(),
    attemptBindings: new Map<string, Binding>(),
    validationFailures: new Map<string, string>(),
    stageFailures: new Map<
      string,
      Partial<Record<Binding['stage_id'], NonNullable<Run['failure']>>>
    >(),
    tasks: new Map<string, ManualTask>(),
    materials: new Map<string, ManualMaterial>(),
    decisions: new Map<string, RecordedDecision[]>(),
    reachedDecision: new Set<string>(),
    marketPreference: null as MarketPreference | null,
  };
}
export type Projection = ReturnType<typeof emptyProjection>;
export function workerKey(binding: Binding) {
  return JSON.stringify([binding.workspace_id, binding.run_id, binding.role, binding.worker_id]);
}
export function mustGet<T>(map: Map<string, T>, id: string): T {
  const result = map.get(id);
  if (!result) throw new Error('Missing reference: ' + id);
  return result;
}
export function observation(event: Envelope) {
  const { model_proposal, binding, received_at } = addressedProposal.parse(event.payload);
  return {
    model_proposal,
    program: {
      ...binding,
      ...evidenceReceipt(event, event.event_id, received_at),
    },
  };
}
const workerStatus: Record<AttemptOutcome, StageState> = {
  completed: 'completed',
  blocked: 'blocked',
  failed: 'failed',
  policy_violation: 'failed',
  limited: 'paused',
  interrupted: 'paused',
  aborted: 'cancelled',
  stopped: 'pending',
  invalid: 'failed',
};
const stageLabels: Record<Run['state'], string> = {
  planned: '已计划',
  surfing: '冲浪中',
  roundtable: '圆桌中',
  'blind-review': '盲审中',
  digesting: '整理中',
  'launch-research': '落地调查中',
  'awaiting-decision': '待决策',
  paused: '已暂停',
  failed: '失败',
  cancelled: '已取消',
  unknown: '未知',
  completed: '已完成',
};
function updateOpportunity(view: Projection, run: Run, at: string) {
  if (!run.config.opportunity_id) return;
  if (
    run.state === 'awaiting-decision' ||
    ['running', 'completed'].includes(run.stages['awaiting-decision'])
  )
    view.reachedDecision.add(run.run_id);
  const opportunity = mustGet(view.opportunities, run.config.opportunity_id);
  if (opportunity.latest_run_id === run.run_id && !view.decisions.has(opportunity.opportunity_id)) {
    const boundary = run.research?.discovery_exclusion ?? run.research?.card?.delivery_boundary;
    opportunity.status =
      boundary?.blocked && boundary.message
        ? boundary.message
        : run.research?.card?.compliance_veto
          ? '做法被否决'
          : run.stages['launch-research'] === 'skipped' && run.surf_result?.coverage_met === false
            ? '证据不足'
            : run.config.mode === 'discovery' && ['planned', 'surfing'].includes(run.state)
              ? '发现中'
              : stageLabels[run.state];
    opportunity.updated_at = at;
  }
}
function registerOpportunity(view: Projection, item: Opportunity) {
  if (
    view.opportunities.has(item.opportunity_id) ||
    [...view.opportunities.values()].some((o) => o.short_code === item.short_code)
  )
    throw new Error('Duplicate opportunity identity');
  view.opportunities.set(item.opportunity_id, item);
}
// Only upcast historical log entries. New grants always pass the strict binding schema.
export function historicalEvent(event: Envelope): Envelope {
  if (
    event.event_version !== 1 ||
    ![
      'AttemptStarted',
      'LeaseGranted',
      'EvidenceSubmitted',
      'GapReported',
      'FinishRequested',
    ].includes(event.event_type)
  )
    return event;
  const body = event.payload;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return event;
  const nested = event.event_type !== 'LeaseGranted';
  const binding = nested ? body.binding : body;
  if (
    !binding ||
    typeof binding !== 'object' ||
    Array.isArray(binding) ||
    binding.role !== 'researcher' ||
    'variant' in binding
  )
    return event;
  const migrated = { ...binding, variant: 'd1' };
  return { ...event, payload: nested ? { ...body, binding: migrated } : migrated };
}
// The reducer owns its accumulator. Build a new one for each replay.
export function project(view: Projection, event: Envelope): Projection {
  event = historicalEvent(event);
  if (
    (event.event_version !== 1 &&
      !(event.event_type === 'AttemptSettled' && event.event_version === 2)) ||
    !Object.hasOwn(eventPayloads, event.event_type)
  )
    throw new Error('Unsupported event/version: ' + event.event_type);
  const run = () => mustGet(view.runs, event.stream_id);
  switch (event.event_type) {
    case 'RelayRequested': {
      const request = eventPayloads.RelayRequested.parse(event.payload);
      if (
        event.stream_id !== request.request_id ||
        view.relayRequests.has(request.request_id) ||
        view.runs.get(request.run_id)?.config.opportunity_id !== request.opportunity_id ||
        view.frozenInputs.get(request.run_id)?.evidence_snapshot_id !==
          request.source_snapshot_id ||
        view.frozenInputs.get(request.run_id)?.content_hash !== request.source_content_hash
      )
        throw new Error('Invalid relay request identity');
      view.relayRequests.set(request.request_id, {
        ...request,
        created_at: event.recorded_at,
        status: 'pending',
        new_run_id: null,
      });
      break;
    }
    case 'OperatingParametersSaved': {
      mustGet(view.opportunities, event.stream_id);
      const set = eventPayloads.OperatingParametersSaved.parse(event.payload);
      const versions = view.parameters.get(event.stream_id) ?? new Map<string, ParameterSnapshot>();
      versions.set(event.event_id, { ...set, version: event.event_id });
      view.parameters.set(event.stream_id, versions);
      view.currentParameterVersion.set(event.stream_id, event.event_id);
      break;
    }
    case 'MarketPreferenceSet':
      if (event.stream_id !== 'workspace')
        throw new Error('Market preference requires workspace stream');
      view.marketPreference = eventPayloads.MarketPreferenceSet.parse(event.payload).preference;
      break;
    case 'OpportunityRegistered': {
      const item = eventPayloads.OpportunityRegistered.parse(event.payload);
      registerOpportunity(view, item);
      break;
    }
    case 'RunScheduled':
    case 'RunCreated': {
      const plan =
        event.event_type === 'RunScheduled'
          ? eventPayloads.RunScheduled.parse(event.payload)
          : null;
      const item = plan?.run ?? eventPayloads.RunCreated.parse(event.payload);
      if (plan) view.scheduledWorkspaceId ??= plan.workspace_id;
      if (item.run_id !== event.stream_id || view.runs.has(item.run_id))
        throw new Error('Invalid run identity');
      if (plan?.relay_import)
        applyRelayImport(view, item, plan.workspace_id, plan.relay_import, event);
      if (plan?.new_opportunity) {
        if (item.config.opportunity_id !== plan.new_opportunity.opportunity_id)
          throw new Error('Scheduled opportunity mismatch');
        registerOpportunity(view, plan.new_opportunity);
      }
      if (item.config.opportunity_id) {
        mustGet(view.opportunities, item.config.opportunity_id).latest_run_id = item.run_id;
        updateOpportunity(view, item, event.recorded_at);
      }
      view.runs.set(item.run_id, item);
      view.stageFailures.set(item.run_id, {});
      view.results.set(item.run_id, {});
      break;
    }
    case 'StageRetryRequested': {
      const { stage_id } = eventPayloads.StageRetryRequested.parse(event.payload);
      const item = run();
      item.state = stage_id;
      item.failure = null;
      delete mustGet(view.stageFailures, item.run_id)[stage_id];
      item.stages[stage_id] = 'running';
      if (stage_id === 'surfing') item.surf_result = null;
      item.research = projectResearch(item, mustGet(view.results, event.stream_id));
      updateOpportunity(view, item, event.recorded_at);
      break;
    }
    case 'StageChanged': {
      const change = eventPayloads.StageChanged.parse(event.payload);
      const item = run();
      item.state = change.state;
      item.stages[change.stage_id] = change.status;
      if (change.state === 'failed' && change.status === 'failed')
        item.failure = mustGet(view.stageFailures, item.run_id)[change.stage_id] ?? null;
      if (change.stage_id === 'blind-review' && item.research && !item.research.review)
        item.research.review_status = change.status === 'failed' ? 'failed' : 'pending';
      if (change.stage_id === 'launch-research' && change.status === 'blocked')
        item.research = projectResearch(item, mustGet(view.results, event.stream_id));
      if (change.surf_result) item.surf_result = change.surf_result;
      updateOpportunity(view, item, event.recorded_at);
      break;
    }
    case 'RunCancelled': {
      const cancellation = eventPayloads.RunCancelled.parse(event.payload);
      const item = run();
      item.state = 'cancelled';
      if (cancellation.coverage) item.coverage = cancellation.coverage;
      if (!item.surf_result)
        item.surf_result = {
          outcome: 'cancelled',
          coverage_met: cancellation.coverage_met ?? false,
        };
      for (const stage of Object.keys(item.stages) as (keyof Run['stages'])[]) {
        if (['pending', 'running', 'blocked', 'paused', 'unknown'].includes(item.stages[stage]))
          item.stages[stage] = 'cancelled';
      }
      for (const worker of item.workers)
        if (worker.status !== 'completed') worker.status = 'cancelled';
      updateOpportunity(view, item, event.recorded_at);
      break;
    }
    case 'RulesPinned': {
      const results = mustGet(view.results, event.stream_id);
      if (results.pin) throw new Error('Rules already pinned');
      results.pin = eventPayloads.RulesPinned.parse(event.payload);
      break;
    }
    case 'ReviewRevealed': {
      eventPayloads.ReviewRevealed.parse(event.payload);
      const r = mustGet(view.results, event.stream_id);
      r.revealed = true;
      run().research = projectResearch(run(), r);
      break;
    }
    case 'OutputValidated': {
      const result = eventPayloads.OutputValidated.parse(event.payload);
      const lines = result.checks.filter((c) => !c.passed).flatMap((c) => c.detail.split('\n'));
      if (lines.length)
        view.validationFailures.set(result.attempt_id, lines.slice(0, 3).join('\n').slice(0, 4096));
      break;
    }
    case 'EvidenceSnapshotFrozen': {
      const snap = eventPayloads.EvidenceSnapshotFrozen.parse(event.payload);
      mustGet(view.results, event.stream_id).snapshot = {
        id: snap.evidence_snapshot_id,
        at: event.recorded_at,
      };
      view.frozenInputs.set(event.stream_id, snap);
      break;
    }
    case 'AttemptStarted':
    case 'LeaseGranted': {
      const lease =
        event.event_type === 'AttemptStarted'
          ? eventPayloads.AttemptStarted.parse(event.payload).binding
          : eventPayloads.LeaseGranted.parse(event.payload);
      if (lease.run_id !== run().run_id) throw new Error('Lease stream mismatch');
      const prior = view.leases.get(workerKey(lease));
      if (prior && prior.lease_generation >= lease.lease_generation)
        throw new Error('Non-increasing lease generation');
      view.leases.set(workerKey(lease), lease);
      if (event.event_type === 'AttemptStarted') {
        const plan = eventPayloads.AttemptStarted.parse(event.payload);
        if (lease.variant === 'd2') {
          if (plan.economics_recalculation) view.recalculationReads.add(lease.attempt_id);
          const version = plan.parameter_version ?? null;
          if (version) operatingParameters(view, run().config.opportunity_id!, version);
          const history =
            view.economicsAttempts.get(event.stream_id) ?? new Map<string, EconomicsHistoryEntry>();
          history.set(lease.attempt_id, {
            attempt_id: lease.attempt_id,
            version,
            started_at: event.recorded_at,
            finished_at: null,
            failure_kind: null,
            outcome: 'running',
            output: null,
            metrics: [],
          });
          view.economicsAttempts.set(event.stream_id, history);
        }
        const frozen = view.frozenInputs.get(event.stream_id);
        view.reviewModes.set(lease.attempt_id, plan.review_mode ?? 'ordinary');
        const launchIds =
          lease.role === 'researcher'
            ? scopedLaunchIds(
                mustGet(view.results, event.stream_id),
                lease.variant,
                run().evidence.map((e) => e.evidence_id),
              )
            : null;
        const permitted =
          lease.role === 'surfer' && plan.evidence_snapshot_id === null
            ? plan.evidence_ids
            : frozen && plan.evidence_snapshot_id === frozen.evidence_snapshot_id
              ? plan.evidence_ids.filter((id) => (launchIds ?? frozen.evidence_ids).includes(id))
              : [];
        view.evidenceScopes.set(lease.attempt_id, new Set(permitted));
        view.attemptBindings.set(lease.attempt_id, lease);
        const worker = run().workers.find(
          (item) => item.worker_id === lease.worker_id && lease.role === 'surfer',
        );
        if (worker) {
          worker.status = 'running';
          worker.round = plan.round;
        }
      }
      break;
    }
    case 'AttemptCancelRequested':
    case 'AttemptForceRequested':
      view.recalculationReads.delete(
        eventPayloads[event.event_type].parse(event.payload).attempt_id,
      );
      break;
    case 'AttemptUnknown':
    case 'AttemptSettled': {
      const settlement =
        event.event_type === 'AttemptSettled'
          ? readSettlement(event.event_version, event.payload)
          : null;
      const update = settlement ?? eventPayloads.AttemptUnknown.parse(event.payload);
      view.recalculationReads.delete(update.attempt_id);
      const binding = mustGet(view.attemptBindings, update.attempt_id);
      const economics = view.economicsAttempts.get(event.stream_id)?.get(binding.attempt_id);
      if (economics) {
        economics.outcome = settlement?.outcome ?? 'unknown';
        economics.finished_at = settlement ? event.recorded_at : null;
      }
      if (settlement) {
        const validation = view.validationFailures.get(binding.attempt_id);
        view.validationFailures.delete(binding.attempt_id);
        if (settlement.outcome !== 'completed') {
          const fallback =
            settlement.outcome === 'limited'
              ? 'quota'
              : settlement.outcome === 'policy_violation'
                ? 'policy_violation'
                : 'backend';
          const reason = validation
            ? { kind: 'invalid_output' as const, detail: validation }
            : (settlement.failure ??
              ({ kind: fallback, detail: failureDetails[fallback] } as const));
          if (
            economics &&
            (validation ||
              settlement.failure ||
              ['failed', 'policy_violation', 'limited', 'invalid'].includes(settlement.outcome))
          )
            economics.failure_kind = reason.kind;
          const { stage_id, role, variant } = binding;
          mustGet(view.stageFailures, binding.run_id)[stage_id] = {
            stage_id,
            role,
            ...(variant && { variant }),
            ...reason,
            at: event.recorded_at,
          };
        }
      }
      if (settlement?.artifact && settlement.outcome === 'completed') {
        const a = settlement.artifact;
        if (a.role !== binding.role || (a.role === 'researcher' && a.variant !== binding.variant))
          throw new Error('Settlement role mismatch');
        const r = mustGet(view.results, event.stream_id);
        if (economics && a.role === 'researcher' && a.variant === 'd2') {
          r.chainEconomics =
            !!economics.version &&
            !!operatingParameters(view, run().config.opportunity_id!, economics.version).params
              .length;
          economics.output = a.output;
          economics.metrics = computeMetrics(a.output, r.chainEconomics);
        }
        register(
          r,
          a,
          event.event_id,
          event.recorded_at,
          view.reviewModes.get(binding.attempt_id) ?? 'ordinary',
          binding.attempt_id,
        );
        run().research = projectResearch(run(), r);
      }
      const worker = run().workers.find(
        (item) => item.worker_id === binding.worker_id && binding.role === 'surfer',
      );
      if (worker && run().state !== 'cancelled') {
        worker.status =
          event.event_type === 'AttemptUnknown' ? 'unknown' : workerStatus[settlement!.outcome];
      }
      break;
    }
    case 'RoundEvaluated': {
      const evaluation = eventPayloads.RoundEvaluated.parse(event.payload);
      run().coverage = evaluation.coverage;
      break;
    }
    case 'RunSuspended':
    case 'RunContinued': {
      run().state =
        event.event_type === 'RunSuspended'
          ? 'paused'
          : eventPayloads.RunContinued.parse(event.payload).state;
      updateOpportunity(view, run(), event.recorded_at);
      break;
    }
    case 'SurfProgress': {
      const progress = eventPayloads.SurfProgress.parse(event.payload);
      const item = run();
      const worker = item.workers.find((worker) => worker.worker_id === progress.worker_id);
      if (!worker) throw new Error('Unknown worker');
      item.coverage = progress.coverage;
      item.elapsed_seconds = progress.elapsed_seconds;
      Object.assign(worker, {
        round: progress.round,
        coverage: progress.worker_coverage,
        new_qualified: progress.new_qualified,
      });
      break;
    }
    case 'EvidenceSubmitted': {
      const obs = observation(event);
      const item = run();
      if (obs.program.run_id !== item.run_id) throw new Error('Evidence stream mismatch');
      view.evidence.set(obs.program.evidence_id, obs);
      item.evidence.push(evidenceListRow(obs));
      item.workers
        .find((worker) => worker.worker_id === obs.program.worker_id)
        ?.evidence_ids.push(event.event_id);
      break;
    }
    case 'GapReported': {
      const { binding, submission } = eventPayloads.GapReported.parse(event.payload);
      const r = mustGet(view.results, event.stream_id);
      (r.gapSources ??= new Map()).set(run().gaps.length, {
        attempt_id: binding.attempt_id,
        evidence_refs: submission.evidence_refs,
      });
      run().gaps.push({
        description: submission.message,
        worker_id: binding.worker_id,
        next_action: submission.next_action,
      });
      break;
    }
    case 'FinishRequested':
      eventPayloads.FinishRequested.parse(event.payload);
      break;
    case 'TaskOpened': {
      const task = eventPayloads.TaskOpened.parse(event.payload);
      if (task.run_id !== run().run_id) throw new Error('Task stream mismatch');
      view.tasks.set(task.task_id, task);
      break;
    }
    case 'MaterialSubmitted': {
      const input = eventPayloads.MaterialSubmitted.parse(event.payload);
      const task = mustGet(view.tasks, input.task_id);
      if (task.run_id !== run().run_id) throw new Error('Material stream mismatch');
      task.status = 'submitted';
      view.materials.set(event.event_id, input);
      break;
    }
    case 'DecisionRecorded': {
      const decision = eventPayloads.DecisionRecorded.parse(event.payload);
      const opportunity = mustGet(view.opportunities, decision.opportunity_id);
      const list = view.decisions.get(decision.opportunity_id) ?? [];
      list.push({ ...decision, event_id: event.event_id, recorded_at: event.recorded_at });
      view.decisions.set(decision.opportunity_id, list);
      opportunity.status = decisionLabels[decision.action].status;
      opportunity.updated_at = event.recorded_at;
      const latest = opportunity.latest_run_id && view.runs.get(opportunity.latest_run_id);
      if (latest && latest.state === 'awaiting-decision') {
        latest.stages['awaiting-decision'] = 'completed';
        latest.state = 'completed';
      }
      break;
    }
  }
  if (view.runs.has(event.stream_id))
    run().logs.push({ at: event.recorded_at, message: event.event_type });
  return view;
}
