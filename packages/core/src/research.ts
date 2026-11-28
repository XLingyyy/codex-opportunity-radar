import { createHash } from 'node:crypto';
import { positivePlatformCounter, type SourceObservation, type SurfResult } from '@radar/contracts';
import type { ScheduledRun } from './schedule-view.js';

export function contentHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
// The snapshot is reconstructed from immutable submissions in their commit order.
import { intakeAssessment } from './assessment.js';
export function snapshotItem(item: SourceObservation) {
  const { source_url, excerpt, locator, language } = item.model_proposal;
  return {
    evidence_id: item.program.evidence_id,
    source_url,
    excerpt,
    locator,
    language,
    context: item.model_proposal.context ?? null,
    domain: new URL(source_url).hostname,
    channel: item.model_proposal.source_channel ?? null,
    model_proposal: {
      proposed_type: item.model_proposal.proposed_type,
      ...(item.model_proposal.buyer_voice && { buyer_voice: item.model_proposal.buyer_voice }),
      ...(item.model_proposal.transaction_fields && {
        transaction_fields: item.model_proposal.transaction_fields,
      }),
      ...(item.model_proposal.platform_counter && {
        platform_counter: item.model_proposal.platform_counter,
      }),
      proposed_claim: item.model_proposal.proposed_claim ?? null,
      claimed_published_at: item.model_proposal.claimed_published_at ?? null,
      claimed_observed_at: item.model_proposal.claimed_observed_at ?? null,
    },
    ...(item.model_proposal.proposed_type === 'trend_trigger' && {
      received_at: item.program.received_at,
    }),
    ...(item.model_proposal.proposed_type === 'platform_sales' && {
      sales_notice: '平台展示、未独立核实' as const,
    }),
    published_at: item.program.published_at,
    observed_at: item.program.observed_at,
    assessment: intakeAssessment(item.program.evidence_id),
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
export function researchEvidence(
  runId: string,
  observations: Iterable<SourceObservation>,
  distinctBy: 'source' | 'excerpt',
) {
  const unique = new Map<string, SourceObservation>();
  for (const item of observations) {
    if (item.program.run_id !== runId || item.program.stage_id !== 'surfing') continue;
    const url = canonicalSource(item.model_proposal.source_url);
    const key = distinctBy === 'source' ? url : JSON.stringify([url, item.model_proposal.excerpt]);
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
export function measureCoverage(
  evidence: SourceObservation[],
  targets: ScheduledRun['run']['config']['targets'],
) {
  const channels = new Set<string>();
  let buyers = 0;
  let counterevidence = 0;
  for (const { model_proposal: proposal } of evidence) {
    if (proposal.source_channel) channels.add(proposal.source_channel);
    if (
      ['explicit_paid_request', 'reported_transaction', 'buyer_budget'].includes(
        proposal.proposed_type,
      ) ||
      (proposal.proposed_type === 'platform_sales' &&
        positivePlatformCounter(proposal.platform_counter, proposal.excerpt))
    )
      buyers++;
    if (proposal.proposed_type === 'counterevidence') counterevidence++;
  }
  const coverage = { sources: evidence.length, channels: channels.size, buyers, counterevidence };
  const gaps = (Object.keys(coverage) as (keyof typeof coverage)[])
    .filter((key) => coverage[key] < targets[key])
    .map((key) => key + ' ' + coverage[key] + '/' + targets[key]);
  return { coverage, gaps };
}
export function inTrendWindow(
  at: string,
  window: NonNullable<ScheduledRun['run']['trend_window']>,
) {
  const date = new Date(at).toLocaleDateString('sv-SE', { timeZone: window.timezone });
  return date >= window.start_date && date <= window.end_date;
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
