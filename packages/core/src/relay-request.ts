import {
  relayRequestSchema,
  relayResponseSchema,
  type RelayRequest,
  type RelayScope,
} from '@radar/contracts';
import { z } from 'zod';
import type { Projection } from './projection.js';
import { relayQuestions } from './relay-questions.js';

export class RelayError extends Error {}
export function listRelayRequests(view: Projection, scope: RelayScope) {
  return [...view.relayRequests.values()]
    .filter((r) =>
      'run_id' in scope ? r.run_id === scope.run_id : r.opportunity_id === scope.opportunity_id,
    )
    .reverse();
}

let responseFormat: string | undefined;

export function prepareRelayRequest(
  view: Projection,
  runId: string,
  template: readonly string[],
  localHost?: string,
): RelayRequest {
  const run = view.runs.get(runId);
  const snapshot = view.frozenInputs.get(runId);
  const opportunity =
    run?.config.opportunity_id && view.opportunities.get(run.config.opportunity_id);
  if (!run || run.state !== 'awaiting-decision' || !opportunity || !snapshot)
    throw new RelayError('需要选择已冻结证据并到达待决策阶段的运行');
  const { subject, questions } = relayQuestions(
    run,
    view.results.get(runId),
    opportunity.title,
    view.evidence,
    localHost,
  );
  if (!questions.length) throw new RelayError('这次运行没有可通过公开页面查证的缺口');
  const request = {
    format_version: 1 as const,
    request_id: crypto.randomUUID(),
    run_id: runId,
    opportunity_id: opportunity.opportunity_id,
    source_snapshot_id: snapshot.evidence_snapshot_id,
    source_content_hash: snapshot.content_hash,
    subject,
    questions,
  };
  responseFormat ??= JSON.stringify(z.toJSONSchema(relayResponseSchema), null, 2);
  const fields = {
    request_json: JSON.stringify(request, null, 2),
    response_schema_json: responseFormat,
  };
  const used = new Set<string>();
  const prompt = template.join('\n').replace(/\{\{([^{}]+)\}\}/g, (_, name: string) => {
    if (!Object.hasOwn(fields, name)) throw new Error('Unknown relay prompt placeholder');
    used.add(name);
    return fields[name as keyof typeof fields];
  });
  if (used.size !== Object.keys(fields).length) throw new Error('Incomplete relay prompt template');
  return relayRequestSchema.parse({ ...request, prompt });
}
