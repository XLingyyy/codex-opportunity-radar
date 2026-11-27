import {
  roleArtifactSchema,
  positivePlatformCounter,
  validTransactionFields,
  roleKey,
  roleSchemas,
  reviewTopics,
  editorMetrics,
  formulas,
  type OperatingParameter,
  type Binding,
  type Artifact,
  type HostOutput,
  type Rules,
  type ReviewerOutput,
  type LaunchEconomicsD2,
  type EvidenceAssessment,
  type SourceObservation,
  type Run,
  type EditorCard,
} from '@radar/contracts';
import { questions, registeredClaims, walkObjects, type Results } from './role-data.js';
import { evidenceNumber, pinnedCandidate } from './economics-inputs.js';
import { inTrendWindow } from './research.js';
import { numericMentions } from './numeric-text.js';
import { inputUnit, computeMetrics } from './metrics.js';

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
  }[];
  user_params?: OperatingParameter[];
  hasOperatingScope?: boolean;
  trend_window?: Run['trend_window'];
  results: Results;
  rules: Rules;
  mode: 'deep_dive' | 'discovery';
}
type Check = (ok: unknown, path: string, rule: string) => void;
function references(a: Artifact, c: ValidationInput, check: Check) {
  const evidence = new Set(c.evidence.map((e) => e.evidence_id)),
    claims = new Set(registeredClaims(c.results.host).map((x) => x.claim_id));
  const local = new Set(a.role === 'host' ? a.output.claims.map((x) => x.local_id) : []);
  const assumptions = new Set(c.rules.cost_assumptions.map((x) => x.assumption_id)),
    qs = new Set(questions(c.results.card).map((x) => x.question_id));
  walkObjects(a.output, (o, path) => {
    for (const [key, v] of Object.entries(o)) {
      const ids = Array.isArray(v) ? v : [v];
      let permitted: Set<string> | undefined;
      if (['evidence_id', 'evidence_ids', 'evidence_refs', 'support', 'opposition'].includes(key))
        permitted = evidence;
      if (key === 'basis' && Array.isArray(v))
        permitted =
          a.role === 'editor' && ('result' in o || 'tier' in o)
            ? new Set([...claims, ...evidence])
            : evidence;
      if (key === 'claims' && Array.isArray(v) && v.every((x) => typeof x === 'string'))
        permitted = a.role === 'host' ? local : claims;
      if (['a', 'b', 'claim'].includes(key)) permitted = local;
      if (key === 'assumption_id') permitted = assumptions;
      if (key === 'question_id') permitted = qs;
      const field = path ? path + '.' + key : key;
      if (key === 'ref') {
        if (o.source === 'user_param')
          check(
            c.user_params?.some((p) => p.param_id === v),
            field,
            'unknown user parameter',
          );
        if (o.source === 'evidence') permitted = evidence;
        if (o.source === 'cost_assumption') permitted = assumptions;
      }
      if (permitted)
        ids.forEach((id, i) =>
          check(
            id === null || permitted.has(id),
            Array.isArray(v) ? field + '[' + i + ']' : field,
            'reference outside stage input',
          ),
        );
    }
  });
}
function claimStatus(
  c: HostOutput['claims'][number] | ReviewerOutput['questions'][number],
  input: ValidationInput,
  check: Check,
  resolved = false,
) {
  const path = 'local_id' in c ? 'claims[' + c.local_id + ']' : 'questions[topic=' + c.topic + ']';
  switch (c.status) {
    case 'source_statement_checked':
      return check(c.support.length, path, 'source_statement_checked requires support');
    case 'inferred':
      return check(c.assumptions.length, path, 'inferred requires assumptions');
    case 'unknown':
      return check(c.gaps.length, path, 'unknown requires gaps');
    case 'disputed':
      check(c.support.length, path, 'disputed requires support');
      return check(c.opposition.length, path, 'disputed requires opposition');
    case 'corroborated': {
      const domains = input.evidence
        .filter((e) => c.support.includes(e.evidence_id))
        .map((e) => new URL(e.source_url).hostname.replace(/\.$/, ''));
      check(new Set(domains).size >= 2, path, 'corroborated requires two distinct source domains');
      check(
        !c.opposition.length || resolved,
        path,
        'local_id' in c
          ? 'corroborated requires resolved opposition'
          : 'corroborated requires empty opposition',
      );
    }
  }
}
function checkEconomics(d: LaunchEconomicsD2, c: ValidationInput, check: Check) {
  const seen = new Set<string>();
  for (const [i, row] of d.inputs.entries()) {
    const path = 'inputs[' + i + ']';
    const key = row.formula_id + '/' + row.input;
    check(!seen.has(key), path, 'duplicate formula input');
    check(
      (formulas[row.formula_id] as readonly string[]).includes(row.input),
      path,
      'unknown formula input',
    );
    seen.add(key);
    for (const [j, v] of row.candidates.entries()) {
      const candidate = path + '.candidates[' + j + ']';
      check(v.unit === inputUnit(row.input), candidate + '.unit', 'input unit mismatch');
      if (c.user_params?.length && Object.hasOwn(formulas, row.input))
        check(
          v.source === 'missing',
          candidate,
          'derived input is computed by the program; use missing',
        );
      if (v.source === 'missing') {
        check(
          v.ref === null && v.value === null && v.conversion === null,
          candidate,
          'invalid missing input',
        );
        continue;
      }
      check(
        v.ref &&
          v.value !== null &&
          Number.isSafeInteger(v.value) &&
          (row.input === 'net_contribution_v1' || v.value >= 0),
        candidate,
        'invalid numeric candidate',
      );
      if (v.source === 'evidence') {
        const cited = c.evidence.find((e) => e.evidence_id === v.ref);
        if (cited && Number.isSafeInteger(v.value))
          check(
            evidenceNumber(v, cited.excerpt),
            candidate,
            'value or conversion absent from excerpt. Use the cited unit and an allowed conversion or mark missing',
          );
      }
      if (v.source === 'user_param') {
        const parameter = c.user_params?.find((p) => p.param_id === v.ref);
        check(
          parameter &&
            parameter.param_id === row.input &&
            parameter.unit === v.unit &&
            parameter.value === v.value &&
            v.conversion === null,
          candidate,
          'user parameter must match the pinned input, value and unit',
        );
      }
      if (v.source === 'cost_assumption') {
        const pin = pinnedCandidate(row.input, c.rules);
        check(
          pin &&
            pin.ref === v.ref &&
            pin.value === v.value &&
            pin.unit === v.unit &&
            v.conversion === null,
          candidate,
          'invalid pinned cost assumption. Copy the pinned candidate for this input or mark missing',
        );
      }
    }
  }
  for (const id of Object.keys(formulas) as (keyof typeof formulas)[]) {
    for (const input of formulas[id])
      check(
        seen.has(id + '/' + input),
        'inputs[' + id + '/' + input + ']',
        'missing formula input row',
      );
  }
  try {
    const privateInputs = !!c.user_params?.length;
    const metrics = computeMetrics(d, privateInputs);
    const missing = metrics.flatMap((m) => m.missing_inputs);
    if (!privateInputs && !c.hasOperatingScope)
      return { ...d, status: missing.length ? ('insufficient_inputs' as const) : d.status };
    // Preserve the raw artifact for the text and link checks before publishing the canonical result.
    return {
      ...d,
      notes: [],
      missing_user_inputs: [...new Set(missing)],
      status: missing.length ? ('insufficient_inputs' as const) : ('completed' as const),
    };
  } catch {
    check(false, 'inputs', 'computed record exceeds contract');
  }
}
function checkMotives(
  motives: HostOutput['buyer_motives'],
  path: string,
  c: ValidationInput,
  check: Check,
) {
  for (const [index, motive] of motives.entries()) {
    const row = path + '[' + index + ']';
    const evidence = c.evidence.find((e) => e.evidence_id === motive.evidence_id);
    const voice = evidence?.model_proposal?.buyer_voice;
    check(
      voice && voice.quote.includes(motive.quote) && evidence?.excerpt.includes(motive.quote),
      row + '.quote',
      'quote must match the cited buyer excerpt',
    );
    if (motive.status === 'source_statement_checked') {
      check(
        voice?.kind === 'reason' && voice.quote === motive.quote,
        row,
        'source statement requires the complete stated reason',
      );
      check(
        motive.assumption === null,
        row + '.assumption',
        'source statement cannot introduce assumptions',
      );
    } else check(motive.assumption?.trim(), row + '.assumption', 'inferred requires an assumption');
  }
}
function checkVariants(variants: HostOutput['compliant_variants'], check: Check) {
  for (const [i, v] of variants.entries())
    for (const key of ['payer', 'offering', 'rationale'] as const)
      check(
        !/[\p{N}零〇一二两三四五六七八九十百千万亿半壹贰叁肆伍陆柒捌玖拾佰仟萬億兩]|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/iu.test(
          v[key],
        ),
        'compliant_variants[' + i + '].' + key,
        'variant must be number-free',
      );
}
function checkPayment(level: EditorCard['evidence_level'], c: ValidationInput, check: Check) {
  if (level.level < 'E2') return;
  const basis = c.evidence.filter((e) => level.basis.includes(e.evidence_id));
  const qualified = basis.some((e) => {
    const p = e.model_proposal;
    if (!p) return false;
    if (p.proposed_type === 'reported_transaction')
      return (
        validTransactionFields(p.transaction_fields, e.excerpt) ||
        (e.assessment?.provenance_status === 'independent' &&
          e.assessment.semantic_status === 'assessed' &&
          e.assessment.assessed_type === 'reported_transaction' &&
          e.assessment.quote_match_status === 'matched')
      );
    return (
      level.level === 'E2' &&
      (p.proposed_type === 'explicit_paid_request' ||
        p.proposed_type === 'buyer_budget' ||
        (p.proposed_type === 'platform_sales' &&
          positivePlatformCounter(p.platform_counter, e.excerpt)))
    );
  });
  check(
    qualified,
    'evidence_level.basis',
    level.level === 'E3'
      ? 'E3 requires transaction fields or independent transaction confirmation'
      : 'E2 requires payment evidence',
  );
}
function structure(a: Artifact, c: ValidationInput, check: Check) {
  switch (a.role) {
    case 'surfer':
      return;
    case 'host': {
      const h = a.output;
      checkMotives(h.buyer_motives, 'buyer_motives', c, check);
      h.candidates.forEach((v, i) =>
        checkMotives(v.buyer_motives, 'candidates[' + i + '].buyer_motives', c, check),
      );
      checkVariants(h.compliant_variants, check);
      const seen = new Set<string>();
      for (const claim of h.claims) {
        check(!seen.has(claim.local_id), 'claims[' + claim.local_id + ']', 'duplicate local ID');
        seen.add(claim.local_id);
        const conflicts = h.conflicts.filter(
          (x) => x.a === claim.local_id || x.b === claim.local_id,
        );
        claimStatus(
          claim,
          c,
          check,
          conflicts.length > 0 && conflicts.every((x) => x.resolution === 'resolved'),
        );
      }
      h.conflicts.forEach((x, i) =>
        check(x.a !== x.b, 'conflicts[' + i + ']', 'conflict requires different claims'),
      );
      check(
        c.mode === 'discovery' || !h.candidates.length,
        'candidates',
        'requires discovery mode',
      );
      return;
    }
    case 'reviewer': {
      const r = a.output;
      checkMotives(r.buyer_motives, 'buyer_motives', c, check);
      checkPayment(r.evidence_level, c, check);
      check(
        r.evidence_level.level <= c.rules.max_ai_evidence_level,
        'evidence_level.level',
        'exceeds pinned AI cap',
      );
      for (const topic of reviewTopics.options)
        check(
          r.questions.filter((q) => q.topic === topic).length === 1,
          'questions[topic=' + topic + ']',
          'topic must appear exactly once',
        );
      for (const q of r.questions) claimStatus(q, c, check);
      check(
        r.evidence_level.level === 'E0' || r.evidence_level.basis.length,
        'evidence_level.basis',
        'level requires basis',
      );
      for (const [k, v] of Object.entries(r.veto)) {
        check(v.result !== 'fail' || v.note?.trim(), 'veto.' + k, 'fail requires a reason');
        check(v.result !== 'pass' || v.basis.length, 'veto.' + k, 'pass requires basis');
      }
      for (const [i, cost] of c.rules.cost_assumptions.entries())
        check(
          r.cost_assumption_checks.filter((x) => x.assumption_id === cost.assumption_id).length ===
            1,
          'cost_assumption_checks',
          'expected one check for pinned assumption at index ' + i,
        );
      check(
        r.cost_assumption_checks.length === c.rules.cost_assumptions.length,
        'cost_assumption_checks',
        'count must match pinned assumptions',
      );
      if (r.verdict === 'supports_action') {
        check(r.evidence_level.level >= 'E2', 'verdict', 'supports_action requires E2 or higher');
        for (const [k, v] of Object.entries(r.veto))
          check(v.result === 'pass', 'veto.' + k, 'supports_action requires pass');
        for (const q of r.questions)
          check(
            !['unknown', 'disputed'].includes(q.status),
            'questions[topic=' + q.topic + ']',
            'supports_action excludes unknown and disputed',
          );
      }
      return;
    }
    case 'editor': {
      const card = a.output,
        r = c.results.review?.output;
      checkPayment(card.evidence_level, c, check);
      checkVariants(card.compliant_variants, check);
      card.compliant_variants.forEach((v, i) => {
        check(
          !r ||
            Object.entries(r.veto).every(
              ([key, item]) => item.result !== 'fail' || v.avoids.some((k) => k === key),
            ),
          'compliant_variants[' + i + '].avoids',
          'must address every failed review check',
        );
      });
      if (card.trend) {
        const e = c.evidence.find((row) => row.evidence_id === card.trend!.evidence_id);
        const visible = e?.model_proposal?.claimed_published_at ?? e?.received_at;
        check(
          e?.model_proposal?.proposed_type === 'trend_trigger' && visible,
          'trend',
          'dated trigger evidence required',
        );
        if (c.trend_window && visible) {
          check(
            inTrendWindow(visible, c.trend_window),
            'trend',
            'trigger outside pinned search window',
          );
        }
      }
      check(r && c.results.revealed, 'review', 'revealed review required');
      check(
        card.evidence_level.level <= c.rules.max_ai_evidence_level,
        'evidence_level.level',
        'exceeds pinned AI cap',
      );
      for (const [key, v] of Object.entries(card.dimensions)) {
        check(v.tier === null || v.basis.length, 'dimensions.' + key, 'tier requires basis');
        check(
          v.tier === null ||
            c.rules.dimensions[key as keyof typeof card.dimensions].tiers.some(
              (t) => t.tier === v.tier,
            ),
          'dimensions.' + key,
          'tier outside pinned rules',
        );
      }
      for (const k of Object.keys(card.veto) as (keyof typeof card.veto)[]) {
        check(
          r?.veto[k].result !== 'fail' || card.veto[k].result === 'fail',
          'veto.' + k,
          'cannot weaken reviewer veto',
        );
        check(
          card.veto[k].result !== 'pass' || card.veto[k].basis.length,
          'veto.' + k,
          'pass requires basis',
        );
      }
      if (r && card.evidence_level.level > r.evidence_level.level) {
        const used = new Set<string>();
        walkObjects(r, (o) => {
          for (const key of ['support', 'opposition', 'basis', 'evidence_id'])
            for (const id of [o[key]].flat()) if (typeof id === 'string') used.add(id);
        });
        check(card.dissent.length, 'dissent', 'level increase requires dissent');
        check(
          card.evidence_level.basis.some((id) => !used.has(id)),
          'evidence_level.basis',
          'level increase requires new evidence',
        );
      }
      check(
        card.evidence_level.level === 'E0' || card.evidence_level.basis.length,
        'evidence_level.basis',
        'level requires basis',
      );
      check(
        c.mode === 'discovery' || !card.other_candidates.length,
        'other_candidates',
        'requires discovery mode',
      );
      for (const [i, n] of card.numbers.entries()) {
        const path = 'numbers[' + i + ']';
        const sources = c.evidence.filter((e) => n.evidence_refs.includes(e.evidence_id));
        if (
          n.kind !== 'unavailable' &&
          sources.length &&
          sources.every(
            (e) =>
              e.model_proposal?.proposed_type === 'trend_trigger' ||
              e.model_proposal?.proposed_type === 'platform_sales',
          )
        ) {
          check(
            n.kind === 'observed' &&
              n.metric === 'observed_price' &&
              /分|fen/i.test(n.unit) &&
              [n.estimate, ...(n.interval ?? [])].every(
                (v) =>
                  v === null ||
                  (Number.isSafeInteger(v) &&
                    sources.some((e) =>
                      [null, '元→分', '万元→分'].some((conversion) =>
                        evidenceNumber(
                          {
                            source: 'evidence',
                            ref: e.evidence_id,
                            unit: 'fen',
                            conversion,
                            value: v,
                          },
                          e.excerpt,
                        ),
                      ),
                    )),
              ),
            path,
            'trend or platform count cannot supply a business metric',
          );
        }
        check(editorMetrics.includes(n.metric), path + '.metric', 'unknown card metric');
        check(
          n.metric !== 'paid_conversion_rate' || n.kind === 'unavailable',
          path,
          'paid conversion rate must be unavailable',
        );
        check(
          n.kind !== 'scenario' || Object.hasOwn(formulas, n.formula_id!),
          path,
          'scenario requires a known formula',
        );
      }
      return;
    }
    case 'researcher': {
      if (a.variant === 'd2') return checkEconomics(a.output, c, check);
      const d = a.output,
        qs = questions(c.results.card);
      for (const q of qs)
        check(
          d.answers.some((x) => x.question_id === q.question_id) ||
            d.gaps.some((x) => x.startsWith(q.question_id + ':')),
          'answers[' + q.question_id + ']',
          'question requires answer or gap',
        );
      d.gaps.forEach((g, i) =>
        check(
          !/^Q-[^:：]+[:：]/.test(g) || qs.some((q) => g.startsWith(q.question_id + ':')),
          'gaps[' + i + ']',
          'unknown gap question',
        ),
      );
      d.acquisition_channels.forEach((x, i) =>
        check(x.rank === i + 1, 'acquisition_channels[' + i + '].rank', 'ranks must be contiguous'),
      );
      d.platform_rules.forEach((x, i) =>
        check(
          x.status !== 'verified' || x.evidence_refs.length,
          'platform_rules[' + i + ']',
          'verified rule requires evidence',
        ),
      );
      d.workflow.forEach((x, i) =>
        check(
          ['payment', 'refund', 'dispute'].includes(x.kind)
            ? x.automation === 'manual'
            : !['publish', 'quote', 'message'].includes(x.kind) || x.automation !== 'auto',
          'workflow[' + i + '].automation',
          'unsafe automation for step kind',
        ),
      );
      if (d.status === 'completed') {
        check(d.workflow.length, 'workflow', 'completed research requires workflow');
        check(
          d.acquisition_channels.length,
          'acquisition_channels',
          'completed research requires channels',
        );
        for (const key of ['acquisition_channels', 'answers'] as const)
          d[key].forEach((x, i) =>
            check(
              x.evidence_refs.length,
              key + '[' + i + ']',
              'completed research requires evidence',
            ),
          );
      }
    }
  }
}
const identifiers = new Set([
  'evidence_refs',
  'evidence_id',
  'evidence_ids',
  'support',
  'opposition',
  'local_id',
  'claim',
  'claim_id',
  'a',
  'b',
  'question_id',
  'param_id',
  'assumption_id',
  'formula_id',
  'ref',
]);
function freeText(a: Artifact, c: ValidationInput, links: boolean, check: Check) {
  if (a.role === 'surfer' || (links && a.role === 'researcher' && a.variant === 'd1')) return;
  const inspect = (value: unknown, owner: Record<string, unknown>, path: string) => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => inspect(v, owner, path + '[' + i + ']'));
      return;
    }
    if (value && typeof value === 'object') {
      // A host claim owns both its scope and its evidence references.
      const citationOwner =
        a.role === 'host' && /^claims\[\d+\]\.scope$/.test(path)
          ? owner
          : (value as Record<string, unknown>);
      for (const [key, child] of Object.entries(value)) {
        if (
          identifiers.has(key) ||
          key === 'conversion' ||
          (['basis', 'claims'].includes(key) &&
            Array.isArray(child) &&
            child.every((id) => typeof id === 'string'))
        )
          continue;
        inspect(child, citationOwner, path ? path + '.' + key : key);
      }
      return;
    }
    if (typeof value !== 'string') return;
    if (links) {
      check(
        !/(?:[a-z][\w+.-]*:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}|\bwww\.|\b(?:https?|file|mailto|data|javascript):)/i.test(
          value,
        ),
        path,
        'URL outside permitted role',
      );
      return;
    }
    for (const m of numericMentions(value)) {
      const ids = ['evidence_refs', 'basis', 'support', 'opposition', 'evidence_id', 'ref'].flatMap(
        (k) => [owner[k]].flat(),
      );
      const cited = c.evidence.some(
        (e) =>
          ids.includes(e.evidence_id) &&
          numericMentions(e.excerpt).some((token) => token.raw === m.raw),
      );
      const values =
        (owner.unit === 'fen' && m.kind === 'money') || (owner.unit === '%' && m.kind === 'percent')
          ? [owner.value, owner.estimate, ...(Array.isArray(owner.interval) ? owner.interval : [])]
          : [];
      check(
        !m.unmatchable &&
          (cited || values.some((v) => typeof v === 'number' && Math.abs(v - m.value) < 1e-8)),
        path,
        'unsubstantiated numeric text',
      );
    }
  };
  inspect(a.output, {}, '');
}
export function validateOutput(raw: unknown, c: ValidationInput) {
  const checks: { name: string; passed: boolean; detail: string }[] = [];
  let remaining = 20;
  function step(name: string, run: (check: Check) => void) {
    const failures = new Set<string>();
    run((ok, path, rule) => {
      if (ok || !remaining) return;
      const detail = path + ': ' + rule;
      if (!failures.has(detail)) {
        failures.add(detail);
        remaining--;
      }
    });
    checks.push({
      name,
      passed: !failures.size,
      detail: failures.size ? [...failures].join('\n') : '通过',
    });
  }
  const parsed = roleArtifactSchema.safeParse({
    role: c.binding.role,
    ...(c.binding.variant && { variant: c.binding.variant }),
    output: raw,
  });
  if (!parsed.success) {
    // Only the selected strict schema contributes field paths. Never forward Zod's messages,
    // unknown-key lists, rejected values or exception text to the event or next work order.
    const result = roleSchemas[roleKey(c.binding)].safeParse(raw);
    step('schema', (check) => {
      if (!result.success)
        for (const issue of result.error.issues) {
          const path = issue.path.reduce<string>(
            (s, k) => (typeof k === 'number' ? s + '[' + k + ']' : s + (s ? '.' : '') + String(k)),
            '',
          );
          if (
            issue.path[0] === 'questions' &&
            typeof issue.path[1] === 'number' &&
            issue.path[2] === 'assumptions' &&
            raw &&
            typeof raw === 'object' &&
            'questions' in raw &&
            Array.isArray(raw.questions)
          ) {
            const q = raw.questions[issue.path[1]];
            const topic = reviewTopics.safeParse(q?.topic);
            if (topic.success && q.status === 'inferred' && q.assumptions === undefined) {
              check(false, 'questions[topic=' + topic.data + ']', 'inferred requires assumptions');
              continue;
            }
          }
          const rule =
            issue.code === 'invalid_type'
              ? 'expected ' + issue.expected
              : issue.code === 'too_small'
                ? 'minimum ' + issue.minimum
                : issue.code === 'too_big'
                  ? 'maximum ' + issue.maximum
                  : issue.code;
          check(false, path || 'output', 'schema ' + rule);
        }
    });
    return { artifact: null, checks };
  }
  const artifact = parsed.data;
  step('schema', () => {});
  step('references', (check) => references(artifact, c, check));
  let economics: LaunchEconomicsD2 | undefined;
  step('structure', (check) => {
    economics = structure(artifact, c, check);
  });
  step('numbers', (check) => freeText(artifact, c, false, check));
  step('links', (check) => freeText(artifact, c, true, check));
  const failures = checks.filter((item) => !item.passed);
  if (failures.length) return { artifact: null, checks: failures };
  if (economics && artifact.role === 'researcher' && artifact.variant === 'd2')
    artifact.output = economics;
  return { artifact, checks };
}
