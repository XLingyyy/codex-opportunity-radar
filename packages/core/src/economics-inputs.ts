import {
  formulas,
  type EditorCard,
  type FormulaId,
  type NumberRecord,
  type LaunchEconomicsD2,
  type Rules,
  type OperatingParameter,
} from '@radar/contracts';
import { inputUnit } from './metrics.js';

type Candidate = LaunchEconomicsD2['inputs'][number]['candidates'][number];
const conversions = {
  '元→分': { from: '元', unit: 'fen', factor: 100 },
  '万元→分': { from: '万元', unit: 'fen', factor: 1000000 },
  '小时→分钟': { from: '小时', unit: 'minutes', factor: 60 },
} as const;
export function evidenceNumber(candidate: Candidate, text: string) {
  const conversion = candidate.conversion?.replace(/\s/g, '');
  if (candidate.conversion !== null && (!conversion || !Object.hasOwn(conversions, conversion)))
    return false;
  const rule = conversion ? conversions[conversion as keyof typeof conversions] : undefined;
  if (rule && rule.unit !== candidate.unit) return false;
  for (const match of text.matchAll(
    /(?<![\d.,+\-])(?<!\d[，eE])([+-]?\d+(?:\.\d+)?)(?![\d.,]|，\d|[eE][+-]?\d)\s*(万元|小时|分钟|元|分|单|个|[%％年月日万千亿kK]|美元|美分)?/g,
  )) {
    const prefix = text.slice(0, match.index).trimEnd();
    const quotedUnit = match[2] ?? (/(?:[¥￥]|RMB)$/i.test(prefix) ? '元' : undefined);
    if (rule && quotedUnit !== rule.from) continue;
    if (
      !rule &&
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

export function quotedPrice(evidence: { evidence_id: string; excerpt: string }, value: number) {
  for (const conversion of [null, ...Object.keys(conversions)]) {
    const candidate: Candidate = {
      source: 'evidence',
      ref: evidence.evidence_id,
      value,
      unit: 'fen',
      conversion,
    };
    if (evidenceNumber(candidate, evidence.excerpt)) return candidate;
  }
}

export function supportedRelayPrice(
  record: NumberRecord,
  sources: { evidence_id: string; excerpt: string }[],
) {
  return (
    record.kind === 'observed' &&
    /^(?:(?:人民币|CNY|RMB)\s*)?(?:分|fen)(?:$|\s*[/／]\s*[^/／\s]+$|_per_[a-z_]+$)/iu.test(
      record.unit.trim(),
    ) &&
    [record.estimate, ...(record.interval ?? [])].every(
      (value) =>
        value === null ||
        (Number.isSafeInteger(value) && value >= 0 && sources.some((e) => quotedPrice(e, value))),
    )
  );
}

// Bind pins to their named input as well as their value. Only the wire unit of
// the hourly reference differs from its pinned unit.
export function pinnedCandidate(input: string, rules: Rules): Candidate | undefined {
  const id = input === 'initial_prep_min' ? 'initial_prep' : input;
  const unit = inputUnit(input);
  const pin = rules.cost_assumptions.find((p) => p.assumption_id === id);
  if (
    !pin ||
    pin.unit !== (input === 'reference_hourly_labor' ? 'fen_per_hour' : unit) ||
    !Number.isSafeInteger(pin.value) ||
    pin.value < 0
  )
    return;
  return {
    source: 'cost_assumption',
    ref: pin.assumption_id,
    value: pin.value,
    unit,
    conversion: null,
  };
}

export function economicsInputGuide(
  card: Pick<EditorCard, 'numbers'> | undefined,
  evidence: { evidence_id: string; excerpt: string }[],
  rules: Rules,
  params: OperatingParameter[] = [],
) {
  const priceOptions: Candidate[] = [];
  for (const record of card?.numbers ?? []) {
    if (
      record.kind !== 'observed' ||
      record.metric !== 'observed_price' ||
      record.estimate === null ||
      !Number.isSafeInteger(record.estimate) ||
      record.estimate < 0
    )
      continue;
    for (const ref of record.evidence_refs) {
      const cited = evidence.find((e) => e.evidence_id === ref);
      if (!cited || priceOptions.some((p) => p.ref === ref && p.value === record.estimate))
        continue;
      const candidate = quotedPrice(cited, record.estimate);
      if (candidate) priceOptions.push(candidate);
    }
  }
  return {
    ...(params.length && {
      program_computed_inputs: {
        inputs: ['net_contribution_v1', 'labor_minutes_v1'],
        submit_as: 'missing',
        instruction: '保留行并填 missing。程序从前两个公式取得中间结果，并据此复核最终状态。',
      },
    }),
    status_with_missing_inputs: 'insufficient_inputs' as const,
    allowed_evidence_conversions: Object.keys(conversions),
    inputs: (Object.keys(formulas) as FormulaId[]).flatMap((formula_id) =>
      formulas[formula_id].map((input) => {
        const pin = pinnedCandidate(input, rules);
        const candidates = input === 'price_fen' ? [...priceOptions] : [];
        if (pin) candidates.push(pin);
        const p = params.find((p) => p.param_id === input);
        if (p)
          candidates.push({
            source: 'user_param',
            ref: p.param_id,
            unit: p.unit,
            value: p.value,
            conversion: null,
          });
        return { formula_id, input, unit: inputUnit(input), candidate_options: candidates };
      }),
    ),
  };
}
