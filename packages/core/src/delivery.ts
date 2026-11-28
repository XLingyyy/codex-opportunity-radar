import type {
  DeliveryBoundary,
  DeliveryMode,
  StoredEditorCard,
  StoredHostOutput,
} from '@radar/contracts';

type Candidates = StoredHostOutput['candidates'];
function excluded(mode: DeliveryMode, candidate: Candidates[number]) {
  return mode === 'online_only' && candidate.delivery_assessment?.status === 'requires_offline';
}

export function eligibleCandidateIndices(mode: DeliveryMode, candidates: Candidates) {
  const online = candidates.flatMap((candidate, index) =>
    candidate.delivery_assessment?.status === 'fully_online' ? [index] : [],
  );
  if (mode === 'online_only' && online.length) return online;
  return candidates.flatMap((candidate, index) => (excluded(mode, candidate) ? [] : [index]));
}

export function deliveryCandidates(
  mode: DeliveryMode,
  candidates: Candidates,
): DeliveryBoundary['candidates'] {
  return candidates.map((candidate) => ({
    title: candidate.title,
    assessment: candidate.delivery_assessment ?? null,
    excluded: excluded(mode, candidate),
  }));
}

export function projectDeliveryBoundary(
  mode: DeliveryMode,
  candidates: DeliveryBoundary['candidates'],
  card: StoredEditorCard,
): DeliveryBoundary | undefined {
  if (card.delivery_assessment === undefined) return undefined; // No judgment on a historical card.
  const index = card.selected_candidate_index ?? null;
  const assessment =
    (index === null ? null : candidates[index]?.assessment) ?? card.delivery_assessment;
  if (!assessment) return undefined;
  let outcome: DeliveryBoundary['outcome'] = 'allowed';
  let message = null;
  if (mode === 'online_only' && assessment.status === 'requires_offline') {
    outcome = 'outside_boundary';
    message = '超出交付边界';
  } else if (mode === 'online_only' && assessment.status === 'unknown') {
    outcome = 'needs_evidence';
    message = '交付待补证';
  }
  return {
    kind: 'inferred',
    assessment,
    selected_candidate_index: index,
    candidates,
    outcome,
    blocked: outcome !== 'allowed',
    message,
  };
}
