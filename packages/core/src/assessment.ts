import type { EvidenceAssessment } from '@radar/contracts';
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
