import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  bindingSchema,
  roleSchemas,
  newRun,
  roleArtifactSchema,
  formulas,
  type FormulaId,
  type Binding,
  type LaunchEconomicsD2,
  numberRecordSchema,
  rulesSchema,
  readSettlement,
  surferSlice,
} from '@radar/contracts';
import { rolePrompt, expandPrompt, loadRules, jsonVersion, type WorkOrder } from '@radar/core';
import { numericMentions } from '../src/numeric-text.js';
import { computeFormula } from '../src/metrics.js';
import { validateOutput, type ValidationInput } from '../src/validation.js';
import { projectResearch, registeredClaims, questions, type Results } from '../src/role-data.js';
import { roleFixture } from './role-fixtures.mjs';
import { defaultConfig } from '@radar/mock-api';
const pin = loadRules();
const roles: Pick<Binding, 'role' | 'variant'>[] = [
  { role: 'surfer' },
  { role: 'host' },
  { role: 'reviewer' },
  { role: 'editor' },
  { role: 'researcher', variant: 'd1' },
  { role: 'researcher', variant: 'd2' },
];
const evidence = [
  {
    evidence_id: 'E1',
    source_url: 'https://one.example/quote',
    excerpt: '合成报价为12.5元，工时2小时。截止2026-11-26。',
  },
  { evidence_id: 'E2', source_url: 'https://two.example/quote', excerpt: '提供样片' },
];
function fixture(b: (typeof roles)[number], r: Results = {}) {
  return roleFixture({
    binding: b,
    evidence_ids: ['E1'],
    cost_assumptions: pin.rules.cost_assumptions,
    claims: registeredClaims(r.host),
    questions: questions(r.card),
  } as WorkOrder);
}
const results: Results = {
  pin,
  snapshot: { id: 'snapshot', at: '2026-11-26T00:00:00Z' },
  revealed: true,
};
const host = roleSchemas.host.parse(fixture({ role: 'host' }));
results.host = { result: 'result', output: host };
const reviewer = roleSchemas.reviewer.parse(fixture({ role: 'reviewer' }));
results.review = { output: reviewer, at: results.snapshot!.at, mode: 'ordinary' };
const editor = roleSchemas.editor.parse(fixture({ role: 'editor' }, results));
results.card = editor;
const ctx = (b: (typeof roles)[number]): ValidationInput => ({
  binding: b,
  evidence,
  mode: 'deep_dive',
  rules: pin.rules,
  results,
});
const check = (b: (typeof roles)[number], raw: unknown) => validateOutput(raw, ctx(b));
it.each(roles)(
  'assembles, fingerprints and validates the strict contract for $role/$variant',
  (b) => {
    const p = rolePrompt(b, pin.rules_version);
    expect(p.developerInstructions).not.toMatch(/@include|\{\{/);
    expect(p.developerInstructions).toContain(p.prompt_version);
    function verifyWire(node: unknown) {
      if (!node || typeof node !== 'object') return;
      if ('type' in node && node.type === 'object')
        expect(node).toHaveProperty('additionalProperties', false);
      if ('type' in node && node.type === 'array') expect(node).toHaveProperty('maxItems');
      Object.values(node).forEach(verifyWire);
    }
    verifyWire(p.outputSchema);
    const raw = fixture(b, results);
    expect(check(b, raw).checks.map((c) => c.passed)).toEqual([true, true, true, true, true]);
    expect(check(b, { ...(raw as object), unexpected: true }).checks[0]?.name).toBe('schema');
    expect(check(b, {}).artifact).toBeNull();
    expect(roleArtifactSchema.parse({ ...b, output: raw }).role).toBe(b.role);
  },
);
it('normalizes checkout newlines and key order, rejects unknown and nested substitutions', () => {
  const source = 'body\r\n<!-- @include common-output.md -->';
  const compile = (s = source, schema: unknown = { a: 1, b: 2 }, common = '{{prompt_version}}') =>
    expandPrompt(s, () => common, schema, pin.rules_version);
  expect(compile()).toEqual(compile(source.replaceAll('\r\n', '\n'), { b: 2, a: 1 }));
  expect(compile(source + '!').prompt_version).not.toBe(compile().prompt_version);
  expect(compile(source, { a: 2 }).schema_version).not.toBe(compile().schema_version);
  expect(() => compile(source.replace('common-output', 'other'))).toThrow(/include/);
  for (const t of ['{{unknown}}', '<!-- @include common-output.md -->'])
    expect(() => compile(source, {}, t)).toThrow();
  const raw = JSON.parse(
    readFileSync(new URL('../rules/default-v1.json', import.meta.url), 'utf8'),
  );
  expect(jsonVersion({ ...raw, timezone: 'UTC' })).not.toBe(jsonVersion(raw));
  for (const edit of [
    (r: typeof raw) => (r.dimensions.demand.tiers[2].points = 5),
    (r: typeof raw) => (r.dimensions.timing.max = 14),
    (r: typeof raw) => (r.dimensions.timing.tiers[2].points = 20),
    (r: typeof raw) => r.grades.reverse(),
  ]) {
    const r = structuredClone(raw);
    edit(r);
    expect(rulesSchema.safeParse(r).success).toBe(false);
  }
});
it('enforces researcher variants and allocates all 35 cells deterministically', () => {
  const base = {
    workspace_id: 'ws',
    run_id: 'run',
    stage_id: 'launch-research',
    worker_id: 'w',
    attempt_id: 'a',
    lease_generation: 1,
  };
  for (const b of roles) expect(bindingSchema.safeParse({ ...base, ...b }).success).toBe(true);
  for (const b of [{ role: 'host', variant: 'd2' }, { role: 'researcher' }])
    expect(bindingSchema.safeParse({ ...base, ...b }).success).toBe(false);
  for (const n of [1, 3, 35, 64]) {
    const cells = Array.from({ length: n }, (_, i) => surferSlice(i, n).cells);
    expect(cells.every((c) => c.length)).toBe(true);
    expect(new Set(cells.flat().map((c) => c.channel + '/' + c.query_role)).size).toBe(35);
  }
});
it.each([
  '¥12',
  '12 元',
  '12.5元',
  '1.2 万',
  'RMB 30',
  '30 块',
  '12%',
  '12 %',
  '2026-11-26',
  '2026/11/26',
  '11月26日',
  '2026年11月',
])('extracts the complete numeric mention %s', (raw) => {
  expect(numericMentions('记录' + raw + '。')).toMatchObject([{ raw, unmatchable: false }]);
});
it.each([
  '三成',
  '五千元',
  '两万',
  '百分之十二',
  '八折',
  '大约12元',
  '12%左右',
  '约五千元',
  '12 元上下',
])('always rejects Chinese or approximate quantity %s', (raw) => {
  expect(numericMentions(raw)).toMatchObject([{ raw, unmatchable: true }]);
});
it('ignores plain counts and checks numeric claims against local cited excerpts', () => {
  expect(numericMentions('2 个渠道和 Q-M1')).toEqual([]);
  expect(numericMentions('-12.50 元，1,200 元').map((m) => m.value)).toEqual([-1250, 120000]);
  const b = { role: 'host' } as const;
  const tryText = (s: string, refs = ['E1']) =>
    check(b, { ...host, claims: [{ ...host.claims[0], statement: s, support: refs }] }).artifact;
  expect(tryText('报价12.5元，截止2026-11-26')).not.toBeNull();
  for (const t of ['12.5元', '2026-11-26', '99%', '三成', '约12.5元'])
    expect(tryText(t, ['E2'])).toBeNull();
  expect(tryText('https://other.example/')).toBeNull();
});
it('checks claim, review, card and public research invariants in validation order', () => {
  const h = { role: 'host' } as const,
    r = { role: 'reviewer' } as const,
    e = { role: 'editor' } as const,
    d = { role: 'researcher', variant: 'd1' } as const;
  expect(
    check(
      { role: 'surfer' },
      {
        ...roleSchemas.surfer.parse(fixture({ role: 'surfer' })),
        queries: [
          {
            text: '查找买方',
            channel: 'forum',
            query_role: 'pain',
            result: 'evidence_submitted',
            evidence_ids: ['foreign'],
          },
        ],
      },
    ).checks[0]?.name,
  ).toBe('references');
  for (const status of [
    'corroborated',
    'inferred',
    'disputed',
    'unknown',
    'source_statement_checked',
  ]) {
    expect(
      check(h, { ...host, claims: [{ ...host.claims[0], status, support: [], gaps: [] }] })
        .checks[0]?.name,
    ).toBe('structure');
  }
  expect(
    check(h, {
      ...host,
      claims: [{ ...host.claims[0], status: 'corroborated', support: ['E1', 'E2'] }],
    }).artifact,
  ).not.toBeNull();
  expect(check(r, { ...reviewer, verdict: 'supports_action' }).artifact).toBeNull();
  expect(check(r, { ...reviewer, cost_assumption_checks: [] }).artifact).toBeNull();
  expect(
    check(e, { ...editor, payer: { statement: '待核', claims: ['C1'] } }).checks[0]?.name,
  ).toBe('references');
  const weakened = structuredClone(editor);
  weakened.veto.ip = { result: 'pass', basis: ['E1'], note: null };
  const review = structuredClone(results.review!);
  review.output.veto.ip.result = 'fail';
  expect(
    validateOutput(weakened, { ...ctx(e), results: { ...results, review } }).artifact,
  ).toBeNull();
  const observed = {
    ...computeFormula('hourly_return_v1', []),
    kind: 'observed',
    metric: 'paid_conversion_rate',
    estimate: 1,
    missing_inputs: [],
    evidence_refs: ['E1'],
  };
  expect(check(e, { ...editor, numbers: [observed] }).artifact).toBeNull();
  const d1 = roleSchemas['researcher-d1'].parse(fixture(d, results));
  expect(
    check(d, { ...d1, workflow: [{ ...d1.workflow[0], kind: 'publish', automation: 'auto' }] })
      .artifact,
  ).toBeNull();
  expect(
    check(d, { ...d1, answers: [{ question_id: 'Q-X', finding: '待查', evidence_refs: [] }] })
      .checks[0]?.name,
  ).toBe('references');
});
it('verifies evidence values, units, conversions and parameter provenance', () => {
  const b = { role: 'researcher', variant: 'd2' } as const;
  const d = roleSchemas['researcher-d2'].parse(fixture(b, results));
  const v = d.inputs[0]!.candidates[0]!;
  Object.assign(v, {
    source: 'evidence',
    ref: 'E1',
    value: 1250,
    unit: 'fen',
    conversion: '元→分',
  });
  expect(check(b, d).artifact).not.toBeNull();
  for (const [excerpt, conversion, value, accepted] of [
    ['合成票面 ￥12', '元→分', 1200, true],
    ['合成票面 ￥12', null, 12, false],
    ['示例 1.2万元', '万元→分', 1200000, true],
    ['工时 2小时', '小时→分钟', 120, true],
    ['合成报价 112.5元', '元→分', 1250, false],
  ] as const) {
    const candidate = structuredClone(d);
    const row =
      conversion === '小时→分钟'
        ? candidate.inputs.find((r) => r.input === 'production_min')!
        : candidate.inputs[0]!;
    candidate.inputs[0]!.candidates = [
      { source: 'missing', ref: null, value: null, conversion: null, unit: 'fen' },
    ];
    row.candidates = [
      {
        source: 'evidence',
        ref: 'E1',
        value,
        conversion,
        unit: conversion === '小时→分钟' ? 'minutes' : 'fen',
      },
    ];
    const validated = validateOutput(candidate, {
      ...ctx(b),
      evidence: [{ ...evidence[0]!, excerpt }],
    });
    expect(!!validated.artifact, excerpt + ' ' + JSON.stringify(validated.checks)).toBe(accepted);
  }
  for (const patch of [
    { value: 1251 },
    { conversion: null },
    { conversion: '乘以模型表达式' },
    { source: 'user_param', ref: 'unknown' },
    { ref: 'forged' },
  ]) {
    const invalid = structuredClone(d);
    Object.assign(invalid.inputs[0]!.candidates[0]!, patch);
    expect(check(b, invalid).artifact).toBeNull();
  }
  expect(check(b, { ...d, notes: ['无依据的 88 元'] }).checks[0]?.name).toBe('numbers');
});
function rows(id: FormulaId, values: number[], upper?: number[]): LaunchEconomicsD2['inputs'] {
  return formulas[id].map((input, i) => ({
    formula_id: id,
    input,
    candidates: (upper ? [values[i]!, upper[i]!] : [values[i]!]).map((value) => ({
      source: 'evidence',
      ref: 'E1',
      conversion: null,
      value,
      unit: 'fen',
    })),
  }));
}
const cases: [FormulaId, number[], number, number[], number[]][] = [
  ['net_contribution_v1', [1000, 50, 100, 200], 650, [1200, 80, 150, 300], [470, 850]],
  ['labor_minutes_v1', [2, 3, 4, 5, 6], 20, [3, 4, 5, 6, 7], [20, 25]],
  ['hourly_return_v1', [1200, 30], 2400, [1800, 60], [1200, 3600]],
  ['prep_payback_v1', [120, 6000, 12000, 60], 2, [180, 6000, 18000, 60], [1, 3]],
  ['reachable_orders_v1', [20, 90, 10], 9, [30, 120, 15], [6, 12]],
];
it.each(cases)(
  'computes %s using its declared inputs, missing values and adverse bounds',
  (id, v, estimate, hi, interval) => {
    const exact = computeFormula(id, rows(id, v));
    expect(numberRecordSchema.parse(exact)).toMatchObject({ kind: 'scenario', estimate });
    expect(computeFormula(id, rows(id, v, hi))).toMatchObject({
      kind: 'scenario',
      interval,
      interval_kind: 'scenario_bounds',
    });
    expect(computeFormula(id, rows(id, v).slice(1))).toMatchObject({
      kind: 'unavailable',
      missing_inputs: [formulas[id][0]],
    });
  },
);
it('handles zero and nonpositive divisors without suppressing legitimate zero sums or net losses', () => {
  expect(
    computeFormula('labor_minutes_v1', rows('labor_minutes_v1', [0, 0, 0, 0, 0])).estimate,
  ).toBe(0);
  expect(
    computeFormula('net_contribution_v1', rows('net_contribution_v1', [0, 0, 0, 20])).estimate,
  ).toBe(-20);
  for (const n of [0, -1])
    for (const [id, v] of [
      ['hourly_return_v1', [100, n]],
      ['reachable_orders_v1', [10, 60, n]],
      ['prep_payback_v1', [1, 60, 1 + n, 1]],
    ] as [FormulaId, number[]][])
      expect(computeFormula(id, rows(id, v)).kind).toBe('unavailable');
});
it('scores pinned tiers and the hourly lower bound, suppressing ordinary recommendations and unrevealed comparisons', () => {
  const run = newRun('run', defaultConfig(), results.snapshot!.at),
    card = structuredClone(editor);
  for (const [k, v] of Object.entries(card.dimensions)) {
    v.tier = pin.rules.dimensions[k as keyof typeof card.dimensions].tiers.at(-1)!.tier;
    v.basis = ['E1'];
  }
  card.evidence_level = { level: 'E2', basis: ['E1'] };
  for (const v of Object.values(card.veto)) v.result = 'pass';
  const review = structuredClone(results.review!);
  review.output.verdict = 'supports_action';
  const r = { ...results, card, review },
    base = projectResearch(run, r)!;
  expect(base.card).toMatchObject({
    score: 85,
    grade: 'S',
    unknown_dimensions: ['hourly_return'],
    recommendable: false,
  });
  expect(projectResearch(run, { ...r, revealed: false })?.review.comparison).toEqual([]);
  review.mode = 'independent';
  const d2: LaunchEconomicsD2 = {
    status: 'insufficient_inputs',
    inputs: rows('hourly_return_v1', [3000, 30], [12000, 60]),
    notes: [],
    missing_user_inputs: [],
  };
  expect(projectResearch(run, { ...r, d2 })?.card).toMatchObject({
    score: 90,
    recommendable: true,
    unknown_dimensions: [],
  });
  expect(
    readSettlement(1, {
      attempt_id: 'old',
      outcome: 'completed',
      tick: 1,
      content_hash: null,
      artifact: { summary: '旧结果', evidence_refs: [] },
    }).artifact,
  ).toBeNull();
});
