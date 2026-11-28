import {
  positivePlatformCounter,
  type RunConfig,
  type Run,
  type Envelope,
  type SourceObservation,
} from '@radar/contracts';
import { intakeAssessment } from './assessment.js';
export function evidenceReceipt(event: Envelope, evidence_id: string, received_at: string) {
  return {
    received_at,
    evidence_id,
    submission_id: event.event_id,
    committed_at: event.recorded_at,
    commit_seq: event.seq,
    observed_at: null,
    published_at: null,
    capture_id: null,
    captured_content: null,
    confirmed_source_url: null,
    content_hash: null,
    redaction_status: 'unknown' as const,
  };
}
export function evidenceListRow(obs: SourceObservation): Run['evidence'][number] {
  const p = obs.model_proposal;
  return {
    proposed_type: p.proposed_type,
    ...(p.proposed_type === 'trend_trigger' && {
      received_at: obs.program.received_at,
      published_at_claimed: p.claimed_published_at,
    }),
    ...(p.platform_counter && {
      platform_counter: p.platform_counter,
      sales_notice: '平台展示、未独立核实' as const,
    }),
    ...('external_relay' in obs.program && { external_relay: obs.program.external_relay }),
    evidence_id: obs.program.evidence_id,
    title:
      'external_relay' in obs.program ? p.excerpt.trim().slice(0, 512) : p.excerpt.slice(0, 512),
    domain: new URL(p.source_url).hostname,
    assessment: intakeAssessment(obs.program.evidence_id),
  };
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
    ...('external_relay' in item.program && { external_relay: item.program.external_relay }),
    assessment: intakeAssessment(item.program.evidence_id),
    verification_status: 'pending' as const,
  };
}
export function measureCoverage(evidence: SourceObservation[], targets: RunConfig['targets']) {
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
export function inTrendWindow(at: string, window: NonNullable<Run['trend_window']>) {
  const date = new Date(at).toLocaleDateString('sv-SE', { timeZone: window.timezone });
  return date >= window.start_date && date <= window.end_date;
}
