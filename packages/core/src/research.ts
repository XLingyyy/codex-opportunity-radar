import { createHash } from 'node:crypto';
import { type SourceObservation, type SurfResult } from '@radar/contracts';
import { canonicalSource, excerptKey } from './source-url.js';
import { snapshotItem, measureCoverage, inTrendWindow } from './evidence.js';
export { snapshotItem, measureCoverage, inTrendWindow } from './evidence.js';
import type { ScheduledRun } from './schedule-view.js';

export function contentHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function researchEvidence(
  runId: string,
  observations: Iterable<SourceObservation>,
  distinctBy: 'source' | 'excerpt',
) {
  const unique = new Map<string, SourceObservation>();
  for (const item of observations) {
    if (
      item.program.run_id !== runId ||
      !('stage_id' in item.program) ||
      item.program.stage_id !== 'surfing'
    )
      continue;
    const { source_url, excerpt } = item.model_proposal;
    const key =
      distinctBy === 'source' ? canonicalSource(source_url) : excerptKey(source_url, excerpt);
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()];
}
export function snapshotMatches(
  items: ReturnType<typeof snapshotItem>[],
  expected: string,
  legacy: boolean,
) {
  if (contentHash(items) === expected) return true;
  return (
    legacy &&
    contentHash(
      items.map(({ evidence_id, source_url, excerpt, locator, language, verification_status }) => ({
        evidence_id,
        source_url,
        excerpt,
        locator,
        language,
        verification_status,
      })),
    ) === expected
  );
}
export function trendCoverage(current: ScheduledRun, evidence: SourceObservation[]) {
  const window = current.run.trend_window;
  if (
    !window ||
    current.run.config.mode !== 'discovery' ||
    current.run.config.discovery_lens === 'demand'
  )
    return {};
  const queries = new Set<string>();
  for (const attempt of current.attempts) {
    const artifact = attempt.end?.artifact;
    if (artifact?.role !== 'surfer') continue;
    for (const q of artifact.output.queries)
      if (q.query_role === 'recent_trend' && q.result !== 'not_run')
        queries.add(JSON.stringify([q.channel, q.text]));
  }
  return {
    trend_queries: queries.size,
    trend_sources: evidence.filter(
      (e) =>
        e.model_proposal.proposed_type === 'trend_trigger' &&
        inTrendWindow(e.model_proposal.claimed_published_at ?? e.program.received_at, window),
    ).length,
  };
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
    coverage: { ...coverage, ...trendCoverage(current, evidence) },
    new_qualified,
    stagnant,
    gaps: [...gaps, ...new Set(current.run.gaps.map((gap) => gap.next_action))],
    result: outcome ? { outcome, coverage_met } : null,
  };
}
