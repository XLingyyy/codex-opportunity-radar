import type { ValidationInput } from './validation-context.js';
import {
  positivePlatformCounter,
  validTransactionFields,
  type EvidenceAssessment,
} from '@radar/contracts';
export function intakeAssessment(id: string): EvidenceAssessment {
  return {
    evidence_id: id,
    verifier_version: 'intake-v1',
    taxonomy_version: 'v1',
    snapshot_id: null,
    basis_refs: [],
    schema_status: 'passed',
    capture_status: 'pending',
    quote_match_status: 'pending',
    semantic_status: 'pending',
    provenance_status: 'pending',
  };
}

export function supportsPaymentLevel(e: ValidationInput['evidence'][number], level: 'E2' | 'E3') {
  const p = e.model_proposal;
  if (!p || (level === 'E3' && e.external_relay)) return false;
  if (p.proposed_type === 'reported_transaction')
    return (
      validTransactionFields(p.transaction_fields, e.excerpt) ||
      (e.assessment?.provenance_status === 'independent' &&
        e.assessment.semantic_status === 'assessed' &&
        e.assessment.assessed_type === 'reported_transaction' &&
        e.assessment.quote_match_status === 'matched')
    );
  return (
    level === 'E2' &&
    (p.proposed_type === 'explicit_paid_request' ||
      p.proposed_type === 'buyer_budget' ||
      (p.proposed_type === 'platform_sales' &&
        positivePlatformCounter(p.platform_counter, e.excerpt)))
  );
}
