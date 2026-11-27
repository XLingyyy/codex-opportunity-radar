import { runSchema, type Run } from './api.js';
import type { RunConfig } from './domain.js';
import { assignment } from './slices.js';
const zero = { sources: 0, channels: 0, buyers: 0, counterevidence: 0 };
export function newRun(run_id: string, config: RunConfig, started_at: string): Run {
  const lens = config.mode === 'discovery' ? (config.discovery_lens ?? 'combined') : undefined;
  const end = new Date(new Date(started_at).getTime() + 8 * 3600000);
  const days = 14;
  return runSchema.parse({
    trend_window: {
      end_date: end.toISOString().slice(0, 10),
      start_date: new Date(end.getTime() - (days - 1) * 86400000).toISOString().slice(0, 10),
      days,
      timezone: 'Asia/Shanghai',
    },
    run_id,
    config: lens ? { ...config, discovery_lens: lens } : config,
    started_at,
    state: 'planned',
    stages: {
      surfing: 'pending',
      roundtable: 'pending',
      'blind-review': 'pending',
      digesting: 'pending',
      'launch-research': 'pending',
      'awaiting-decision': 'pending',
    },
    coverage: zero,
    surf_result: null,
    elapsed_seconds: 0,
    gaps: [],
    evidence: [],
    research: null,
    logs: [],
    workers: Array.from({ length: config.surfers }, (_, i) => ({
      worker_id: 'surfer-' + (i + 1),
      model: config.profiles.surfer.model,
      assignment: assignment(i, config.surfers, lens),
      status: 'pending',
      round: 0,
      coverage: zero,
      new_qualified: 0,
      evidence_ids: [],
      message: null,
    })),
  });
}
