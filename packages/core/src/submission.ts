import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  bindingSchema,
  stageForRole,
  evidenceAckSchema,
  toolInputs,
  type Tool,
  type Binding,
  type Envelope,
  type Json,
} from '@radar/contracts';
import { emptyProjection, mustGet, project, workerKey } from './projection.js';
import { followEvents } from './read-model.js';
import { scopedKey, type EventStore } from './store.js';
import { snapshotItem } from './research.js';
import { publicSourceUrl } from './url.js';

const types = {
  submit_evidence: 'EvidenceSubmitted',
  report_gap: 'GapReported',
  request_finish: 'FinishRequested',
} as const;
const submissionTypes = new Set<string>(Object.values(types));
const rateLimit = 30;

export function followSubmissions(store: EventStore) {
  return followEvents(
    store,
    () => ({
      view: emptyProjection(),
      timestamps: new Map<string, number[]>(),
    }),
    (state, events) => {
      for (const event of events) {
        project(state.view, event);
        if (!submissionTypes.has(event.event_type)) continue;
        const owner = (event.payload as { binding: Binding }).binding;
        if (owner.run_id !== event.stream_id) continue;
        const key = workerKey(owner);
        const times = state.timestamps.get(key) ?? [];
        times.push(Date.parse(event.recorded_at));
        // The greatest 30 timestamps answer the threshold test even if the clock moved back.
        times.sort((a, b) => a - b);
        if (times.length > rateLimit) times.shift();
        state.timestamps.set(key, times);
      }
      return state;
    },
  );
}

function receipt(event: Envelope) {
  return event.event_type === 'EvidenceSubmitted'
    ? evidenceAckSchema.parse({
        submission_status: 'committed',
        evidence_id: event.event_id,
        verification_status: 'pending',
        commit_seq: event.seq,
      })
    : ({
        submission_status: 'committed',
        event_id: event.event_id,
        commit_seq: event.seq,
      } as const);
}

export function callTool(
  store: EventStore,
  read: ReturnType<typeof followSubmissions>,
  identity: Binding,
  tool: Tool,
  raw: unknown,
  now = Date.now(),
) {
  const binding = bindingSchema.parse(identity);
  if (!Object.hasOwn(toolInputs, tool)) throw new Error('Unknown tool');
  if (Buffer.byteLength(JSON.stringify(raw) ?? '', 'utf8') > 16_384)
    throw new Error('Submission too large');
  const args = toolInputs[tool].parse(raw);
  const { view, timestamps } = read();
  const lease = view.leases.get(workerKey(binding));
  if (!isDeepStrictEqual(lease, binding)) throw new Error('Missing or stale worker lease');
  const run = mustGet(view.runs, binding.run_id);
  function readEvidence(id: string) {
    const obs = view.evidence.get(id);
    if (
      !obs ||
      obs.program.workspace_id !== binding.workspace_id ||
      (obs.program.run_id !== binding.run_id &&
        !(
          run.relay &&
          binding.role !== 'surfer' &&
          view.frozenInputs.get(run.run_id)?.evidence_ids.includes(id) &&
          view.evidenceScopes.get(binding.attempt_id)?.has(id)
        ))
    )
      throw new Error('Unknown evidence reference');
    return obs;
  }
  const recalculationRead =
    tool === 'read_evidence' &&
    binding.variant === 'd2' &&
    view.recalculationReads.has(binding.attempt_id) &&
    ['awaiting-decision', 'completed'].includes(run.state);
  if (
    stageForRole[binding.role] !== binding.stage_id ||
    (!recalculationRead &&
      (run.stages[binding.stage_id] !== 'running' ||
        run.state !== (binding.role === 'reviewer' ? 'roundtable' : binding.stage_id)))
  )
    throw new Error('Tool unavailable in current stage');
  const permitted = (ref: string) => {
    const obs = readEvidence(ref);
    return (
      binding.role === 'surfer' ||
      (binding.role === 'researcher' &&
        binding.variant === 'd1' &&
        'attempt_id' in obs.program &&
        obs.program.attempt_id === binding.attempt_id) ||
      view.evidenceScopes.get(binding.attempt_id)?.has(ref)
    );
  };
  if (tool === 'read_evidence' && 'id' in args) {
    if (
      !permitted(args.id) ||
      (binding.role !== 'surfer' &&
        !isDeepStrictEqual(view.attemptBindings.get(binding.attempt_id), binding))
    )
      throw new Error('Unknown evidence reference');
    return structuredClone(snapshotItem(readEvidence(args.id)));
  }
  if (tool === 'read_evidence' || 'id' in args) throw new Error('Invalid read arguments');
  if (binding.role !== 'surfer' && !(binding.variant === 'd1' && tool !== 'request_finish'))
    throw new Error('Tool unavailable in current stage');
  const { idempotency_key, ...submission } = args;
  if ('source_url' in submission && !publicSourceUrl(submission.source_url))
    throw new Error('Source URL not allowed');
  for (const ref of 'reason_refs' in submission ? submission.reason_refs : submission.evidence_refs)
    if (!permitted(ref)) throw new Error('Unknown evidence reference');
  const scoped = scopedKey(binding, idempotency_key);
  const type = types[tool];
  const prior = store.getByIdempotencyKey(scoped);
  if (prior) {
    const body = prior.payload as Record<string, Json>;
    if (
      prior.event_type !== type ||
      !isDeepStrictEqual(body.model_proposal ?? body.submission, submission)
    )
      throw new Error('Idempotency conflict');
    return receipt(prior);
  }
  const times = timestamps.get(workerKey(binding));
  if (times?.length === rateLimit && times[0]! > now - 60_000)
    throw new Error('Submission rate limit reached');
  const payload =
    tool === 'submit_evidence'
      ? { binding, model_proposal: submission, received_at: new Date(now).toISOString() }
      : { binding, submission };
  return receipt(
    store.append({
      stream_id: binding.run_id,
      event_type: type,
      idempotency_key: scoped,
      payload: z.json().parse(payload),
    }),
  );
}
