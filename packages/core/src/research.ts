import { createHash } from 'node:crypto';
import type { SourceObservation, SurfResult } from '@radar/contracts';
import type { ScheduledRun } from './schedule-view.js';

export function contentHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
// The snapshot is reconstructed from immutable submissions in their commit order.
export function snapshotItem(item: SourceObservation) {
  const { source_url, excerpt, locator, language } = item.model_proposal;
  return {
    evidence_id: item.program.evidence_id,
    source_url,
    excerpt,
    locator,
    language,
    verification_status: 'pending' as const,
  };
}
function canonicalSource(raw: string) {
  const url = new URL(raw);
  url.hash = '';
  for (const key of [...url.searchParams.keys()])
    if (/^utm_(source|medium|campaign|term|content|id)$|^(gclid|fbclid)$/i.test(key))
      url.searchParams.delete(key);
  url.search = url.searchParams.toString();
  return url.href;
}
export function researchEvidence(runId: string, observations: Iterable<SourceObservation>) {
  const unique = new Map<string, SourceObservation>();
  for (const item of observations) {
    if (item.program.run_id !== runId || item.program.stage_id !== 'surfing') continue;
    const url = canonicalSource(item.model_proposal.source_url);
    if (!unique.has(url)) unique.set(url, item);
  }
  return [...unique.values()];
}
export function measureCoverage(
  evidence: SourceObservation[],
  targets: ScheduledRun['run']['config']['targets'],
) {
  const channels = new Set<string>();
  let buyers = 0;
  let counterevidence = 0;
  for (const { model_proposal: proposal } of evidence) {
    if (proposal.source_channel) channels.add(proposal.source_channel);
    if (['explicit_paid_request', 'reported_transaction'].includes(proposal.proposed_type))
      buyers++;
    if (proposal.proposed_type === 'counterevidence') counterevidence++;
  }
  const coverage = { sources: evidence.length, channels: channels.size, buyers, counterevidence };
  const gaps = (Object.keys(coverage) as (keyof typeof coverage)[])
    .filter((key) => coverage[key] < targets[key])
    .map((key) => key + ' ' + coverage[key] + '/' + targets[key]);
  return { coverage, gaps };
}
export function evaluateRound(
  current: ScheduledRun,
  evidence: SourceObservation[],
  outcomes: string[],
) {
  const { coverage, gaps } = measureCoverage(evidence, current.run.config.targets);
  const previous = current.rounds.at(-1);
  const round = current.rounds.length + 1;
  const new_qualified = evidence.length - (previous?.coverage.sources ?? 0);
  const stagnant = new_qualified === 0 ? (previous?.stagnant ?? 0) + 1 : 0;
  const coverage_met = gaps.length === 0;
  let outcome: SurfResult['outcome'] | undefined;
  if (coverage_met) outcome = 'covered';
  else if (outcomes.every((status) => status === 'failed')) outcome = 'failed';
  else if (outcomes.every((status) => status === 'blocked' || status === 'failed'))
    outcome = 'blocked';
  else if (
    round >= current.run.config.max_rounds ||
    stagnant >= current.run.config.max_stagnant_rounds
  )
    outcome = 'exhausted';
  return {
    round,
    coverage,
    new_qualified,
    stagnant,
    gaps: [...gaps, ...new Set(current.run.gaps.map((gap) => gap.next_action))],
    result: outcome ? { outcome, coverage_met } : null,
  };
}
