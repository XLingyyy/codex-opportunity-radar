import type {
  Binding,
  EvidenceAssessment,
  OperatingParameter,
  Rules,
  Run,
  SourceObservation,
} from '@radar/contracts';
import type { Results } from './role-data.js';

export interface ValidationInput {
  binding: Pick<Binding, 'role' | 'variant'>;
  evidence: {
    evidence_id: string;
    excerpt: string;
    source_url: string;
    assessment?: EvidenceAssessment;
    model_proposal?: Pick<
      SourceObservation['model_proposal'],
      'proposed_type' | 'buyer_voice' | 'transaction_fields' | 'platform_counter'
    > & { claimed_published_at?: string | null };
    received_at?: string;
    external_relay?: Extract<
      SourceObservation['program'],
      { external_relay: unknown }
    >['external_relay'];
  }[];
  relay_run?: boolean;
  user_params?: OperatingParameter[];
  hasOperatingScope?: boolean;
  trend_window?: Run['trend_window'];
  market?: Run['config']['market'];
  results: Results;
  rules: Rules;
  mode: 'deep_dive' | 'discovery';
}
export type Check = (ok: unknown, path: string, rule: string) => void;
