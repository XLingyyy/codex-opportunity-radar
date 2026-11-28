import data from '../../../fixtures/workbench.json' with { type: 'json' };
import {
  capabilitySchema,
  eventPayloads,
  currentEventVersion,
  runConfigSchema,
  newRun,
  type Envelope,
  type EventName,
} from '@radar/contracts';

export const playbackRunId = data.playback_run_id;
export const workbenchRunId = data.workbench_run_id;
export const defaultConfig = () => runConfigSchema.parse(data.config);
export const capability = () => capabilitySchema.parse(data.capability);
export const playbackProposal = data.playback_proposal;
export function makeEvent(
  seq: number,
  stream_id: string,
  name: EventName,
  data: unknown,
  recorded_at: string,
  event_id: string = crypto.randomUUID(),
): Envelope {
  return {
    event_id,
    stream_id,
    seq,
    event_type: name,
    event_version: currentEventVersion(name),
    recorded_at,
    causation_id: null,
    idempotency_key: 'mock/' + event_id,
    payload: eventPayloads[name].parse(data),
  };
}

export function fixtureEvents(): Envelope[] {
  const events: Envelope[] = [];
  const add = (stream: string, name: EventName, payload: unknown, at: string) => {
    const seq = events.length + 1;
    events.push(
      makeEvent(
        seq,
        stream,
        name,
        payload,
        at,
        '20000000-0000-4000-8000-' + String(seq).padStart(12, '0'),
      ),
    );
  };
  for (const opportunity of data.opportunities)
    add(opportunity.opportunity_id, 'OpportunityRegistered', opportunity, opportunity.updated_at);
  for (const row of data.other_runs) {
    const config = runConfigSchema.parse({ ...data.config, opportunity_id: row.opportunity_id });
    const run = newRun(row.run_id, config, row.started_at);
    add(
      run.run_id,
      'RunCreated',
      {
        ...run,
        state: row.state,
        stages: { ...run.stages, ...row.stages },
        surf_result: row.surf_result,
      },
      row.started_at,
    );
  }
  const early = newRun(playbackRunId, defaultConfig(), '2026-11-26T13:00:00+08:00');
  const workerRefs = new Set(data.workers.flatMap((worker) => worker.evidence_ids));
  add(
    playbackRunId,
    'RunCreated',
    {
      ...early,
      state: 'surfing',
      stages: { ...early.stages, surfing: 'running' },
      workers: data.workers,
      gaps: data.gaps,
      evidence: data.evidence
        .filter((evidence) => workerRefs.has(evidence.evidence_id))
        .map((evidence) =>
          evidence.evidence_id === 'E-12'
            ? {
                ...evidence,
                assessment: {
                  ...evidence.assessment,
                  capture_status: 'pending',
                  quote_match_status: 'pending',
                },
              }
            : evidence,
        ),
      elapsed_seconds: 1122,
      coverage: { sources: 4, channels: 2, buyers: 0, counterevidence: 1 },
    },
    early.started_at,
  );
  const current = newRun(workbenchRunId, defaultConfig(), '2026-11-26T14:02:00+08:00');
  add(
    workbenchRunId,
    'RunCreated',
    {
      ...current,
      state: 'digesting',
      elapsed_seconds: 1840,
      stages: {
        ...current.stages,
        surfing: 'completed',
        roundtable: 'completed',
        'blind-review': 'completed',
        digesting: 'running',
      },
      workers: data.workers.map((worker) => ({
        ...worker,
        status: worker.status === 'running' ? 'completed' : worker.status,
      })),
      evidence: data.evidence,
      research: data.research,
      gaps: data.gaps,
      surf_result: { outcome: 'covered', coverage_met: true },
      coverage: { sources: 7, channels: 3, buyers: 1, counterevidence: 2 },
      logs: [
        { at: data.research.frozen_at, message: '冻结证据快照 SNAP-v1' },
        { at: data.research.review.submitted_at, message: '盲审意见已提交，开始整理' },
      ],
    },
    data.research.review.submitted_at,
  );
  for (const task of data.tasks)
    add(workbenchRunId, 'TaskOpened', task, data.research.review.submitted_at);
  add(workbenchRunId, 'MaterialSubmitted', data.material, data.research.review.submitted_at);
  return events;
}
