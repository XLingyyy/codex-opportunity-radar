import {
  newRun,
  parameterSnapshotSchema,
  externalUrlSchema,
  type WorkspaceInfo,
  decisionSchema,
  materialSchema,
  marketPreferenceSchema,
  runConfigSchema,
  type Envelope,
  type EventName,
  type RadarApi,
  type RunConfig,
  type Opportunity,
} from '@radar/contracts';
import {
  emptyProjection,
  operatingParameters,
  checkParameterVersion,
  requireLegacyEconomics,
  economicsHistory,
  decisionError,
  mustGet,
  project,
  opportunityDetail,
  manualTasks,
  discoveryOpportunity,
  variantRun,
} from '@radar/core/projection';
import {
  capability,
  fixtureEvents,
  makeEvent,
  playbackProposal,
  playbackRunId,
} from './fixtures.js';
import { simulateEconomics, seedResearch, currentPin } from './economics.js';
import { seedTrendOpportunity } from './trends.js';
export { defaultConfig, fixtureEvents, playbackRunId, workbenchRunId } from './fixtures.js';

export function createMockApi(intervalMs = 1000): RadarApi {
  const events = fixtureEvents();
  let view = events.reduce(project, emptyProjection());
  const listeners = new Map<string, Set<(e: Envelope) => void>>();
  const getRun = (id: string) => mustGet(view.runs, id);
  let current: WorkspaceInfo = {
    workspace_id: 'synthetic',
    name: '演示工作区',
    display_path: '~/演示工作区',
    last_opened_at: new Date().toISOString(),
  };
  let recent = [current];
  const views = new Map([[current.workspace_id, view]]);
  function select(item: WorkspaceInfo) {
    stop();
    listeners.clear();
    current = { ...item, last_opened_at: new Date().toISOString() };
    view = views.get(item.workspace_id)!;
    recent = [current, ...recent.filter((x) => x.workspace_id !== item.workspace_id)].slice(0, 10);
    return { ...current };
  }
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
  function schedule(config: RunConfig, opportunity?: Opportunity) {
    if (config.market === undefined) config.market = view.marketPreference;
    const run = newRun(crypto.randomUUID(), config, new Date().toISOString());
    emit(run.run_id, 'RunScheduled', {
      ...(opportunity && { new_opportunity: opportunity }),
      initial_rules: currentPin,
      workspace_id: current.workspace_id,
      run,
      tick: 0,
      active_ms: config.max_minutes * 60000,
      deadline_ms: config.max_minutes * 60000,
      grace_ms: 5000,
    });
    emit(run.run_id, 'RulesPinned', currentPin);
    return structuredClone(getRun(run.run_id));
  }
  seedResearch(emit, getRun('RUN-0409'), 'legacy');
  seedResearch(emit, getRun('RUN-0410'), 'current');
  seedTrendOpportunity(emit, getRun);
  return {
    async getOperatingParameters(id, version) {
      return structuredClone(operatingParameters(view, id, version));
    },
    async saveOperatingParameters(id, snapshot) {
      const parsed = parameterSnapshotSchema.safeParse(snapshot);
      if (!parsed.success) throw new Error('参数无效');
      const { version, ...set } = parsed.data;
      checkParameterVersion(view, id, version);
      emit(id, 'OperatingParametersSaved', set);
      return structuredClone(operatingParameters(view, id));
    },
    async getEconomicsHistory(id) {
      return structuredClone(economicsHistory(view, id));
    },
    async recalculateEconomics(id, version) {
      const run = getRun(id);
      requireLegacyEconomics(view, id);
      if (
        !run.config.opportunity_id ||
        !['awaiting-decision', 'completed'].includes(run.state) ||
        run.research?.card?.launch?.d1.status !== 'completed'
      )
        throw new Error('运行需已到达待决策阶段且已完成公开调研');
      checkParameterVersion(view, run.config.opportunity_id, version);
      return simulateEconomics(
        emit,
        run,
        operatingParameters(view, run.config.opportunity_id),
        economicsHistory(view, id).length + 1,
      );
    },
    async getWorkspace() {
      return { ...current };
    },
    async getMarketPreference() {
      return structuredClone(view.marketPreference);
    },
    async setMarketPreference(input) {
      const preference = marketPreferenceSchema.nullable().parse(input);
      emit('workspace', 'MarketPreferenceSet', { preference });
      return preference;
    },
    async listRecentWorkspaces() {
      return structuredClone(recent);
    },
    async openWorkspace(input) {
      const item =
        input.kind === 'dialog'
          ? current
          : recent.find((x) => x.workspace_id === input.workspace_id);
      return item ? select(item) : null;
    },
    async createWorkspace() {
      const item = {
        ...current,
        workspace_id: crypto.randomUUID(),
        name: '新工作区',
        display_path: '~/新工作区',
      };
      views.set(item.workspace_id, emptyProjection());
      return select(item);
    },
    async forgetRecentWorkspace(id) {
      recent = recent.filter((x) => x.workspace_id !== id);
    },
    async runCapabilityCheck() {
      return { ...capability(), checked_at: new Date().toISOString() };
    },
    async openExternal(url) {
      externalUrlSchema.parse(url);
    },
    async listOpportunities() {
      return structuredClone([...view.opportunities.values()]);
    },
    async getOpportunity(id) {
      return structuredClone(opportunityDetail(view, id));
    },
    async getRun(id) {
      return structuredClone(view.runs.get(id) ?? null);
    },
    async createVariantRun(runId, index) {
      const { config, opportunity } = variantRun(view, runId, index);
      return schedule(config, opportunity);
    },
    async createRun(input) {
      const config = runConfigSchema.parse(input);
      if (config.mode === 'deep_dive') {
        mustGet(view.opportunities, config.opportunity_id);
        return schedule(config);
      }
      const opportunity = discoveryOpportunity(view, config.topic);
      return schedule({ ...config, opportunity_id: opportunity.opportunity_id }, opportunity);
    },
    async retryStage(id) {
      getRun(id);
      // Mock playback has no worker attempts or exhausted validation retries.
      throw new Error('没有可重试的失败阶段');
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
      return structuredClone(manualTasks(view, id));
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
      const error = decisionError(view, opportunity, decision.action);
      if (error) throw new Error(error);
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
