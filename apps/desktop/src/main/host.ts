import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  backendFailureKind,
  capabilityEnabled,
  decisionSchema,
  eventSchema,
  externalUrlSchema,
  id as idSchema,
  materialSchema,
  marketPreferenceSchema,
  type CapabilityReport,
  type Decision,
  type Envelope,
  type FailureKind,
  type ManualMaterial,
  type MarketPreference,
  type ParameterSnapshot,
  parameterSnapshotSchema,
  type RadarApi,
  type RunConfig,
  type RelayScope,
} from '@radar/contracts';
import { BackendError, CodexWorkerLauncher, type Command } from '@radar/codex-backend';
import {
  WorkspaceWriter,
  writeJsonAtomically,
  readWorkspaceManifest,
  Scheduler,
  StageRetryError,
  operatingParameters,
  economicsHistory,
  checkParameterVersion,
  EconomicsError,
  decisionError,
  prepareRun,
  opportunityDetail,
  manualTasks,
  followProjection,
  RelayError,
  listRelayRequests,
  type WorkerLauncher,
} from '@radar/core';
import { Capabilities } from './capabilities.js';
import { RecentWorkspaces, forbidden, info, UserError, type Recent } from './workspaces.js';

type Launcher = WorkerLauncher & {
  close(): void;
  updateCapability(report: CapabilityReport, cmd?: Command): void;
};
type LauncherOptions = ConstructorParameters<typeof CodexWorkerLauncher>[0];
interface HostOptions {
  data: string;
  excluded: string[];
  choose: (create: boolean) => Promise<string | null>;
  external: (url: string) => Promise<void>;
  capabilities: Pick<Capabilities, 'cached' | 'check'>;
  launcher?: (options: LauncherOptions) => Launcher;
  log?: (kind: string, id: string, category?: FailureKind) => void;
}
interface Session {
  entry: Recent;
  writer: WorkspaceWriter;
  scheduler: Scheduler;
  launcher: Launcher;
  readView: ReturnType<typeof followProjection>;
}
export class DesktopHost implements RadarApi {
  private recent: RecentWorkspaces;
  private session?: Session;
  private queue = Promise.resolve();
  private closing = false;
  constructor(private options: HostOptions) {
    this.recent = new RecentWorkspaces(options.data);
  }
  private serial<T>(fn: () => Promise<T>) {
    const result = this.queue.then(fn);
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  private current() {
    if (!this.session || this.closing) throw new UserError('尚未打开工作区');
    return this.session;
  }
  async restore() {
    const last = this.recent.list()[0];
    if (last)
      await this.openWorkspace({ kind: 'recent', workspace_id: last.workspace_id }).catch(() => {});
  }
  async getWorkspace() {
    return this.session ? info(this.session.entry) : null;
  }
  async getMarketPreference() {
    return structuredClone(this.current().readView().marketPreference);
  }
  async setMarketPreference(input: MarketPreference | null) {
    const s = this.current();
    const preference = marketPreferenceSchema.nullable().parse(input);
    s.writer.append({
      stream_id: 'workspace',
      event_type: 'MarketPreferenceSet',
      payload: { preference },
      idempotency_key: randomUUID(),
    });
    return preference;
  }
  async listRecentWorkspaces() {
    return this.recent.list();
  }
  async forgetRecentWorkspace(id: string) {
    this.recent.forget(id);
  }
  async openWorkspace(input: Parameters<RadarApi['openWorkspace']>[0]) {
    if (input.kind === 'dialog') return this.select(await this.options.choose(false), false);
    const item = this.recent.find(input.workspace_id);
    if (!item) throw new UserError('找不到最近工作区');
    return this.select(item.path, false, item.workspace_id);
  }
  async createWorkspace() {
    return this.select(await this.options.choose(true), true);
  }
  private select(path: string | null, create: boolean, expected?: string) {
    if (!path) return Promise.resolve(null);
    return this.serial(async () => {
      if (this.closing) throw new UserError('应用正在关闭');
      const cache = await this.options.capabilities.cached();
      const directory = realpathSync.native(path);
      if (forbidden(directory, this.options.excluded))
        throw new UserError('请选择临时目录和应用目录以外的位置');
      if (this.session?.scheduler.activeAttempts(this.session.entry.workspace_id).length)
        throw new UserError('请先取消运行，再切换工作区');
      if (create && readdirSync(directory).length) throw new UserError('新建工作区需要空目录');
      if (!create) {
        try {
          if (!readWorkspaceManifest(directory)) throw new Error('Missing manifest');
        } catch {
          throw new UserError('所选目录没有可读的工作区清单');
        }
      }
      if (this.closing) throw new UserError('应用正在关闭');
      this.release();
      const writer = WorkspaceWriter.open(directory);
      let launcher: Launcher | undefined, scheduler: Scheduler | undefined;
      try {
        const identity = join(directory, 'workspace-id.json');
        // Historical runs already carry the identity needed to settle recovered attempts.
        const readView = followProjection(writer);
        const legacy = readView().scheduledWorkspaceId;
        const workspace_id = idSchema.parse(
          existsSync(identity)
            ? JSON.parse(readFileSync(identity, 'utf8'))
            : (legacy ?? randomUUID()),
        );
        if ((expected && expected !== workspace_id) || (legacy && legacy !== workspace_id))
          throw new UserError('工作区标识不匹配');
        if (!existsSync(identity)) writeJsonAtomically(identity, workspace_id);
        writer.onAppend((event) => this.options.log?.(event.event_type, event.event_id));
        mkdirSync(this.options.data, { recursive: true, mode: 0o700 });
        const endpoint = await writer.listen(this.options.data);
        const options: LauncherOptions = {
          workspace: directory,
          endpoint: () => endpoint,
          command: cache.cmd,
          report: cache.report,
          settle: (...args) => scheduler!.settle(...args),
          onError: (binding, error) => {
            const category = backendFailureKind.safeParse(
              error instanceof BackendError ? error.kind : error,
            );
            this.options.log?.('backend', binding.attempt_id, category.data ?? 'backend');
          },
        };
        launcher = this.options.launcher?.(options) ?? new CodexWorkerLauncher(options);
        scheduler = new Scheduler({ [workspace_id]: writer }, launcher, { concurrency: 3 });
        const entry = { workspace_id, path: directory, last_opened_at: new Date().toISOString() };
        this.recent.remember(entry);
        this.session = { entry, writer, scheduler, launcher, readView };
        return info(entry);
      } catch (error) {
        scheduler?.close();
        launcher?.close();
        writer.close();
        throw error;
      }
    });
  }
  private release() {
    const s = this.session;
    if (!s) return;
    this.session = undefined;
    s.scheduler.close();
    s.launcher.close();
    s.writer.close();
  }
  async listOpportunities() {
    return structuredClone([...this.current().readView().opportunities.values()]);
  }
  async getOpportunity(id: string) {
    return structuredClone(opportunityDetail(this.current().readView(), id));
  }
  async getRun(id: string) {
    return structuredClone(this.current().readView().runs.get(id) ?? null);
  }
  async createRun(input: RunConfig) {
    return this.startRun(input);
  }
  async createVariantRun(runId: string, index: number) {
    return this.startRun({ runId, index });
  }
  async generateRelayRequest(runId: string) {
    const s = this.current();
    try {
      return s.scheduler.relay(s.entry.workspace_id).generate(runId);
    } catch (error) {
      if (error instanceof RelayError) throw new UserError(error.message);
      throw error;
    }
  }
  async listRelayRequests(scope: RelayScope) {
    return structuredClone(listRelayRequests(this.current().readView(), scope));
  }
  async previewRelayImport(requestId: string, json: string) {
    const s = this.current();
    return s.scheduler.relay(s.entry.workspace_id).preview(requestId, json);
  }
  async confirmRelayImport(requestId: string, previewId: string, selected: string[]) {
    return this.startRun({ requestId, previewId, selected });
  }
  private startRun(
    input:
      | RunConfig
      | { runId: string; index: number }
      | { requestId: string; previewId: string; selected: string[] },
  ) {
    return this.serial(async () => {
      const s = this.current();
      const cache = await this.options.capabilities.cached();
      this.current();
      s.launcher.updateCapability(cache.report, cache.cmd);
      if (!capabilityEnabled(cache.report, 'research'))
        throw new UserError('请先在‘能力与权限’中完成检查');
      if ('requestId' in input) {
        try {
          return s.scheduler
            .relay(s.entry.workspace_id)
            .confirm(input.requestId, input.previewId, input.selected);
        } catch (error) {
          if (error instanceof RelayError) throw new UserError(error.message);
          throw error;
        }
      }
      const { config, opportunity } = prepareRun(s.readView(), input);
      const id = s.scheduler.start(s.entry.workspace_id, config, {}, opportunity);
      return structuredClone(s.readView().runs.get(id)!);
    });
  }
  private economics<T>(read: (s: Session) => T) {
    try {
      return structuredClone(read(this.current()));
    } catch (error) {
      if (error instanceof EconomicsError) throw new UserError(error.message);
      throw error;
    }
  }
  async getOperatingParameters(id: string, version?: string | null) {
    return this.economics((s) => operatingParameters(s.readView(), id, version));
  }
  async saveOperatingParameters(id: string, input: ParameterSnapshot) {
    const parsed = parameterSnapshotSchema.safeParse(input);
    if (!parsed.success) throw new UserError('参数无效');
    const { version, ...set } = parsed.data;
    return this.economics((s) => {
      checkParameterVersion(s.readView(), id, version);
      const event = s.writer.append({
        stream_id: id,
        event_type: 'OperatingParametersSaved',
        payload: set,
        idempotency_key: randomUUID(),
      });
      return operatingParameters(s.readView(), id, event.event_id);
    });
  }
  async recalculateEconomics(id: string, version: string | null) {
    return this.economics((s) =>
      s.scheduler.recalculateEconomics(s.entry.workspace_id, id, version),
    );
  }
  async getEconomicsHistory(id: string) {
    return this.economics((s) => economicsHistory(s.readView(), id));
  }
  async retryStage(id: string) {
    const s = this.current();
    if (!s.readView().runs.has(id)) throw new UserError('找不到运行');
    try {
      s.scheduler.retryStage(s.entry.workspace_id, id);
    } catch (error) {
      if (error instanceof StageRetryError) throw new UserError(error.message);
      throw error;
    }
    return structuredClone(s.readView().runs.get(id)!);
  }
  async cancelRun(id: string) {
    const s = this.current();
    s.scheduler.cancel(s.entry.workspace_id, id);
    return structuredClone(s.readView().runs.get(id)!);
  }
  subscribeRun(id: string, listener: (event: Envelope) => void) {
    const s = this.current();
    if (!s.readView().runs.has(id)) throw new UserError('找不到运行');
    return s.writer.onAppend((event) => {
      if (event.stream_id === id) listener(eventSchema.parse(event));
    });
  }
  async listManualTasks(id?: string) {
    return structuredClone(manualTasks(this.current().readView(), id));
  }
  async submitMaterial(input: ManualMaterial) {
    const s = this.current(),
      material = materialSchema.parse(input),
      task = s.readView().tasks.get(material.task_id);
    if (task?.status !== 'pending') throw new UserError('补料任务不存在或已提交');
    const event = s.writer.append({
      stream_id: task.run_id,
      event_type: 'MaterialSubmitted',
      payload: material,
      idempotency_key: randomUUID(),
    });
    return { material_id: event.event_id, confirmation: 'human_confirmed' as const };
  }
  async recordDecision(input: Decision) {
    const s = this.current(),
      decision = decisionSchema.parse(input),
      item = s.readView().opportunities.get(decision.opportunity_id);
    if (!item) throw new UserError('找不到机会');
    const error = decisionError(s.readView(), item, decision.action);
    if (error) throw new UserError(error);
    const event = s.writer.append({
      stream_id: item.latest_run_id ?? item.opportunity_id,
      event_type: 'DecisionRecorded',
      payload: decision,
      idempotency_key: randomUUID(),
    });
    return { event_id: event.event_id };
  }
  async getCapabilityReport() {
    return (await this.options.capabilities.cached()).report;
  }
  async runCapabilityCheck() {
    try {
      return await this.options.capabilities.check();
    } finally {
      if (this.session) {
        const cache = await this.options.capabilities.cached();
        this.session?.launcher.updateCapability(cache.report, cache.cmd);
      }
    }
  }
  async openExternal(url: string) {
    this.current();
    await this.options.external(new URL(externalUrlSchema.parse(url)).href);
  }
  async close(timeout = 10000) {
    this.closing = true;
    await this.queue;
    const s = this.session;
    if (!s) return;
    try {
      const id = s.entry.workspace_id;
      s.scheduler.stopStartingAttempts();
      const activeRuns = new Set(s.scheduler.activeAttempts(id).map((binding) => binding.run_id));
      for (const run of activeRuns) s.scheduler.cancel(id, run);
      const until = Date.now() + timeout;
      while (s.scheduler.activeAttempts(id).length && Date.now() < until) {
        await delay(50);
        s.scheduler.tick();
      }
    } finally {
      this.release();
    }
  }
}
