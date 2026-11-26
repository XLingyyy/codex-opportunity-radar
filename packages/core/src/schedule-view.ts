import {
  scheduleEvents,
  readSettlement,
  type Envelope,
  type Run,
  type RunState,
  type Artifact,
  type AttemptOutcome,
  type eventPayloads,
} from '@radar/contracts';
import type { z } from 'zod';
import { emptyProjection, mustGet, project, historicalEvent } from './projection.js';

type Payload<Name extends keyof typeof eventPayloads> = z.infer<(typeof eventPayloads)[Name]>;
export interface Attempt extends Payload<'AttemptStarted'> {
  unknown: boolean;
  cancelAt?: number;
  forceRequested?: boolean;
  end?: { outcome: AttemptOutcome; tick: number; resultId: string; artifact: Artifact | null };
}
export interface ScheduledRun {
  plan: Payload<'RunScheduled'>;
  run: Run;
  attempts: Attempt[];
  rounds: Payload<'RoundEvaluated'>[];
  snapshot?: Payload<'EvidenceSnapshotFrozen'>;
  revealed: boolean;
  previous?: RunState;
  pauseReason?: string;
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
        rounds: [],
        revealed: false,
      });
    }
    const current = runs.get(event.stream_id);
    if (!current) continue;
    switch (event.event_type) {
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
