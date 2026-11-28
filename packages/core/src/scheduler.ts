import { randomUUID } from 'node:crypto';
import {
  allowedEditorMetrics,
  formulas,
  failureDetails,
  type FailureKind,
  surferSlice,
  type CapabilityReport,
  type Rules,
  eventPayloads,
  newRun,
  runConfigSchema,
  type Artifact,
  type AttemptOutcome,
  type AttemptPlan,
  type Binding,
  type EventName,
  type MarketPreference,
  type ParameterSnapshot,
  type Opportunity,
  type RunConfigInput,
  type RunState,
  type StageState,
  type SurfResult,
} from '@radar/contracts';
import { WorkspaceWriter } from './writer.js';
import {
  budgetActiveTime,
  applyEvents,
  emptySchedule,
  type ScheduledRun,
  type Attempt,
} from './schedule-view.js';
import {
  contentHash,
  measureCoverage,
  trendCoverage,
  evaluateRound,
  researchEvidence,
  snapshotItem,
  snapshotMatches,
} from './research.js';
import { mustGet, workerKey, type Projection } from './projection.js';

import { rolePrompt, loadRules } from './prompts.js';
import { questions, registeredClaims, scopedLaunchIds, type Results } from './role-data.js';
import { economicsInputGuide } from './economics-inputs.js';
import {
  checkParameterVersion,
  requireLegacyEconomics,
  EconomicsError,
  operatingParameters,
} from './workbench.js';
import { validateOutput } from './validation.js';
type Stage = Binding['stage_id'];
export const workOrderUntrustedFields = Object.freeze([
  'subject',
  'subject.variant_hypothesis',
  'evidence[*].excerpt',
  'evidence[*].context',
  'evidence[*].locator',
  'evidence[*].source_url',
  'evidence[*].model_proposal',
  'evidence[*].model_proposal.proposed_claim',
  'evidence[*].model_proposal.buyer_voice',
  'evidence[*].model_proposal.transaction_fields',
  'evidence[*].model_proposal.platform_counter',
  'evidence[*].model_proposal.claimed_published_at',
  'artifacts',
  'previous_attempt',
  'claims',
  'conflicts',
  'review',
  'card',
  'd1',
  'questions[*].question',
  'gaps',
]);
export interface WorkOrder extends AttemptPlan {
  trend_window?: ScheduledRun['run']['trend_window'];
  discovery_lens?: import('@radar/contracts').DiscoveryLens;
  market?: MarketPreference | null;
  allowed_metrics?: typeof allowedEditorMetrics;
  previous_validation?: { attempt_id: string; failures: string[] };
  subject?:
    | { topic: string | null }
    | {
        opportunity_id: string;
        topic?: string;
        variant_hypothesis?: Opportunity['variant_hypothesis'];
      };
  untrusted_fields: string[];
  mode: 'deep_dive' | 'discovery';
  limits: { active_ms: number; run_ms: number; max_rounds: number };
  slice?: ReturnType<typeof surferSlice>;
  rules?: Rules;
  cost_assumptions?: Rules['cost_assumptions'];
  claims?: ReturnType<typeof registeredClaims>;
  conflicts?: NonNullable<Results['host']>['output']['conflicts'];
  analysis?: {
    coverage: ScheduledRun['run']['coverage'];
    assessments: ReturnType<typeof snapshotItem>['assessment'][];
  };
  review?: NonNullable<Results['review']>['output'];
  card?: Results['card'];
  questions?: ReturnType<typeof questions>;
  d1?: Results['d1'];
  formulas?: { formula_id: string; inputs: readonly string[] }[];
  economics_input_guide?: ReturnType<typeof economicsInputGuide>;
  user_params?: ParameterSnapshot['params'];
  operating_scope?: ParameterSnapshot['scope'];
  binding: Binding;
  token: string;
  evidence: ReturnType<typeof snapshotItem>[];
  artifacts: Artifact[];
  absent_workers: string[];
  remaining_active_ms: number;
  remaining_run_ms: number;
}
export interface WorkerLauncher {
  // A terminal notification to settle() certifies that the owned turn has stopped.
  /** 'limited' certifies no process was started. */
  readonly reviewCapability?: CapabilityReport['enabled'];
  start(order: WorkOrder): void | 'limited';
  requestCancel(binding: Binding): void;
  forceStopTree(binding: Binding): boolean;
  confirmedStopped(binding: Binding): boolean;
}
const roles = {
  surfing: 'surfer',
  roundtable: 'host',
  'blind-review': 'reviewer',
  digesting: 'editor',
  'launch-research': 'researcher',
} as const;
type WorkStage = keyof typeof roles;
type Options = { concurrency?: number; now?: () => number; automaticTimer?: boolean };
type Budgets = { activeMs?: number; deadlineMs?: number; graceMs?: number };
type View = ReturnType<typeof emptySchedule>;
const terminal = new Set<RunState>(['failed', 'cancelled', 'awaiting-decision', 'completed']);
function emit(writer: WorkspaceWriter, runId: string, name: EventName, body: unknown) {
  return writer.append({
    stream_id: runId,
    event_type: name,
    payload: eventPayloads[name].parse(body),
    idempotency_key: randomUUID(),
  });
}
function change(
  writer: WorkspaceWriter,
  current: ScheduledRun,
  stage: Stage,
  status: StageState,
  state: RunState,
  surf_result?: SurfResult,
) {
  emit(writer, current.run.run_id, 'StageChanged', {
    stage_id: stage,
    status,
    state,
    ...(surf_result ? { surf_result } : {}),
  });
}
function waitingRetry(attempt: Attempt) {
  return (
    attempt.end &&
    ['stopped', 'limited', 'interrupted', 'aborted', 'invalid'].includes(attempt.end.outcome)
  );
}
function sameJob(previous: Attempt, binding: Binding, round: number) {
  return (
    previous.binding.worker_id === binding.worker_id &&
    previous.binding.stage_id === binding.stage_id &&
    previous.binding.variant === binding.variant &&
    previous.round === round
  );
}
export class StageRetryError extends Error {}
export class Scheduler {
  private readonly views = new Map<WorkspaceWriter, View>();
  private readonly limit: number;
  private readonly now: () => number;
  private timer?: ReturnType<typeof setTimeout>;
  private pumping = false;
  private draining = false;
  private closed = false;
  constructor(
    private readonly writers: Readonly<Record<string, WorkspaceWriter>>,
    private readonly launcher: WorkerLauncher,
    private readonly options: Options = {},
  ) {
    this.limit = options.concurrency ?? 3;
    if (!Number.isSafeInteger(this.limit) || this.limit < 1)
      throw new Error('Invalid global concurrency');
    this.now = options.now ?? (() => Number(process.hrtime.bigint() / 1000000n));
    // Reserve every workspace's uncertain slots before permitting any new turn.
    for (const writer of Object.values(writers)) {
      for (const attempt of this.view(writer).attempts.values()) {
        if (attempt.end) continue;
        writer.revoke(attempt.binding.attempt_id);
        if (!attempt.unknown)
          emit(writer, attempt.binding.run_id, 'AttemptUnknown', {
            attempt_id: attempt.binding.attempt_id,
          });
      }
    }
    this.tick();
  }
  private view(writer: WorkspaceWriter) {
    const state = this.views.get(writer) ?? emptySchedule();
    this.views.set(writer, state);
    return applyEvents(state, writer.readFrom(state.lastSeq + 1));
  }
  private writer(workspace: string) {
    if (this.closed || !Object.hasOwn(this.writers, workspace))
      throw new Error('Scheduler closed or workspace unavailable');
    return this.writers[workspace]!;
  }
  start(workspace: string, input: RunConfigInput, budget: Budgets = {}, opportunity?: Opportunity) {
    const config = runConfigSchema.parse(input);
    const writer = this.writer(workspace);
    const view = this.view(writer).view;
    if (config.market === undefined) config.market = view.marketPreference;
    const run = newRun(randomUUID(), config, new Date().toISOString());
    if (
      opportunity &&
      (config.opportunity_id !== opportunity.opportunity_id ||
        view.opportunities.has(opportunity.opportunity_id) ||
        [...view.opportunities.values()].some((o) => o.short_code === opportunity.short_code))
    )
      throw new Error('Invalid new opportunity');
    if (config.mode === 'deep_dive' && !opportunity)
      mustGet(view.opportunities, config.opportunity_id);
    const initial_rules = loadRules(writer.directory);
    emit(writer, run.run_id, 'RunScheduled', {
      initial_rules,
      ...(opportunity && { new_opportunity: opportunity }),
      workspace_id: workspace,
      run,
      tick: this.now(),
      active_ms: budget.activeMs ?? config.max_minutes * 60000,
      deadline_ms: budget.deadlineMs ?? config.max_minutes * 60000,
      grace_ms: budget.graceMs ?? 5000,
    });
    this.tick();
    return run.run_id;
  }
  inspect(workspace: string, runId: string) {
    return structuredClone(mustGet(this.view(this.writer(workspace)).runs, runId));
  }
  activeAttempts(workspace: string) {
    return [...this.view(this.writer(workspace)).attempts.values()]
      .filter((attempt) => !attempt.end)
      .map((attempt) => ({ ...attempt.binding }));
  }
  stopStartingAttempts() {
    this.draining = true;
  }
  pause(workspace: string, runId: string) {
    const current = this.inspect(workspace, runId);
    if (current.run.state === 'paused' || terminal.has(current.run.state)) return;
    emit(this.writer(workspace), runId, 'RunSuspended', {
      reason: 'manual',
      previous: current.run.state,
    });
    this.tick();
  }
  resume(workspace: string, runId: string) {
    const current = this.inspect(workspace, runId);
    if (current.run.state === 'paused' && current.previous)
      emit(this.writer(workspace), runId, 'RunContinued', { state: current.previous });
    this.tick();
  }
  resumeQueue() {
    if (this.closed) throw new Error('Scheduler closed');
    for (const writer of Object.values(this.writers))
      if (this.view(writer).limited) emit(writer, 'workspace', 'QueueResumed', {});
    this.tick();
  }
  recalculateEconomics(workspace: string, runId: string, version: string | null) {
    const writer = this.writer(workspace);
    const state = this.view(writer);
    const current = state.runs.get(runId);
    if (!current) throw new EconomicsError('找不到运行');
    requireLegacyEconomics(state.view, runId);
    const opportunityId = current.run.config.opportunity_id;
    if (
      !opportunityId ||
      !['awaiting-decision', 'completed'].includes(current.run.state) ||
      current.run.research?.card?.launch?.d1.status !== 'completed'
    )
      throw new EconomicsError('运行需已到达待决策阶段且已完成公开调研');
    checkParameterVersion(state.view, opportunityId, version);
    const states = Object.values(this.writers).map((w) => this.view(w));
    if (
      this.draining ||
      states.some((s) => s.limited) ||
      states.reduce((sum, s) => sum + [...s.attempts.values()].filter((a) => !a.end).length, 0) >=
        this.limit ||
      current.attempts.some((a) => !a.end)
    )
      throw new EconomicsError('运行或队列正忙，请稍后重试');
    const attempt_id = this.launch(
      writer,
      current,
      state.view,
      'launch-research',
      'researcher-d2',
      1,
      true,
    );
    this.tick();
    return { attempt_id };
  }
  retryStage(workspace: string, runId: string) {
    const writer = this.writer(workspace);
    const current = mustGet(this.view(writer).runs, runId);
    const stage = (Object.keys(roles) as WorkStage[]).find(
      (s) => current.run.stages[s] === 'failed',
    );
    if (current.run.state !== 'failed' || !stage) throw new StageRetryError('没有可重试的失败阶段');
    const from = current.retries[stage]?.from ?? 0;
    const attempts = current.attempts.slice(from).filter((a) => a.binding.stage_id === stage);
    if (attempts.some((a) => a.end?.outcome === 'policy_violation'))
      throw new StageRetryError(failureDetails.policy_violation);
    const last = attempts.at(-1);
    if (!last || !(last.end?.outcome === 'failed' || waitingRetry(last)))
      throw new StageRetryError('该阶段没有可重试的失败尝试');
    if ((current.retries[stage]?.count ?? 0) >= 3)
      throw new StageRetryError('该阶段已重试多次，请检查失败原因');
    emit(writer, runId, 'StageRetryRequested', {
      stage_id: stage,
      reason: 'user',
      tick: this.now(),
    });
    this.tick();
    return this.inspect(workspace, runId).run;
  }
  cancel(workspace: string, runId: string) {
    const current = this.inspect(workspace, runId);
    const active = current.attempts.find(
      (a) => a.economics_recalculation && !a.end && a.cancelAt === undefined,
    );
    if (active) this.requestStop(this.writer(workspace), active);
    else if (!terminal.has(current.run.state))
      this.cancelRun(this.writer(workspace), current, 'manual');
    this.tick();
  }
  settle(
    workspace: string,
    attemptId: string,
    outcome: Extract<
      AttemptOutcome,
      'completed' | 'failed' | 'limited' | 'blocked' | 'interrupted' | 'policy_violation'
    >,
    output?: unknown,
    failure?: FailureKind,
  ) {
    const writer = this.writer(workspace);
    const state = this.view(writer);
    const attempt = mustGet(state.attempts, attemptId);
    if (attempt.unknown || attempt.end) throw new Error('Stale or uncertain attempt');
    const current = mustGet(state.runs, attempt.binding.run_id);
    let artifact: Artifact | null = null;
    if (
      outcome !== 'policy_violation' &&
      (attempt.cancelAt !== undefined ||
        (terminal.has(current.run.state) && !attempt.economics_recalculation) ||
        current.run.state === 'paused')
    )
      outcome = 'interrupted';
    else if (outcome === 'interrupted') outcome = 'failed';
    if (outcome === 'completed') {
      const b = attempt.binding,
        results = mustGet(state.view.results, b.run_id);
      const allowed = new Set(b.role === 'surfer' ? [] : attempt.evidence_ids);
      if (b.role === 'surfer' || b.variant === 'd1')
        for (const e of state.view.evidence.values())
          if (e.program.attempt_id === attemptId && e.program.run_id === b.run_id)
            allowed.add(e.program.evidence_id);
      const parameters = attempt.parameter_version
        ? operatingParameters(
            state.view,
            current.run.config.opportunity_id!,
            attempt.parameter_version,
          )
        : undefined;
      const validated = validateOutput(output, {
        binding: b,
        user_params: parameters?.params,
        hasOperatingScope: !!parameters?.scope,
        results,
        rules: results.pin!.rules,
        mode: current.run.config.mode,
        trend_window: current.run.trend_window,
        evidence: [...allowed].map((id) => snapshotItem(mustGet(state.view.evidence, id))),
      });
      emit(writer, b.run_id, 'OutputValidated', {
        attempt_id: attemptId,
        role: b.role,
        ...(b.variant && { variant: b.variant }),
        schema_version: attempt.schema_version,
        output_hash: contentHash(output ?? null),
        checks: validated.checks,
      });
      artifact = validated.artifact;
      if (!artifact) {
        const retried = current.attempts
          .slice(current.retries[b.stage_id]?.from ?? 0)
          .some((p) => sameJob(p, b, attempt.round) && p.end?.outcome === 'invalid');
        this.finish(
          writer,
          attempt,
          retried || attempt.economics_recalculation ? 'failed' : 'invalid',
        );
        this.tick();
        throw new Error(validated.checks[0]!.detail);
      }
    }
    this.finish(
      writer,
      attempt,
      attempt.forceRequested && outcome !== 'policy_violation' ? 'aborted' : outcome,
      artifact,
      failure,
    );
    this.tick();
  }
  private finish(
    writer: WorkspaceWriter,
    attempt: Attempt,
    outcome: AttemptOutcome,
    artifact: Artifact | null = null,
    failure?: FailureKind,
  ) {
    emit(writer, attempt.binding.run_id, 'AttemptSettled', {
      attempt_id: attempt.binding.attempt_id,
      outcome,
      ...(failure && { failure: { kind: failure, detail: failureDetails[failure] } }),
      artifact,
      content_hash: artifact ? contentHash(artifact) : null,
      tick: this.now(),
    });
    writer.revoke(attempt.binding.attempt_id);
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }
  tick() {
    if (this.closed || this.pumping) return;
    this.pumping = true;
    clearTimeout(this.timer);
    try {
      // Commit one decision, then re-read its effects. Recovery executes the same loop.
      for (;;) {
        const entries = Object.values(this.writers).map((writer) => ({
          writer,
          state: this.view(writer),
        }));
        const occupied = entries.flatMap(({ state }) =>
          [...state.attempts.values()].filter((attempt) => !attempt.end),
        );
        const limited = entries.some(({ state }) => state.limited);
        let changed = false;
        for (const { writer, state } of entries) {
          for (const current of state.runs.values()) {
            if (
              this.pinRules(writer, state, current) ||
              this.supervise(writer, current) ||
              this.advance(writer, state, current, limited, occupied)
            ) {
              changed = true;
              break;
            }
          }
          if (changed) break;
        }
        if (changed) continue;
        const needsTimer =
          entries.some(({ state }) =>
            [...state.runs.values()].some((current) => !terminal.has(current.run.state)),
          ) || occupied.length > 0;
        if (needsTimer && this.options.automaticTimer !== false)
          this.timer = setTimeout(() => this.tick(), 100).unref();
        break;
      }
    } finally {
      this.pumping = false;
    }
  }
  private pinRules(writer: WorkspaceWriter, state: View, current: ScheduledRun) {
    const { plan, run } = current;
    if (
      mustGet(state.view.results, run.run_id).pin ||
      (!plan.initial_rules && terminal.has(run.state))
    )
      return false;
    emit(
      writer,
      run.run_id,
      'RulesPinned',
      plan.initial_rules ?? loadRules(writer.directory, 'legacy'),
    );
    return true;
  }
  private cancelRun(writer: WorkspaceWriter, current: ScheduledRun, reason: string) {
    const sources = researchEvidence(
      current.run.run_id,
      this.view(writer).view.evidence.values(),
      'source',
    );
    const { coverage, gaps } = measureCoverage(sources, current.run.config.targets);
    emit(writer, current.run.run_id, 'RunCancelled', {
      reason,
      coverage: { ...coverage, ...trendCoverage(current, sources) },
      coverage_met: gaps.length === 0,
    });
  }
  private stopped(binding: Binding, force = false) {
    try {
      return force ? this.launcher.forceStopTree(binding) : this.launcher.confirmedStopped(binding);
    } catch {
      return false;
    }
  }
  private requestStop(writer: WorkspaceWriter, attempt: Attempt) {
    const { binding } = attempt;
    emit(writer, binding.run_id, 'AttemptCancelRequested', {
      attempt_id: binding.attempt_id,
      tick: this.now(),
    });
    writer.revoke(binding.attempt_id);
    try {
      this.launcher.requestCancel(binding);
    } catch {
      if (!attempt.unknown)
        emit(writer, binding.run_id, 'AttemptUnknown', { attempt_id: binding.attempt_id });
    }
  }
  private supervise(writer: WorkspaceWriter, current: ScheduledRun) {
    const { run, plan, attempts } = current;
    const now = this.now();
    const expired =
      now < current.budgetTick ||
      now >= current.deadline ||
      budgetActiveTime(current, now) >= current.activeBudget;
    if (expired && !terminal.has(run.state)) {
      this.cancelRun(writer, current, 'budget');
      return true;
    }
    for (const attempt of attempts) {
      if (attempt.end) continue;
      const { binding, cancelAt } = attempt;
      if (attempt.unknown && this.stopped(binding)) {
        this.finish(writer, attempt, attempt.forceRequested ? 'aborted' : 'stopped');
        return true;
      }
      if (cancelAt !== undefined) {
        if (now < cancelAt || now - cancelAt >= plan.grace_ms) {
          if (!attempt.forceRequested)
            emit(writer, run.run_id, 'AttemptForceRequested', { attempt_id: binding.attempt_id });
          if (this.stopped(binding, true)) {
            this.finish(writer, attempt, 'aborted');
            return true;
          }
          if (!attempt.unknown) {
            emit(writer, run.run_id, 'AttemptUnknown', { attempt_id: binding.attempt_id });
            return true;
          }
        }
      } else if (
        attempt.economics_recalculation
          ? now < attempt.tick || now - attempt.tick >= Math.min(plan.active_ms, plan.deadline_ms)
          : run.state === 'paused' || terminal.has(run.state)
      ) {
        this.requestStop(writer, attempt);
        return true;
      }
    }
    return false;
  }
  private advance(
    writer: WorkspaceWriter,
    state: View,
    current: ScheduledRun,
    limited: boolean,
    occupied: Attempt[],
  ) {
    const { run } = current;
    if (terminal.has(run.state)) return false;
    if (run.state === 'paused') {
      if (!limited && current.pauseReason === 'quota' && current.previous) {
        emit(writer, run.run_id, 'RunContinued', { state: current.previous });
        return true;
      }
      return false;
    }
    if (limited && !current.attempts.some((attempt) => !attempt.end)) {
      emit(writer, run.run_id, 'RunSuspended', { reason: 'quota', previous: run.state });
      return true;
    }
    if (run.state === 'planned') {
      change(writer, current, 'surfing', 'running', 'surfing');
      return true;
    }
    const round = current.rounds.length + 1;
    const schedule = (stage: WorkStage, worker: string, roundNumber: number) => {
      if (
        limited ||
        this.draining ||
        occupied.length >= this.limit ||
        occupied.filter((attempt) => attempt.binding.run_id === run.run_id).length >=
          run.config.concurrency
      )
        return false;
      this.launch(writer, current, state.view, stage, worker, roundNumber);
      return true;
    };
    if (run.state === 'surfing') {
      const final = current.rounds.at(-1)?.result;
      if (!final) {
        const outcomes: string[] = [];
        for (const worker of run.workers) {
          const previous = current.attempts
            .filter(
              (attempt) =>
                attempt.binding.stage_id === 'surfing' &&
                attempt.binding.worker_id === worker.worker_id,
            )
            .at(-1);
          const retry = current.retries.surfing;
          if (
            retry &&
            previous?.end?.outcome === 'failed' &&
            current.attempts.indexOf(previous) < retry.from
          ) {
            if (schedule('surfing', worker.worker_id, round)) return true;
            continue;
          }
          if (
            previous?.end &&
            ['failed', 'blocked', 'policy_violation'].includes(previous.end.outcome)
          ) {
            outcomes.push(
              previous.end.outcome === 'policy_violation' ? 'failed' : previous.end.outcome,
            );
            continue;
          }
          if (!previous || previous.round < round || waitingRetry(previous)) {
            if (schedule('surfing', worker.worker_id, round)) return true;
          } else if (previous.end) outcomes.push(previous.end.outcome);
        }
        if (outcomes.length !== run.workers.length) return false;
        const sources = researchEvidence(run.run_id, state.view.evidence.values(), 'source');
        emit(writer, run.run_id, 'RoundEvaluated', evaluateRound(current, sources, outcomes));
        return true;
      }
      if (run.stages.surfing === 'running') {
        const failed = final.outcome === 'failed';
        change(
          writer,
          current,
          'surfing',
          failed ? 'failed' : final.outcome === 'blocked' ? 'blocked' : 'completed',
          failed ? 'failed' : 'surfing',
          final,
        );
        return true;
      }
      if (!current.snapshot) {
        const frozen = researchEvidence(run.run_id, state.view.evidence.values(), 'excerpt').map(
          snapshotItem,
        );
        const ids = frozen.map((item) => item.evidence_id);
        const present = new Set(
          current.attempts
            .filter((attempt) => attempt.end?.outcome === 'completed')
            .map((attempt) => attempt.binding.worker_id),
        );
        emit(writer, run.run_id, 'EvidenceSnapshotFrozen', {
          evidence_snapshot_id: randomUUID(),
          content_hash: contentHash(frozen),
          evidence_ids: ids,
          absent_workers: run.workers
            .filter((w) => !present.has(w.worker_id))
            .map((w) => w.worker_id),
        });
        return true;
      }
      change(writer, current, 'roundtable', 'running', 'roundtable');
      return true;
    }
    if (run.state === 'roundtable' || run.state === 'blind-review') {
      if (run.stages['blind-review'] === 'pending') {
        change(writer, current, 'blind-review', 'running', 'roundtable');
        return true;
      }
      for (const stage of ['roundtable', 'blind-review'] as const) {
        if (run.stages[stage] === 'completed') continue;
        if (this.stage(writer, current, stage, schedule)) return true;
      }
      if (run.stages.roundtable !== 'completed' || run.stages['blind-review'] !== 'completed')
        return false;
      if (!current.revealed) {
        const result = (stage: Stage) =>
          current.attempts.find(
            (attempt) => attempt.binding.stage_id === stage && attempt.end?.outcome === 'completed',
          )!.end!.resultId;
        emit(writer, run.run_id, 'ReviewRevealed', {
          evidence_snapshot_id: current.snapshot!.evidence_snapshot_id,
          host_result: result('roundtable'),
          review_result: result('blind-review'),
        });
        return true;
      }
      change(writer, current, 'digesting', 'running', 'digesting');
      return true;
    }
    if (run.state === 'digesting' || run.state === 'launch-research') {
      const vetoed = !!run.research?.card?.compliance_veto;
      if (run.stages[run.state] === 'running' && (run.state === 'digesting' || !vetoed))
        return this.stage(writer, current, run.state, schedule);
      if (vetoed && run.stages['launch-research'] !== 'skipped') {
        change(writer, current, 'launch-research', 'skipped', run.state);
        return true;
      }
      const next = run.state === 'digesting' && !vetoed ? 'launch-research' : 'awaiting-decision';
      change(writer, current, next, 'running', next);
      return true;
    }
    return false;
  }
  private stage(
    writer: WorkspaceWriter,
    current: ScheduledRun,
    stage: WorkStage,
    schedule: (stage: WorkStage, worker: string, round: number) => boolean,
  ) {
    const previous = current.attempts
      .filter((attempt) => attempt.binding.stage_id === stage)
      .at(-1);
    const retry = current.retries[stage];
    if (
      !previous ||
      waitingRetry(previous) ||
      (retry &&
        previous.end?.outcome === 'failed' &&
        current.attempts.indexOf(previous) < retry.from)
    )
      return schedule(
        stage,
        stage === 'launch-research'
          ? 'researcher-d1'
          : (previous?.binding.worker_id ?? roles[stage]),
        1,
      );
    if (!previous.end) return false;
    const success = previous.end.outcome === 'completed';
    if (
      stage === 'launch-research' &&
      previous.binding.variant === 'd2' &&
      previous.end.outcome === 'failed' &&
      previous.failures?.length
    ) {
      // Validation retries are exhausted. Preserve the failed attempt and the completed D1.
      change(writer, current, stage, 'blocked', current.run.state);
      return true;
    }
    change(
      writer,
      current,
      stage,
      success ? 'completed' : 'failed',
      success ? current.run.state : 'failed',
    );
    return true;
  }
  private launch(
    writer: WorkspaceWriter,
    current: ScheduledRun,
    view: Projection,
    stage: WorkStage,
    worker: string,
    round: number,
    recalculate = false,
  ) {
    const role = roles[stage];
    const binding: Binding = {
      workspace_id: current.plan.workspace_id,
      run_id: current.run.run_id,
      stage_id: stage,
      role,
      ...(role === 'researcher' && {
        variant: worker === 'researcher-d2' ? ('d2' as const) : ('d1' as const),
      }),
      worker_id: worker,
      attempt_id: randomUUID(),
      lease_generation: 1,
    };
    binding.lease_generation = (view.leases.get(workerKey(binding))?.lease_generation ?? 0) + 1;
    const results = mustGet(view.results, current.run.run_id);
    const pin = results.pin!;
    const instructions = rolePrompt(binding, pin.rules_version);
    const inputs: Stage[] =
      stage === 'digesting'
        ? ['roundtable', 'blind-review']
        : stage === 'launch-research'
          ? binding.variant === 'd2'
            ? ['digesting', 'launch-research']
            : ['digesting']
          : [];
    const parameters =
      binding.variant === 'd2' && current.run.config.opportunity_id
        ? operatingParameters(view, current.run.config.opportunity_id)
        : undefined;
    const plan: AttemptPlan = {
      ...(binding.variant === 'd2' && { parameter_version: parameters?.version ?? null }),
      ...(recalculate && { economics_recalculation: true as const }),
      thread_id: randomUUID(),
      turn_id: randomUUID(),
      round,
      tick: this.now(),
      profile: current.run.config.profiles[role],
      prompt_version: instructions.prompt_version,
      schema_version: instructions.schema_version,
      rules_version: pin.rules_version,
      ...(role === 'reviewer' && {
        review_mode: this.launcher.reviewCapability?.independent_review
          ? 'independent'
          : 'ordinary',
      }),
      evidence_snapshot_id: current.snapshot?.evidence_snapshot_id ?? null,
      evidence_ids:
        role === 'researcher'
          ? scopedLaunchIds(
              results,
              binding.variant,
              current.run.evidence.map((e) => e.evidence_id),
            )
          : (current.snapshot?.evidence_ids ??
            current.run.evidence.map((item) => item.evidence_id)),
      gaps: stage === 'surfing' ? (current.rounds.at(-1)?.gaps ?? []) : [],
      input_artifacts: current.attempts
        .filter(
          (attempt) =>
            inputs.includes(attempt.binding.stage_id) &&
            attempt.binding.variant !== 'd2' &&
            attempt.end?.outcome === 'completed',
        )
        .map((attempt) => attempt.end!.resultId),
    };
    const evidence = plan.evidence_ids.map((id) => snapshotItem(mustGet(view.evidence, id)));
    if (
      current.snapshot &&
      !snapshotMatches(
        current.snapshot.evidence_ids.map((id) => snapshotItem(mustGet(view.evidence, id))),
        current.snapshot.content_hash,
        !current.plan.initial_rules,
      )
    )
      throw new Error('Evidence snapshot hash mismatch');
    const artifacts = current.attempts.flatMap((attempt) =>
      attempt.end?.artifact && plan.input_artifacts.includes(attempt.end.resultId)
        ? [attempt.end.artifact]
        : [],
    );
    const limits = {
      active_ms: recalculate
        ? current.plan.active_ms
        : Math.max(0, current.activeBudget - budgetActiveTime(current, plan.tick)),
      run_ms: recalculate ? current.plan.deadline_ms : Math.max(0, current.deadline - plan.tick),
      max_rounds: current.run.config.max_rounds,
    };
    const previous = current.attempts
      .filter((a) => sameJob(a, binding, round) && a.failures?.length)
      .at(-1);
    const opportunity =
      current.run.config.mode === 'deep_dive'
        ? mustGet(view.opportunities, current.run.config.opportunity_id)
        : null;
    const order: Omit<WorkOrder, 'token'> = {
      limits,
      ...(role !== 'researcher' && {
        trend_window: current.run.trend_window,
        ...(current.run.config.mode === 'discovery' && {
          discovery_lens: current.run.config.discovery_lens,
        }),
      }),
      ...(!recalculate &&
        previous && {
          previous_validation: {
            attempt_id: previous.binding.attempt_id,
            failures: previous.failures!,
          },
        }),
      mode: current.run.config.mode,
      untrusted_fields: [
        ...workOrderUntrustedFields,
        ...(binding.variant === 'd2' ? ['operating_scope'] : []),
      ],
      ...(binding.variant !== 'd2' && { market: current.run.config.market ?? null }),
      ...(role === 'surfer' && {
        slice: surferSlice(
          current.run.workers.findIndex((w) => w.worker_id === worker),
          current.run.workers.length,
          current.run.config.mode === 'discovery' ? current.run.config.discovery_lens : undefined,
        ),
      }),
      ...((role === 'reviewer' || role === 'editor') && {
        rules: pin.rules,
        cost_assumptions: pin.rules.cost_assumptions,
      }),
      ...(role === 'editor' && {
        allowed_metrics: allowedEditorMetrics,
        claims: registeredClaims(results.host),
        conflicts: results.host?.output.conflicts.map((x) => ({
          ...x,
          a: results.host!.result + '-' + x.a,
          b: results.host!.result + '-' + x.b,
        })),
        review: results.review?.output,
        analysis: {
          coverage: current.run.coverage,
          assessments: evidence.map((e) => e.assessment),
        },
      }),
      ...(role === 'researcher' && { card: results.card }),
      ...(binding.variant === 'd1' && { questions: questions(results.card) }),
      ...(binding.variant === 'd2' && {
        d1: results.d1,
        formulas: Object.entries(formulas).map(([formula_id, inputs]) => ({ formula_id, inputs })),
        economics_input_guide: economicsInputGuide(
          results.card,
          evidence,
          pin.rules,
          parameters?.params,
        ),
        user_params: parameters?.params ?? [],
        operating_scope: parameters?.scope ?? null,
        cost_assumptions: pin.rules.cost_assumptions,
      }),
      ...plan,
      subject:
        current.run.config.mode === 'discovery'
          ? { topic: current.run.config.topic || null }
          : {
              opportunity_id: current.run.config.opportunity_id,
              ...(opportunity?.variant_hypothesis && {
                topic: opportunity.title,
                variant_hypothesis: opportunity.variant_hypothesis,
              }),
            },
      binding,
      evidence,
      artifacts,
      absent_workers: stage === 'roundtable' ? current.snapshot!.absent_workers : [],
      remaining_active_ms: limits.active_ms,
      remaining_run_ms: limits.run_ms,
    };
    const token = writer.grant(binding, plan);
    let launchStatus: void | 'limited';
    try {
      launchStatus = this.launcher.start(structuredClone({ ...order, token }));
    } catch {
      // A launch exception cannot prove that a process was never created.
      writer.revoke(binding.attempt_id);
      if (this.stopped(binding))
        this.finish(writer, { ...plan, binding, unknown: false }, 'failed', null, 'backend');
      else emit(writer, current.run.run_id, 'AttemptUnknown', { attempt_id: binding.attempt_id });
      return binding.attempt_id;
    }
    if (launchStatus === 'limited')
      this.finish(writer, { ...plan, binding, unknown: false }, 'limited', null, 'quota');
    return binding.attempt_id;
  }
}
