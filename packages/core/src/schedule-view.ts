import {
  scheduleEvents,
  readSettlement,
  type Envelope,
  type Run,
  type RunState,
  type eventPayloads,
} from '@radar/contracts';
import type { z } from 'zod';
import { emptyProjection, mustGet, project, historicalEvent } from './projection.js';

type BindingStage = Attempt['binding']['stage_id'];
type Payload<Name extends keyof typeof eventPayloads> = z.infer<(typeof eventPayloads)[Name]>;
export interface Attempt extends Payload<'AttemptStarted'> {
  unknown: boolean;
  failures?: string[];
  cancelAt?: number;
  forceRequested?: boolean;
  end?: Payload<'AttemptSettled'> & { resultId: string };
}
export interface ScheduledRun {
  plan: Payload<'RunScheduled'>;
  run: Run;
  attempts: Attempt[];
  rounds: Payload<'RoundEvaluated'>[];
  retries: Partial<Record<BindingStage, { count: number; from: number }>>;
  // Remaining elapsed-time budget at the most recent user retry.
  budgetTick: number;
  deadline: number;
  activeBudget: number;
  budgetFrom: number;
  drainingAtRetry: Attempt[];
  snapshot?: Payload<'EvidenceSnapshotFrozen'>;
  revealed: boolean;
  previous?: RunState;
  pauseReason?: string;
}
export function sameJob(previous: Attempt, binding: Attempt['binding'], round: number) {
  return (
    previous.binding.worker_id === binding.worker_id &&
    previous.binding.stage_id === binding.stage_id &&
    previous.binding.variant === binding.variant &&
    previous.round === round
  );
}
export function emptySchedule() {
  return {
    view: emptyProjection(),
    runs: new Map<string, ScheduledRun>(),
    attempts: new Map<string, Attempt>(),
    limited: false,
    lastSeq: 0,
  };
}
export function applyEvents(state: ReturnType<typeof emptySchedule>, events: Envelope[]) {
  const { view, runs, attempts } = state;
  for (const raw of events) {
    const event = historicalEvent(raw);
    project(view, event);
    state.lastSeq = event.seq;
    if (event.event_type === 'QueueResumed') state.limited = false;
    if (event.event_type === 'RunScheduled') {
      const plan = scheduleEvents.RunScheduled.parse(event.payload);
      runs.set(event.stream_id, {
        plan,
        run: mustGet(view.runs, event.stream_id),
        attempts: [],
        retries: {},
        budgetTick: plan.tick,
        activeBudget: plan.active_ms,
        budgetFrom: 0,
        drainingAtRetry: [],
        deadline: plan.tick + plan.deadline_ms,
        rounds: [],
        revealed: false,
      });
    }
    const current = runs.get(event.stream_id);
    if (!current) continue;
    switch (event.event_type) {
      case 'OutputValidated': {
        const v = scheduleEvents.OutputValidated.parse(event.payload);
        const attempt = mustGet(attempts, v.attempt_id);
        attempt.failures = v.checks.filter((c) => !c.passed).flatMap((c) => c.detail.split('\n'));
        break;
      }
      case 'StageRetryRequested': {
        const retry = scheduleEvents.StageRetryRequested.parse(event.payload);
        const previous = current.retries[retry.stage_id];
        current.retries[retry.stage_id] = {
          count: (previous?.count ?? 0) + 1,
          from: current.attempts.length,
        };
        const draining = current.attempts.filter((a) => !a.end);
        const stoppedAt = current.attempts
          .slice(current.budgetFrom)
          .reduce(
            (last, a) => Math.max(last, a.end?.tick ?? a.tick),
            draining.length ? Math.max(retry.tick, current.budgetTick) : current.budgetTick,
          );
        current.activeBudget = Math.max(
          0,
          current.activeBudget - budgetActiveTime(current, stoppedAt),
        );
        current.drainingAtRetry = draining;
        current.budgetFrom = current.attempts.length;
        current.budgetTick = retry.tick;
        current.deadline = retry.tick + Math.max(0, current.deadline - stoppedAt);
        // Re-evaluate the same failed round, keeping its prior evidence and successful peers.
        if (retry.stage_id === 'surfing') current.rounds.pop();
        break;
      }
      case 'AttemptStarted': {
        const attempt = { ...scheduleEvents.AttemptStarted.parse(event.payload), unknown: false };
        attempts.set(attempt.binding.attempt_id, attempt);
        current.attempts.push(attempt);
        break;
      }
      case 'AttemptSettled': {
        const result = readSettlement(event.event_version, event.payload);
        mustGet(attempts, result.attempt_id).end = { ...result, resultId: event.event_id };
        if (result.outcome === 'limited') state.limited = true;
        break;
      }
      case 'AttemptUnknown':
        mustGet(attempts, scheduleEvents.AttemptUnknown.parse(event.payload).attempt_id).unknown =
          true;
        break;
      case 'AttemptForceRequested':
        mustGet(
          attempts,
          scheduleEvents.AttemptForceRequested.parse(event.payload).attempt_id,
        ).forceRequested = true;
        break;
      case 'AttemptCancelRequested': {
        const cancel = scheduleEvents.AttemptCancelRequested.parse(event.payload);
        mustGet(attempts, cancel.attempt_id).cancelAt = cancel.tick;
        break;
      }
      case 'RoundEvaluated':
        current.rounds.push(scheduleEvents.RoundEvaluated.parse(event.payload));
        break;
      case 'EvidenceSnapshotFrozen':
        current.snapshot = scheduleEvents.EvidenceSnapshotFrozen.parse(event.payload);
        break;
      case 'ReviewRevealed':
        current.revealed = true;
        break;
      case 'RunSuspended': {
        const pause = scheduleEvents.RunSuspended.parse(event.payload);
        current.previous = pause.previous;
        current.pauseReason = pause.reason;
        break;
      }
    }
  }
  return state;
}
// Active time is the union of occupied intervals, so overlapping workers charge once.
export function activeTime(attempts: Attempt[], now: number) {
  let elapsed = 0;
  let lastEnd = 0;
  for (const attempt of attempts) {
    const end = attempt.end?.tick ?? now;
    elapsed += Math.max(0, end - Math.max(lastEnd, attempt.tick));
    lastEnd = Math.max(lastEnd, end);
  }
  return elapsed;
}

// Prior intervals have already been charged when rebasing after a terminal failure.
export function budgetActiveTime(current: ScheduledRun, now: number) {
  const attempts = current.attempts.slice(current.budgetFrom);
  const draining = current.drainingAtRetry.map((a) => ({ ...a, tick: current.budgetTick }));
  return activeTime([...draining, ...attempts], now);
}
