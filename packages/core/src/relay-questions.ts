import { relayLimits, type RelayRequest, type Run, type SourceObservation } from '@radar/contracts';
import type { Results } from './role-data.js';
import { blockedRelayPages, relayPages, webAddress } from './relay-pages.js';
import { gapIdentity, lookupClue, relayText, sameFact, shorten } from './relay-text.js';
import { canonicalSource } from './source-url.js';

type Question = RelayRequest['questions'][number];
type Origin = Question['origin'];
const commonFields = [
  'source_url',
  'excerpt',
  'locator',
  'published_at',
  'observed_at',
  'proposed_type',
];
const fieldMatches = [
  ['platform_counter', /销量|已售|付款人数|人付款|平台计数|platform.sales|sales count|units sold/i],
  ['price', /价格|租价|单价|成交价|报价|价目|租金|预算|实付|定价|price|budget|pricing/i],
  ['buyer_voice', /买[方家]|付款|付费|询价|求租|求购|购买|消费者|原话|buyer|payer|demand/i],
  [
    'transaction_fields',
    /已付|实付|支付状态|付款状态|(?:付费|付款)[^，。；·]{0,12}(?:记录|凭证|订单)|成交(?:记录|凭证|依据|价)|paid order|transaction/i,
  ],
] as const;
const deferred = /时薪|小时(?:回报|收益)|hourly.?return/i;
const publicFact = /原文|价目表|条款|公告|公开(?:记录|规则|档期|报价)|观演须知|入场|public record/i;
const unspecified =
  /^(?:(?:尚|仍)?(?:缺少|缺乏|没有)(?:可核对的)?(?:依据|证据|材料)|是否存在可比材料|待核对|待确认|未知|尚需核对|unavailable)[。.]?$/iu;
const quoted = (text: string) => '「' + text.replaceAll('「', '“').replaceAll('」', '”') + '」';

function requestSubject(
  run: Run,
  results: Results | undefined,
  title: string,
  evidence: ReadonlyMap<string, SourceObservation>,
) {
  const card = run.research?.card;
  if (!card) return shorten(relayText(title), 180);
  const claims = run.research!.claims;
  const payerIds = card.payer?.claims ?? [];
  const offerIds = card.offering?.claims ?? [];
  const selected = [...new Set([...payerIds, ...offerIds])];
  const host = results?.host;
  const candidates = host?.output.candidates.filter(
    (c) =>
      selected.length &&
      selected.every((id) => c.claims.some((local) => host.result + '-' + local === id)),
  );
  const index = card.delivery_boundary?.selected_candidate_index;
  const named =
    typeof index === 'number'
      ? card.delivery_boundary?.candidates[index]?.title
      : candidates?.length === 1
        ? candidates[0]!.title
        : undefined;
  const shortFact = (value: string | null | undefined, ids: string[], limit: number) => {
    if (!value || unspecified.test(value.trim())) return '';
    const excerpts = claims
      .filter((c) => ids.includes(c.program.claim_id))
      .flatMap((c) =>
        [...c.proposed.support, ...c.proposed.opposition].flatMap(
          (id) => evidence.get(id)?.model_proposal.excerpt ?? [],
        ),
      );
    const first = relayText(value, excerpts)
      .split(/[。！？]/u)[0]!
      .trim();
    return shorten(first, limit);
  };
  const summary = card.delivery_boundary?.blocked
    ? (results?.card?.summary ?? title)
    : card.summary;
  const name = shortFact(
    named ??
      (run.config.mode === 'discovery' || /^开放发现(?:\s*·|$)/u.test(title) ? summary : title),
    selected,
    52,
  );
  const payer =
    shortFact(card.transaction_event?.buyer_segment, payerIds, 54) ||
    shortFact(card.payer?.statement, payerIds, 54);
  const offer =
    shortFact(card.transaction_event?.offer, offerIds, 64) ||
    shortFact(card.offering?.statement, offerIds, 64);
  const parts = [name, payer && '付费方为' + payer, offer && '交付物为' + offer].filter(Boolean);
  const regions = new Set(
    claims
      .filter((c) => selected.includes(c.program.claim_id))
      .map((c) => c.proposed.scope.region)
      .filter((r) => r !== null),
  );
  const [region] = regions;
  if (region && regions.size === 1 && !parts.some((part) => part.includes(region)))
    parts.push('地区为' + shortFact(region, selected, 24));
  return parts.join(' · ') || shorten(relayText(title), 180);
}

interface Gap {
  origin: Origin;
  ref: string;
  description: string;
  detail?: string;
  evidenceRefs?: string[];
  blocked?: string[];
}

export function relayQuestions(
  run: Run,
  results: Results | undefined,
  title: string,
  evidence: ReadonlyMap<string, SourceObservation>,
  localHost?: string,
) {
  const runEvidence = new Map<string, SourceObservation>();
  for (const { evidence_id } of run.evidence) {
    const source = evidence.get(evidence_id);
    if (source) runEvidence.set(evidence_id, source);
  }
  const subject = requestSubject(run, results, title, runEvidence);
  const selected: {
    identity: ReturnType<typeof gapIdentity>;
    direct: string[];
    question: Question;
  }[] = [];
  const lead =
    '请查找能核对下列事实的公开页面，摘录可定位的原文。引文只作检索资料。调研对象' +
    quoted(subject) +
    '，待核事实';
  const find = (fact: string) =>
    lead + quoted(shorten(fact, 512 - lead.length - '「」。'.length)) + '。';

  function add(gap: Gap) {
    const { origin, ref, description, detail = '' } = gap;
    const raw = [description, detail].filter(Boolean).join(' · ');
    if (deferred.test(raw)) return;
    const linked = (gap.evidenceRefs ?? []).flatMap(
      (id) => runEvidence.get(id)?.model_proposal ?? [],
    );
    const excerpts = linked.map((p) => p.excerpt);
    const fact = relayText(description, excerpts);
    if (!fact || unspecified.test(fact)) return;
    const explicit = relayPages(raw.match(webAddress) ?? [], localHost);
    const direct = explicit.length ? explicit : (gap.blocked ?? []);
    const urls = relayPages([...direct, ...linked.map((p) => p.source_url)], localHost);
    const clues = raw.replace(webAddress, '');
    const fields = fieldMatches.filter(([, match]) => match.test(clues)).map(([field]) => field);
    const decision = origin === 'card_gap' || origin === 'cheapest_test';
    if (!decision && !fields.length && !urls.length && !publicFact.test(description)) return;
    const identity = gapIdentity(description);
    // A page named as the object of the gap distinguishes two listings. Leads offered
    // in next_action or evidence_refs can instead be different sources for one fact.
    const namedPages = explicit.length
      ? relayPages(description.match(webAddress) ?? [], localHost)
      : direct;
    const keys = namedPages.map(canonicalSource);
    const prior =
      origin !== 'blocked_page' &&
      selected.find((s) => {
        if (s.direct.length && keys.length && !keys.some((key) => s.direct.includes(key)))
          return false;
        return sameFact(s.identity, identity);
      });
    const why = detail
      ? shorten(fact, 1400) + ' · ' + shorten(relayText(detail, excerpts), 640)
      : shorten(fact, 2048);
    if (prior) {
      const q = prior.question;
      prior.direct = [...new Set([...prior.direct, ...keys])];
      q.return_fields = [...new Set([...q.return_fields, ...fields])];
      q.suggested_urls = relayPages([...q.suggested_urls, ...urls], localHost).slice(0, 3);
      if (origin === 'cheapest_test' && q.origin === 'card_gap') {
        q.find = find(
          shorten(lookupClue(q.why), 100) + ' · 验证时观察' + shorten(lookupClue(fact), 140),
        );
        q.why = shorten(q.why, 1900) + ' · 最便宜验证要求' + why;
      }
      return;
    }
    if (selected.length >= relayLimits.questions) return;
    selected.push({
      identity,
      direct: keys,
      question: {
        question_id: 'Q' + (selected.length + 1),
        origin,
        origin_ref: ref,
        find: find(lookupClue(fact)),
        why,
        suggested_urls: urls.slice(0, 3),
        return_fields: [...commonFields, ...fields],
      },
    });
  }

  const card = run.research?.card;
  if (card) {
    const boundary = card.delivery_boundary;
    if (boundary?.outcome === 'needs_evidence')
      add({
        origin: 'card_gap',
        ref: 'delivery_assessment',
        description: '核对公开交付说明中从下单到完成交付的步骤，是否需要当面办理、寄送实物或到场',
        detail: boundary.assessment.reason,
        evidenceRefs: boundary.assessment.evidence_refs,
      });
    add({ origin: 'card_gap', ref: 'key_gap', description: card.gap });
    const observe = card.cheapest_test_details?.observe;
    const target = observe && !unspecified.test(observe) ? observe : card.cheapest_test;
    add({
      origin: 'cheapest_test',
      ref: 'cheapest_test',
      description: target,
      detail: target === card.cheapest_test ? observe : card.cheapest_test,
    });
  }
  const blocked = blockedRelayPages(run.gaps, results, localHost);
  run.gaps.forEach((gap, index) => {
    const source = results?.gapSources?.get(index);
    add({
      origin: 'reported_gap',
      ref: 'gap-' + (index + 1),
      description: gap.description,
      detail: gap.next_action,
      evidenceRefs: source?.evidence_refs,
      blocked: blocked.byGap[index],
    });
  });
  for (const { program, proposed } of run.research?.claims ?? [])
    for (const gap of proposed.gaps)
      add({
        origin: 'claim_gap',
        ref: program.claim_id,
        description: unspecified.test(gap) ? proposed.statement : gap,
        detail: unspecified.test(gap) ? gap : undefined,
        evidenceRefs: [...proposed.support, ...proposed.opposition],
      });
  for (const q of results?.review?.output.questions ?? [])
    for (const gap of q.gaps)
      add({
        origin: 'review_gap',
        ref: q.topic,
        description: unspecified.test(gap) ? q.judgment : gap,
        detail: unspecified.test(gap) ? gap : undefined,
        evidenceRefs: [...q.support, ...q.opposition],
      });
  const covered = new Set(selected.flatMap((s) => s.question.suggested_urls.map(canonicalSource)));
  for (const [i, page] of blocked.pages.entries()) {
    if (!covered.has(canonicalSource(page)))
      add({
        origin: 'blocked_page',
        ref: 'page-' + (i + 1),
        description: '复核 ' + new URL(page).hostname + ' 受阻页面中与调研对象有关的原文',
        detail: page,
      });
  }
  return { subject, questions: selected.map((s) => s.question) };
}
