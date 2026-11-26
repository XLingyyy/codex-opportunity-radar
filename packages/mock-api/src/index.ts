import {
  newRun,
  decisionSchema,
  materialSchema,
  runConfigSchema,
  type Envelope,
  type EventName,
  type RadarApi,
} from '@radar/contracts';
import { emptyProjection, mustGet, project } from '@radar/core/projection';
import {
  capability,
  fixtureEvents,
  makeEvent,
  playbackProposal,
  playbackRunId,
} from './fixtures.js';
export { defaultConfig, fixtureEvents, playbackRunId, workbenchRunId } from './fixtures.js';

export function createMockApi(intervalMs = 1000): RadarApi {
  const events = fixtureEvents();
  const view = events.reduce(project, emptyProjection());
  const listeners = new Map<string, Set<(e: Envelope) => void>>();
  const getRun = (id: string) => mustGet(view.runs, id);
  let seq = events.length;
  let step = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  function stop() {
    clearInterval(timer);
    timer = undefined;
  }
  function emit(stream: string, type: EventName, payload: unknown) {
    const event = makeEvent(seq + 1, stream, type, payload, new Date().toISOString());
    project(view, event);
    seq++;
    for (const listener of [...(listeners.get(stream) ?? [])]) listener(structuredClone(event));
    return event;
  }
  function tick() {
    const run = getRun(playbackRunId);
    const binding = {
      workspace_id: 'synthetic',
      run_id: run.run_id,
      stage_id: 'surfing',
      role: 'surfer',
      worker_id: 'A',
      attempt_id: 'demo',
      lease_generation: 1,
    };
    switch (step++) {
      case 0:
        emit(run.run_id, 'SurfProgress', {
          coverage: { sources: 5, channels: 2, buyers: 0, counterevidence: 1 },
          elapsed_seconds: 1140,
          worker_id: 'A',
          round: 2,
          worker_coverage: { sources: 3, channels: 1, buyers: 0, counterevidence: 0 },
          new_qualified: 3,
        });
        break;
      case 1:
        emit(run.run_id, 'EvidenceSubmitted', {
          binding,
          model_proposal: playbackProposal,
          received_at: new Date().toISOString(),
        });
        break;
      case 2:
        emit(run.run_id, 'StageChanged', {
          state: 'surfing',
          stage_id: 'surfing',
          status: 'completed',
          surf_result: { outcome: 'exhausted', coverage_met: false },
        });
        break;
      case 3:
        stop();
        emit(run.run_id, 'StageChanged', {
          state: 'roundtable',
          stage_id: 'roundtable',
          status: 'running',
        });
        break;
    }
  }
  return {
    async listOpportunities() {
      return structuredClone([...view.opportunities.values()]);
    },
    async getOpportunity(id) {
      const opportunity = view.opportunities.get(id);
      if (!opportunity) return null;
      const runs = [...view.runs.values()]
        .filter((run) => run.config.mode === 'deep_dive' && run.config.opportunity_id === id)
        .reverse();
      return structuredClone({ opportunity, runs, decisions: view.decisions.get(id) ?? [] });
    },
    async getRun(id) {
      return structuredClone(view.runs.get(id) ?? null);
    },
    async createRun(input) {
      const config = runConfigSchema.parse(input);
      if (config.mode === 'deep_dive') mustGet(view.opportunities, config.opportunity_id);
      const run = newRun(crypto.randomUUID(), config, new Date().toISOString());
      emit(run.run_id, 'RunCreated', run);
      return structuredClone(getRun(run.run_id));
    },
    async cancelRun(id) {
      const run = getRun(id);
      if (id === playbackRunId) stop();
      if (run.state !== 'cancelled') emit(id, 'RunCancelled', { reason: '用户取消' });
      return structuredClone(run);
    },
    subscribeRun(id, listener) {
      const run = getRun(id);
      const group = listeners.get(id) ?? new Set();
      // Independent subscriptions, even when the callback function is reused.
      const wrapped = (event: Envelope) => listener(event);
      group.add(wrapped);
      listeners.set(id, group);
      if (id === playbackRunId && run.state !== 'cancelled' && step < 4 && !timer)
        timer = setInterval(tick, intervalMs);
      return () => {
        group.delete(wrapped);
        if (group.size === 0 && listeners.get(id) === group) {
          listeners.delete(id);
          if (id === playbackRunId) stop();
        }
      };
    },
    async listManualTasks(id) {
      const byTask = new Map(
        [...view.materials.values()].map((material) => [material.task_id, material]),
      );
      const tasks = [...view.tasks.values()].filter((task) => !id || task.run_id === id);
      return structuredClone(
        tasks.map((task) => ({
          ...task,
          material: byTask.get(task.task_id) ?? null,
          confirmation: byTask.has(task.task_id) ? ('human_confirmed' as const) : null,
        })),
      );
    },
    async submitMaterial(input) {
      const material = materialSchema.parse(input);
      const task = mustGet(view.tasks, material.task_id);
      if (task.status !== 'pending') throw new Error('Task already submitted');
      const event = emit(task.run_id, 'MaterialSubmitted', material);
      return { material_id: event.event_id, confirmation: 'human_confirmed' };
    },
    async getCapabilityReport() {
      return capability();
    },
    async recordDecision(input) {
      const decision = decisionSchema.parse(input);
      const opportunity = mustGet(view.opportunities, decision.opportunity_id);
      return {
        event_id: emit(
          opportunity.latest_run_id ?? opportunity.opportunity_id,
          'DecisionRecorded',
          decision,
        ).event_id,
      };
    },
  };
}
