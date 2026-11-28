import {
  relayLimits,
  relayRequestSchema,
  relayResponseSchema,
  type RelayRequest,
  type RelayScope,
} from '@radar/contracts';
import { z } from 'zod';
import type { Projection } from './projection.js';
import { publicPageUrl } from './source-url.js';

export class RelayError extends Error {}
export function listRelayRequests(view: Projection, scope: RelayScope) {
  return [...view.relayRequests.values()]
    .filter((r) =>
      'run_id' in scope ? r.run_id === scope.run_id : r.opportunity_id === scope.opportunity_id,
    )
    .reverse();
}

const topics = [
  {
    match: /销量|已售|付款人数|人付款|平台计数|platform.sales|sales count|units sold/i,
    find: '查找商品页公开展示的付款人数或销量，照录计数文案。',
    fields: ['platform_counter'],
  },
  {
    match: /价格|单价|成交价|报价|预算|实付|定价|price|budget|pricing/i,
    find: '查找页面可见的报价、买方预算或实付价格，区分价格性质。',
    fields: ['price'],
  },
  {
    match: /买[方家]|付款|付费|询价|购买|成交记录|消费者|原话|buyer|payer|demand/i,
    find: '查找带页面位置的公开买方原话、付费意愿或询价记录。',
    fields: ['buyer_voice'],
  },
];
const pageTask = {
  match: /./,
  find: '查看指定公开页面，摘录与缺口直接相关的可见文字。',
  fields: [],
};
const commonFields = [
  'source_url',
  'excerpt',
  'locator',
  'published_at',
  'observed_at',
  'proposed_type',
];
const webAddress = /https?:\/\/[^\s<>"'）)\]】、，。；;]+/giu;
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
  const r = view.results.get(runId);
  const questions: RelayRequest['questions'] = [];
  const seen = new Set<string>();
  const blocked = r?.blockedPages ?? [];
  const runEvidence = new Set(run.evidence.map((e) => e.evidence_id));
  function add(
    origin: RelayRequest['questions'][number]['origin'],
    origin_ref: string,
    gap: string,
    refs: string[] = [],
    pages: string[] = [],
  ) {
    if (questions.length >= relayLimits.questions || /时薪|小时回报|hourly.return/i.test(gap))
      return;
    const urls = [
      ...(gap.match(webAddress) ?? []),
      ...pages,
      ...refs
        .filter((id) => runEvidence.has(id))
        .flatMap((id) => view.evidence.get(id)?.model_proposal.source_url ?? []),
    ];
    const safe = (page: string) => page.length <= 2048 && publicPageUrl(page, localHost);
    const explicit = [...new Set(urls.filter(safe))];
    const suggested_urls = (explicit.length ? explicit : [...new Set(blocked.filter(safe))]).slice(
      0,
      3,
    );
    const why = gap.replace(webAddress, '（页面）').trim().slice(0, 2048);
    if (!why) return;
    const relevant = topics.filter((t) => t.match.test(why));
    if (!relevant.length && explicit.length) relevant.push(pageTask);
    for (const topic of relevant) {
      const key = JSON.stringify([
        topic.find,
        why.normalize('NFKC').replace(/\s+/g, '').toLowerCase(),
        explicit,
      ]);
      if (seen.has(key) || questions.length >= relayLimits.questions) continue;
      seen.add(key);
      questions.push({
        question_id: 'Q' + (questions.length + 1),
        find: topic.find,
        why,
        origin,
        origin_ref,
        suggested_urls,
        return_fields: [...commonFields, ...topic.fields],
      });
    }
  }
  run.gaps.forEach((g, i) =>
    add(
      'reported_gap',
      'gap-' + (i + 1),
      g.description + ' · ' + g.next_action,
      r?.gapRefs?.get(i),
    ),
  );
  const card = run.research?.card;
  if (card) {
    add('card_gap', 'key_gap', card.gap);
    add(
      'cheapest_test',
      'cheapest_test',
      [card.cheapest_test, card.cheapest_test_details?.observe].filter(Boolean).join(' · '),
    );
  }
  for (const c of run.research?.claims ?? [])
    for (const gap of c.proposed.gaps)
      add('claim_gap', c.program.claim_id, gap, [...c.proposed.support, ...c.proposed.opposition]);
  for (const q of r?.review?.output.questions ?? [])
    for (const gap of q.gaps) add('review_gap', q.topic, gap, [...q.support, ...q.opposition]);
  for (const [i, page] of blocked.entries())
    add('blocked_page', 'page-' + (i + 1), '冲浪员未能读取该来源页面', [], [page]);
  if (!questions.length) throw new RelayError('这次运行没有可通过公开页面查证的缺口');
  const request = {
    format_version: 1 as const,
    request_id: crypto.randomUUID(),
    run_id: runId,
    opportunity_id: opportunity.opportunity_id,
    source_snapshot_id: snapshot.evidence_snapshot_id,
    source_content_hash: snapshot.content_hash,
    subject: opportunity.title,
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
