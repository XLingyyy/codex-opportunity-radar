import {
  formulas,
  numberRecordSchema,
  type FormulaId,
  type LaunchEconomicsD2,
  type NumberRecord,
} from '@radar/contracts';

type Row = LaunchEconomicsD2['inputs'][number];
export function inputUnit(input: string): 'fen' | 'orders' | 'minutes' {
  if (input.endsWith('_fen') || ['net_contribution_v1', 'reference_hourly_labor'].includes(input))
    return 'fen';
  if (input === 'reachable_demand') return 'orders';
  return 'minutes';
}
function calculate(id: FormulaId, values: number[]) {
  if (!values.every(Number.isSafeInteger)) return null;
  const integers = values.map(BigInt);
  const [price = 0n, refund = 0n, fee = 0n, cost = 0n] = integers;
  switch (id) {
    case 'net_contribution_v1':
      return Number(price - refund - fee - cost);
    case 'labor_minutes_v1':
      return Number(integers.reduce((sum, n) => sum + n, 0n));
    case 'hourly_return_v1': {
      const [net = 0n, minutes = 0n] = integers;
      if (minutes <= 0n) return null;
      const numerator = 60n * net;
      return Number(numerator / minutes - (numerator % minutes < 0n ? 1n : 0n));
    }
    case 'prep_payback_v1': {
      const [prep = 0n, reference = 0n, net = 0n, minutes = 0n] = integers;
      const denominator = 60n * net - minutes * reference;
      return denominator > 0n ? Number((prep * reference + denominator - 1n) / denominator) : null;
    }
    case 'reachable_orders_v1': {
      const [demand = 0n, available = 0n, minutes = 0n] = integers;
      if (minutes <= 0n) return null;
      return Number(demand < available / minutes ? demand : available / minutes);
    }
  }
}
// At most five inputs. Evaluate all corners so subtractive costs and denominators
// use their adverse endpoints too. Never drop a scenario with an invalid divisor.
export function computeFormula(
  id: FormulaId,
  inputs: Row[],
  upstream?: ReadonlyMap<string, NumberRecord>,
): NumberRecord {
  const assumptions: NumberRecord['assumptions'] = [],
    evidence = new Set<string>(),
    missing: string[] = [];
  let corners: number[][] = [[]],
    multiple = false;
  for (const key of formulas[id]) {
    const candidates = inputs.find((i) => i.formula_id === id && i.input === key)?.candidates ?? [];
    const derived = upstream?.get(key);
    const values = derived
      ? (derived.interval ?? (derived.estimate === null ? [] : [derived.estimate]))
      : candidates.flatMap((c) => (c.value === null ? [] : [c.value]));
    if (!values.length || (!derived && candidates.some((c) => c.source === 'missing'))) {
      missing.push(...(derived?.missing_inputs ?? [key]));
      continue;
    }
    if (derived) {
      for (const ref of derived.evidence_refs) evidence.add(ref);
      assumptions.push({ value: key, source: 'formula/' + key }, ...derived.assumptions);
    } else {
      for (const candidate of candidates) {
        if (candidate.source === 'evidence' && candidate.ref) evidence.add(candidate.ref);
        assumptions.push({
          value: candidate.source === 'user_param' ? key : key + ' = ' + candidate.value,
          source: candidate.source + '/' + candidate.ref,
        });
      }
    }
    const lo = Math.min(...values),
      hi = Math.max(...values);
    multiple ||= derived ? !!derived.interval : candidates.length > 1;
    corners = corners.flatMap((c) =>
      lo === hi
        ? [[...c, lo]]
        : [
            [...c, lo],
            [...c, hi],
          ],
    );
  }
  const results = corners.map((v) => calculate(id, v));
  if (!missing.length && results.some((v) => v === null || !Number.isSafeInteger(v)))
    missing.push(
      results.includes(null)
        ? id === 'prep_payback_v1'
          ? '净贡献须超过单笔人工价值'
          : 'labor_minutes_v1 须为正数'
        : '需要可用安全整数表示的计算结果',
    );
  const valid = results.filter((v): v is number => v !== null);
  const interval = multiple && !missing.length;
  return numberRecordSchema.parse({
    kind: missing.length ? 'unavailable' : 'scenario',
    metric: id,
    formula_id: id,
    unit: {
      net_contribution_v1: 'fen',
      labor_minutes_v1: 'minutes',
      hourly_return_v1: 'fen_per_hour',
      prep_payback_v1: 'orders',
      reachable_orders_v1: 'orders',
    }[id],
    scope: { buyer_segment: null, channel: null, observation_window: null },
    estimate: missing.length || interval ? null : valid[0],
    interval: interval ? [Math.min(...valid), Math.max(...valid)] : null,
    interval_kind: interval ? 'scenario_bounds' : null,
    sample: { successes: null, eligible_completed_trials: null },
    evidence_refs: [...evidence],
    assumptions,
    missing_inputs: missing,
    limitations: [],
    invalidation_conditions: [],
  });
}
export function computeMetrics(d2: LaunchEconomicsD2, chain = false) {
  const computed = new Map<string, NumberRecord>();
  for (const id of Object.keys(formulas) as FormulaId[])
    computed.set(id, computeFormula(id, d2.inputs, chain ? computed : undefined));
  return [...computed.values()];
}

export function economicsAvailability(output: LaunchEconomicsD2, chain: boolean) {
  const metrics = computeMetrics(output, chain);
  const missing = [...new Set(metrics.flatMap((m) => m.missing_inputs))];
  return {
    missing_user_inputs: missing,
    status: missing.length ? ('insufficient_inputs' as const) : ('completed' as const),
  };
}
