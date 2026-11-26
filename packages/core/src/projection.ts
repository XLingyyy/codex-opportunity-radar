import { addressedProposal, assessmentSchema, eventPayloads, type Binding, type Decision, type Envelope,
  type EventName, type ManualMaterial, type ManualTask, type Opportunity, type Run, type SourceObservation } from '@radar/contracts';

export function emptyProjection() {
  return {
    opportunities: new Map<string, Opportunity>(), runs: new Map<string, Run>(),
    evidence: new Map<string, SourceObservation>(), leases: new Map<string, Binding>(),
    tasks: new Map<string, ManualTask>(), materials: new Map<string, ManualMaterial>(),
    decisions: new Map<string, Decision[]>(),
  };
}
export type Projection = ReturnType<typeof emptyProjection>;
export function workerKey(b: Binding) { return JSON.stringify([b.workspace_id, b.run_id, b.role, b.worker_id]); }
export function mustGet<T>(map: Map<string,T>, id: string): T {
  const result = map.get(id);
  if (!result) throw new Error('Missing reference: ' + id);
  return result;
}
export function observation(event: Envelope): SourceObservation {
  const {model_proposal, binding, received_at} = addressedProposal.parse(event.payload);
  return {model_proposal, program: {...binding, received_at, evidence_id: event.event_id, submission_id: event.event_id,
    committed_at: event.recorded_at, commit_seq: event.seq, observed_at: null, published_at: null,
    capture_id: null, captured_content: null, confirmed_source_url: null, content_hash: null, redaction_status: 'unknown'}};
}
const stageLabels: Record<Run['state'],string> = {
  planned:'已计划', surfing:'冲浪中', roundtable:'圆桌中', 'blind-review':'盲审中', digesting:'整理中',
  'launch-research':'落地调查中','awaiting-decision':'待决策', paused:'已暂停', failed:'失败', cancelled:'已取消', unknown:'未知', completed:'已完成',
};
function updateOpportunity(view: Projection, run: Run, at: string) {
  if (run.config.mode !== 'deep_dive') return;
  const opportunity = mustGet(view.opportunities,run.config.opportunity_id);
  if (opportunity.latest_run_id === run.run_id) {
    opportunity.status = run.stages['launch-research'] === 'skipped' && run.surf_result?.coverage_met === false
      ? '证据不足' : stageLabels[run.state];
    opportunity.updated_at = at;
  }
}
// The reducer owns its accumulator. Build a new one for each replay.
export function project(view: Projection, e: Envelope): Projection {
  if (e.event_version !== 1 || !Object.hasOwn(eventPayloads, e.event_type)) throw new Error('Unsupported event/version: ' + e.event_type);
  const run = () => mustGet(view.runs,e.stream_id);
  switch (e.event_type as EventName) {
    case 'OpportunityRegistered': {
      const item = eventPayloads.OpportunityRegistered.parse(e.payload);
      if (view.opportunities.has(item.opportunity_id) || [...view.opportunities.values()].some(o => o.short_code === item.short_code)) throw new Error('Duplicate opportunity identity');
      view.opportunities.set(item.opportunity_id,item);
      break;
    }
    case 'RunCreated': {
      const item = eventPayloads.RunCreated.parse(e.payload);
      if (item.run_id !== e.stream_id || view.runs.has(item.run_id)) throw new Error('Invalid run identity');
      if (item.config.mode === 'deep_dive') {
        mustGet(view.opportunities,item.config.opportunity_id).latest_run_id = item.run_id;
        updateOpportunity(view,item,e.recorded_at);
      }
      view.runs.set(item.run_id,item);
      break;
    }
    case 'StageChanged': {
      const change = eventPayloads.StageChanged.parse(e.payload);
      const item = run();
      item.state = change.state;
      item.stages[change.stage_id] = change.status;
      if (change.surf_result) item.surf_result = change.surf_result;
      updateOpportunity(view,item,e.recorded_at);
      break;
    }
    case 'RunCancelled': {
      eventPayloads.RunCancelled.parse(e.payload);
      const item = run();
      item.state = 'cancelled';
      if (!item.surf_result) item.surf_result = {outcome:'cancelled',coverage_met:false};
      for (const stage of Object.keys(item.stages) as (keyof Run['stages'])[]) {
        if (['pending','running','blocked','paused','unknown'].includes(item.stages[stage])) item.stages[stage] = 'cancelled';
      }
      for (const worker of item.workers) if (worker.status !== 'completed') worker.status = 'cancelled';
      updateOpportunity(view,item,e.recorded_at);
      break;
    }
    case 'LeaseGranted': {
      const lease = eventPayloads.LeaseGranted.parse(e.payload);
      if (lease.run_id !== run().run_id) throw new Error('Lease stream mismatch');
      const prior = view.leases.get(workerKey(lease));
      if (prior && prior.lease_generation >= lease.lease_generation) throw new Error('Non-increasing lease generation');
      view.leases.set(workerKey(lease),lease);
      break;
    }
    case 'SurfProgress': {
      const p = eventPayloads.SurfProgress.parse(e.payload);
      const item = run();
      const worker = item.workers.find(w => w.worker_id === p.worker_id);
      if (!worker) throw new Error('Unknown worker');
      item.coverage = p.coverage;
      item.elapsed_seconds = p.elapsed_seconds;
      Object.assign(worker,{round:p.round,coverage:p.worker_coverage,new_qualified:p.new_qualified});
      break;
    }
    case 'EvidenceSubmitted': {
      const obs = observation(e);
      const item = run();
      if (obs.program.run_id !== item.run_id) throw new Error('Evidence stream mismatch');
      view.evidence.set(obs.program.evidence_id,obs);
      item.evidence.push({evidence_id:e.event_id,title:obs.model_proposal.excerpt.slice(0,512),
        domain:new URL(obs.model_proposal.source_url).hostname,
        assessment:assessmentSchema.parse({evidence_id:e.event_id,verifier_version:'intake-v1',taxonomy_version:'v1',snapshot_id:null,
          basis_refs:[],schema_status:'passed',capture_status:'pending',quote_match_status:'pending',semantic_status:'pending',provenance_status:'pending'})});
      item.workers.find(w => w.worker_id === obs.program.worker_id)?.evidence_ids.push(e.event_id);
      break;
    }
    case 'GapReported': {
      const {binding,submission} = eventPayloads.GapReported.parse(e.payload);
      run().gaps.push({description:submission.message,worker_id:binding.worker_id,next_action:submission.next_action});
      break;
    }
    case 'FinishRequested': eventPayloads.FinishRequested.parse(e.payload); break;
    case 'TaskOpened': {
      const task = eventPayloads.TaskOpened.parse(e.payload);
      if (task.run_id !== run().run_id) throw new Error('Task stream mismatch');
      view.tasks.set(task.task_id,task);
      break;
    }
    case 'MaterialSubmitted': {
      const input = eventPayloads.MaterialSubmitted.parse(e.payload);
      const task = mustGet(view.tasks,input.task_id);
      if (task.run_id !== run().run_id) throw new Error('Material stream mismatch');
      task.status = 'submitted';
      view.materials.set(e.event_id,input);
      break;
    }
    case 'DecisionRecorded': {
      const decision = eventPayloads.DecisionRecorded.parse(e.payload);
      mustGet(view.opportunities,decision.opportunity_id);
      const list = view.decisions.get(decision.opportunity_id) ?? [];
      list.push(decision);
      view.decisions.set(decision.opportunity_id,list);
      break;
    }
  }
  if (view.runs.has(e.stream_id)) run().logs.push({at:e.recorded_at,message:e.event_type});
  return view;
}
