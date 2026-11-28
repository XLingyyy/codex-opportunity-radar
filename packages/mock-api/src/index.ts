import relayTemplate from '@radar/core/prompts/relay-v1.json' with { type: 'json' };
import { seedRelaySource, startMockRelay, finishMockRelay, relaySourceRunId } from './relay.js';
export { relaySourceRunId, relayExampleRunId } from './relay.js';
import {
  parameterSnapshotSchema,
  externalUrlSchema,
  type WorkspaceInfo,
  decisionSchema,
  materialSchema,
  marketPreferenceSchema,
  type Envelope,
  type EventName,
  type RadarApi,
  type RunConfig,
} from '@radar/contracts';
import {
  emptyProjection,
  RelayIntake,
  listRelayRequests,
  type Projection,
  operatingParameters,
  checkParameterVersion,
  recalculationParameters,
  economicsHistory,
  decisionError,
  mustGet,
  project,
  opportunityDetail,
  manualTasks,
  scheduledRun,
  prepareRun,
} from '@radar/core/projection';
import {
  capability,
  fixtureEvents,
  makeEvent,
  playbackProposal,
  playbackRunId,
} from './fixtures.js';
import { simulateEconomics, seedResearch, currentPin } from './economics.js';
import { seedDeliveryOpportunity, seedTrendOpportunity } from './trends.js';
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
    relay = makeIntake();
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
    return emitTo(view, stream, type, payload);
  }
  function emitTo(target: Projection, stream: string, type: EventName, payload: unknown) {
    const event = makeEvent(seq + 1, stream, type, payload, new Date().toISOString());
    project(target, event);
    seq++;
    if (target === view)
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
  function schedule(input: RunConfig | { runId: string; index: number }) {
    const { config, opportunity } = prepareRun(view, input);
    const run = scheduledRun(view, config, opportunity);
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
  function makeIntake(example = false) {
    return new RelayIntake(
      () => view,
      (r) => emit(r.request_id, 'RelayRequested', r),
      (batch) => {
        const target = view;
        const run = startMockRelay(target, batch, current.workspace_id, emit, example);
        const finish = () => finishMockRelay(target, run, (...args) => emitTo(target, ...args));
        if (example) finish();
        else setTimeout(finish, intervalMs);
        return run;
      },
      () => relayTemplate,
    );
  }
  let relay = makeIntake();
  seedResearch(emit, getRun('RUN-0409'), 'legacy');
  seedResearch(emit, getRun('RUN-0410'), 'current');
  seedTrendOpportunity(emit, getRun);
  seedDeliveryOpportunity(emit, getRun);
  seedRelaySource(emit, getRun);
  const seed = makeIntake(true);
  const example = seed.generate(relaySourceRunId);
  const preview = seed.preview(
    example.request_id,
    JSON.stringify({
      format_version: 1,
      request_id: example.request_id,
      answers: example.questions.map((q) =>
        q.origin !== 'reported_gap' || !q.return_fields.includes('platform_counter')
          ? {
              question_id: q.question_id,
              status: 'not_found',
              reason: '合成案例没有第二处可见记录',
            }
          : {
              question_id: q.question_id,
              status: 'found',
              observations: [
                {
                  source_url: 'https://example.org/organizer',
                  excerpt: '83 人付款',
                  locator: '商品标题下方',
                  proposed_type: 'platform_sales',
                  platform_counter: { kind: 'payers', display: '83 人付款' },
                  source_channel: 'marketplace',
                  observed_at: '2026-11-28T08:15:00Z',
                  published_at: null,
                },
              ],
            },
      ),
    }),
  );
  if (!preview.ok) throw new Error('Invalid relay fixture');
  const child = seed.confirm(example.request_id, preview.preview_id, [
    preview.observations[0]!.row_id,
  ]);
  relay.generate(child.run_id);
  return {
    async generateRelayRequest(id) {
      return relay.generate(id);
    },
    async listRelayRequests(scope) {
      return structuredClone(listRelayRequests(view, scope));
    },
    async previewRelayImport(id, json) {
      return relay.preview(id, json);
    },
    async confirmRelayImport(id, previewId, selected) {
      return relay.confirm(id, previewId, selected);
    },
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
      const parameters = recalculationParameters(view, run, version);
      return simulateEconomics(emit, run, parameters, economicsHistory(view, id).length + 1);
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
      return schedule({ runId, index });
    },
    async createRun(input) {
      return schedule(input);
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
