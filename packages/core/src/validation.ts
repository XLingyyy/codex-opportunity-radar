import {
  roleArtifactSchema,
  editorMetrics,
  formulas,
  type Binding,
  type Artifact,
  type HostOutput,
  type Rules,
  type ReviewerOutput,
  type LaunchEconomicsD2,
  type EvidenceAssessment,
} from '@radar/contracts';
import { questions, registeredClaims, walkObjects, type Results } from './role-data.js';
import { numericMentions } from './numeric-text.js';
import { inputUnit, computeMetrics } from './metrics.js';

export interface ValidationInput {
  binding: Pick<Binding, 'role' | 'variant'>;
  evidence: {
    evidence_id: string;
    excerpt: string;
    source_url: string;
    assessment?: EvidenceAssessment;
  }[];
  results: Results;
  rules: Rules;
  mode: 'deep_dive' | 'discovery';
}
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function references(a: Artifact, c: ValidationInput) {
  const evidence = new Set(c.evidence.map((e) => e.evidence_id)),
    claims = new Set(registeredClaims(c.results.host).map((x) => x.claim_id));
  const local = new Set(a.role === 'host' ? a.output.claims.map((x) => x.local_id) : []);
  const assumptions = new Set(c.rules.cost_assumptions.map((x) => x.assumption_id)),
    qs = new Set(questions(c.results.card).map((x) => x.question_id));
  walkObjects(a.output, (o) => {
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
      if (key === 'ref') {
        if (o.source === 'user_param') throw new Error('Unknown user parameter');
        if (o.source === 'evidence') permitted = evidence;
        if (o.source === 'cost_assumption') permitted = assumptions;
      }
      if (permitted)
        for (const id of ids)
          if (id !== null) ensure(permitted.has(id), 'Reference outside stage input');
    }
  });
}
function claimStatus(
  c: HostOutput['claims'][number] | ReviewerOutput['questions'][number],
  input: ValidationInput,
  resolved = false,
) {
  switch (c.status) {
    case 'source_statement_checked':
      return c.support.length > 0;
    case 'inferred':
      return 'assumptions' in c && c.assumptions.length > 0;
    case 'unknown':
      return c.gaps.length > 0;
    case 'disputed':
      return c.support.length > 0 && c.opposition.length > 0;
    case 'corroborated':
      return (
        new Set(
          c.support.map((id) =>
            new URL(input.evidence.find((e) => e.evidence_id === id)!.source_url).hostname.replace(
              /\.$/,
              '',
            ),
          ),
        ).size >= 2 &&
        (!c.opposition.length || resolved)
      );
  }
}
type Candidate = LaunchEconomicsD2['inputs'][number]['candidates'][number];
const conversions = {
  '元→分': { from: '元', unit: 'fen', factor: 100 },
  '万元→分': { from: '万元', unit: 'fen', factor: 1000000 },
  '小时→分钟': { from: '小时', unit: 'minutes', factor: 60 },
} as const;
function evidenceNumber(candidate: Candidate, text: string) {
  const conversion = candidate.conversion?.replace(/\s/g, '');
  if (candidate.conversion !== null && (!conversion || !Object.hasOwn(conversions, conversion)))
    return false;
  const rule = conversion ? conversions[conversion as keyof typeof conversions] : undefined;
  if (rule && rule.unit !== candidate.unit) return false;
  for (const match of text.matchAll(
    /(?<![\d.,+\-])([+-]?\d+(?:\.\d+)?)(?![\d.,])\s*(万元|小时|分钟|元|分|单|个|[%％年月日]|美元|美分)?/g,
  )) {
    const prefix = text.slice(0, match.index).trimEnd();
    const quotedUnit = match[2] ?? (/(?:[¥￥]|RMB)$/i.test(prefix) ? '元' : undefined);
    if (rule && quotedUnit !== rule.from) continue;
    if (
      !rule &&
      quotedUnit &&
      quotedUnit !== { fen: '分', minutes: '分钟', orders: '单', count: '个' }[candidate.unit]
    )
      continue;
    // Compare exact decimals, including conversions at the safe-integer boundary.
    const [whole, fraction = ''] = match[1]!.split('.');
    const units = BigInt(whole + fraction) * BigInt(rule?.factor ?? 1);
    if (
      candidate.value !== null &&
      units === BigInt(candidate.value) * 10n ** BigInt(fraction.length)
    )
      return true;
  }
  return false;
}
function checkEconomics(d: LaunchEconomicsD2, c: ValidationInput) {
  const seen = new Set<string>();
  for (const row of d.inputs) {
    const key = row.formula_id + '/' + row.input;
    ensure(
      !seen.has(key) && (formulas[row.formula_id] as readonly string[]).includes(row.input),
      'Invalid or duplicate formula input',
    );
    seen.add(key);
    for (const v of row.candidates) {
      ensure(v.unit === inputUnit(row.input), 'Input unit mismatch');
      if (v.source === 'missing') {
        ensure(
          v.ref === null && v.value === null && v.conversion === null,
          'Invalid missing input',
        );
        continue;
      }
      ensure(
        v.ref &&
          v.value !== null &&
          Number.isSafeInteger(v.value) &&
          (row.input === 'net_contribution_v1' || v.value >= 0),
        'Invalid numeric candidate',
      );
      if (v.source === 'evidence')
        ensure(
          evidenceNumber(v, c.evidence.find((e) => e.evidence_id === v.ref)!.excerpt),
          'Value or conversion absent from excerpt',
        );
      if (v.source === 'cost_assumption') {
        const assumption = c.rules.cost_assumptions.find((x) => x.assumption_id === v.ref);
        ensure(
          assumption &&
            assumption.value === v.value &&
            !v.conversion &&
            (v.unit === assumption.unit ||
              (row.input === 'reference_hourly_labor' && assumption.unit === 'fen_per_hour')),
          'Invalid pinned cost assumption',
        );
      }
    }
  }
  ensure(
    seen.size === Object.values(formulas).reduce((n, f) => n + f.length, 0),
    'Missing formula input row',
  );
  // A fully sourced scenario can still have a nonpositive denominator.
  // Check that every computed record fits the durable contract before registration.
  computeMetrics(d);
  if (d.status === 'completed')
    ensure(
      d.inputs.every((row) => row.candidates.every((v) => v.source !== 'missing')),
      'Incomplete economics',
    );
}
function structure(a: Artifact, c: ValidationInput) {
  switch (a.role) {
    case 'surfer':
      return;
    case 'host': {
      const h = a.output;
      ensure(
        new Set(h.claims.map((x) => x.local_id)).size === h.claims.length &&
          h.conflicts.every((x) => x.a !== x.b),
        'Invalid local claims',
      );
      ensure(c.mode === 'discovery' || !h.candidates.length, 'Candidates outside discovery');
      for (const claim of h.claims) {
        const conflicts = h.conflicts.filter(
          (x) => x.a === claim.local_id || x.b === claim.local_id,
        );
        ensure(
          claimStatus(
            claim,
            c,
            conflicts.length > 0 && conflicts.every((x) => x.resolution === 'resolved'),
          ),
          'Claim status lacks required basis',
        );
      }
      return;
    }
    case 'reviewer': {
      const r = a.output;
      ensure(
        r.evidence_level.level <= c.rules.max_ai_evidence_level,
        'Level exceeds pinned AI cap',
      );
      ensure(
        new Set(r.questions.map((q) => q.topic)).size === 8 &&
          r.questions.every((q) => claimStatus(q, c)),
        'Incomplete review judgments',
      );
      ensure(
        r.evidence_level.level === 'E0' || r.evidence_level.basis.length,
        'Missing level basis',
      );
      ensure(
        Object.values(r.veto).every((v) => v.result !== 'pass' || v.basis.length),
        'Missing veto pass basis',
      );
      ensure(
        new Set(r.cost_assumption_checks.map((s) => s.assumption_id)).size ===
          c.rules.cost_assumptions.length &&
          r.cost_assumption_checks.length === c.rules.cost_assumptions.length,
        'Incomplete cost checks',
      );
      if (r.verdict === 'supports_action')
        ensure(
          r.evidence_level.level >= 'E2' &&
            Object.values(r.veto).every((v) => v.result === 'pass') &&
            r.questions.every((q) => !['unknown', 'disputed'].includes(q.status)),
          'Unsupported action verdict',
        );
      return;
    }
    case 'editor': {
      const card = a.output,
        r = c.results.review?.output;
      ensure(r && c.results.revealed, 'Review unavailable');
      ensure(
        card.evidence_level.level <= c.rules.max_ai_evidence_level,
        'Level exceeds pinned AI cap',
      );
      for (const [key, v] of Object.entries(card.dimensions))
        ensure(
          v.tier === null ||
            (v.basis.length &&
              c.rules.dimensions[key as keyof typeof card.dimensions].tiers.some(
                (t) => t.tier === v.tier,
              )),
          'Invalid dimension tier or basis',
        );
      for (const k of Object.keys(r.veto) as (keyof typeof r.veto)[])
        ensure(
          (r.veto[k].result !== 'fail' || card.veto[k].result === 'fail') &&
            (card.veto[k].result !== 'pass' || card.veto[k].basis.length),
          'Editor weakened a veto',
        );
      if (card.evidence_level.level > r.evidence_level.level) {
        const used = new Set<string>();
        walkObjects(r, (o) => {
          for (const key of ['support', 'opposition', 'basis', 'evidence_id'])
            for (const id of [o[key]].flat()) if (typeof id === 'string') used.add(id);
        });
        ensure(
          card.dissent.length && card.evidence_level.basis.some((id) => !used.has(id)),
          'Unsupported level increase',
        );
      }
      ensure(
        card.evidence_level.level === 'E0' || card.evidence_level.basis.length,
        'Missing card level basis',
      );
      ensure(
        c.mode === 'discovery' || !card.other_candidates.length,
        'Candidates outside discovery',
      );
      for (const n of card.numbers)
        ensure(
          editorMetrics.includes(n.metric) &&
            (n.metric !== 'paid_conversion_rate' || n.kind === 'unavailable') &&
            (n.kind !== 'scenario' || Object.hasOwn(formulas, n.formula_id!)),
          'Invalid card metric',
        );
      return;
    }
    case 'researcher': {
      if (a.variant === 'd2') return checkEconomics(a.output, c);
      const d = a.output,
        qs = questions(c.results.card);
      ensure(
        qs.every(
          (q) =>
            d.answers.some((x) => x.question_id === q.question_id) ||
            d.gaps.some((x) => x.startsWith(q.question_id + ':')),
        ),
        'Missing research question',
      );
      ensure(
        d.gaps.every(
          (g) => !/^Q-[^:：]+[:：]/.test(g) || qs.some((q) => g.startsWith(q.question_id + ':')),
        ),
        'Unknown gap question',
      );
      ensure(
        d.acquisition_channels.every((x, i) => x.rank === i + 1),
        'Non-contiguous channel ranks',
      );
      ensure(
        d.platform_rules.every((x) => x.status !== 'verified' || x.evidence_refs.length),
        'Unreferenced verified rule',
      );
      ensure(
        d.workflow.every((x) =>
          ['payment', 'refund', 'dispute'].includes(x.kind)
            ? x.automation === 'manual'
            : !['publish', 'quote', 'message'].includes(x.kind) || x.automation !== 'auto',
        ),
        'Unsafe automation',
      );
      if (d.status === 'completed')
        ensure(
          d.workflow.length &&
            d.acquisition_channels.length &&
            d.acquisition_channels.every((x) => x.evidence_refs.length) &&
            d.answers.every((x) => x.evidence_refs.length),
          'Incomplete public research',
        );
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
function freeText(a: Artifact, c: ValidationInput, links: boolean) {
  if (a.role === 'surfer' || (links && a.role === 'researcher' && a.variant === 'd1')) return;
  const inspect = (value: unknown, owner: Record<string, unknown>) => {
    if (Array.isArray(value)) {
      value.forEach((v) => inspect(v, owner));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (
          identifiers.has(key) ||
          key === 'conversion' ||
          (['basis', 'claims'].includes(key) &&
            Array.isArray(child) &&
            child.every((id) => typeof id === 'string'))
        )
          continue;
        inspect(child, value as Record<string, unknown>);
      }
      return;
    }
    if (typeof value !== 'string') return;
    if (links) {
      ensure(
        !/(?:[a-z][\w+.-]*:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}|\bwww\.|\b(?:https?|file|mailto|data|javascript):)/i.test(
          value,
        ),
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
      ensure(
        !m.unmatchable &&
          (cited || values.some((v) => typeof v === 'number' && Math.abs(v - m.value) < 1e-8)),
        'Unsubstantiated numeric text',
      );
    }
  };
  inspect(a.output, {});
}
export function validateOutput(raw: unknown, c: ValidationInput) {
  const checks: { name: string; passed: boolean; detail: string }[] = [];
  let artifact: Artifact | undefined;
  const steps: [string, () => void][] = [
    [
      'schema',
      () => {
        const parsed = roleArtifactSchema.safeParse({
          role: c.binding.role,
          ...(c.binding.variant && { variant: c.binding.variant }),
          output: raw,
        });
        ensure(parsed.success, 'Output schema mismatch');
        artifact = parsed.data;
      },
    ],
    ['references', () => references(artifact!, c)],
    ['structure', () => structure(artifact!, c)],
    ['numbers', () => freeText(artifact!, c, false)],
    ['links', () => freeText(artifact!, c, true)],
  ];
  for (const [name, step] of steps) {
    try {
      step();
      checks.push({ name, passed: true, detail: '通过' });
    } catch (error) {
      return {
        artifact: null,
        checks: [
          {
            name,
            passed: false,
            detail:
              error instanceof Error && error.name !== 'ZodError'
                ? error.message
                : 'Invalid structured value',
          },
        ],
      };
    }
  }
  return { artifact: artifact!, checks };
}
