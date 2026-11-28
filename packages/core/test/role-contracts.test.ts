import { it, expect } from 'vitest';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  bindingSchema,
  toolInputs,
  scheduleEvents,
  attemptFailureSchema,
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
import {
  modelOutputSchema,
  rolePrompt,
  expandPrompt,
  loadRules,
  jsonVersion,
  type WorkOrder,
} from '@radar/core';
import { intakeAssessment } from '../src/assessment.js';
import { numericMentions } from '../src/numeric-text.js';
import { economicsInputGuide } from '../src/economics-inputs.js';
import { computeFormula } from '../src/metrics.js';
import type { ValidationInput } from '../src/validation-context.js';
import { validateOutput } from '../src/validation.js';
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
const onlineMarket = {
  region: null,
  currency: null,
  language: null,
  platforms: [],
  notes: null,
  delivery_mode: 'online_only' as const,
};
const rental = {
  title: '手机短租',
  payer: '观众',
  offering: '手机',
  claims: ['C1'],
  buyer_motives: [],
  delivery_assessment: {
    status: 'requires_offline' as const,
    reason: '需要当面归还手机',
    evidence_refs: ['E1'],
  },
};
it.each(['host', 'editor'] as const)(
  'validates cited, qualitative delivery inferences from %s',
  (role) => {
    const judge = (assessment: unknown) =>
      validateOutput(
        role === 'host'
          ? { ...host, candidates: [{ ...rental, delivery_assessment: assessment }] }
          : { ...editor, delivery_assessment: assessment },
        { ...ctx({ role }), mode: 'discovery', market: onlineMarket },
      );
    expect(judge(rental.delivery_assessment).artifact).not.toBeNull();
    for (const status of ['fully_online', 'requires_offline'])
      for (const evidence_refs of [[], ['outside-snapshot']])
        expect(judge({ ...rental.delivery_assessment, status, evidence_refs }).artifact).toBeNull();
    for (const reason of [' ', '需支付９９元押金', '需跑三趟', 'see https://example.org/'])
      expect(judge({ ...rental.delivery_assessment, reason }).artifact).toBeNull();
    expect(
      judge({ status: 'unknown', reason: '缺少交付流程', evidence_refs: [] }).artifact,
    ).not.toBeNull();
  },
);

it('binds the editor offering and transaction to the chosen, previously assessed discovery candidate', () => {
  const online = {
    ...rental,
    offering: '攻略文件',
    delivery_assessment: {
      status: 'fully_online' as const,
      reason: '可下载',
      evidence_refs: ['E2'],
    },
  };
  const input: ValidationInput = {
    ...ctx({ role: 'editor' }),
    mode: 'discovery',
    market: onlineMarket,
    results: {
      ...results,
      host: { result: 'result', output: { ...host, candidates: [rental, online] } },
    },
  };
  const selection = {
    ...editor,
    selected_candidate_index: 1,
    delivery_assessment: null,
    payer: { statement: online.payer, claims: [] },
    offering: { statement: online.offering, claims: [] },
  };
  expect(validateOutput(selection, input).artifact).not.toBeNull();
  for (const patch of [
    { selected_candidate_index: null },
    { selected_candidate_index: 2 },
    { selected_candidate_index: 0 },
    { delivery_assessment: rental.delivery_assessment },
    { offering: { statement: rental.offering, claims: [] } },
    { transaction_event: { ...editor.transaction_event, offer: rental.offering } },
  ])
    expect(validateOutput({ ...selection, ...patch }, input).artifact).toBeNull();
  const unknown = {
    ...rental,
    delivery_assessment: { ...rental.delivery_assessment, status: 'unknown' as const },
  };
  input.results.host!.output.candidates = [rental, unknown];
  expect(
    validateOutput({ ...selection, offering: { statement: unknown.offering, claims: [] } }, input)
      .artifact,
  ).not.toBeNull();
});

it.each(['legacy', 'current'] as const)(
  'keeps %s scores and grades independent of the delivery gate',
  (generation) => {
    const run = newRun('run', { ...defaultConfig(), market: onlineMarket }, results.snapshot!.at);
    const scored = structuredClone(editor);
    const rules = loadRules(undefined, generation);
    for (const key of Object.keys(scored.dimensions) as (keyof typeof scored.dimensions)[])
      Object.assign(scored.dimensions[key], {
        tier: rules.rules.dimensions[key].tiers.at(-1)!.tier,
        basis: ['E1'],
      });
    for (const v of Object.values(scored.veto)) Object.assign(v, { result: 'pass', basis: ['E1'] });
    scored.evidence_level = { level: 'E2', basis: ['E1'] };
    const review = structuredClone(results.review!);
    review.mode = 'independent';
    review.output.verdict = 'supports_action';
    const project = () =>
      projectResearch(run, { ...results, review, pin: rules, card: scored })!.card!;
    scored.delivery_assessment = { ...rental.delivery_assessment, status: 'fully_online' };
    const allowed = project();
    expect(allowed.recommendable).toBe(true);
    for (const status of ['requires_offline', 'unknown'] as const) {
      scored.delivery_assessment.status = status;
      const held = project();
      expect(held.recommendable).toBe(false);
      expect(held).toMatchObject({
        score: allowed.score,
        grade: allowed.grade,
        dimensions: allowed.dimensions,
        evidence_level: allowed.evidence_level,
        numbers: allowed.numbers,
        score_basis: allowed.score_basis,
      });
    }
  },
);

it('replays host and editor artifacts written before delivery judgments with their original hash', () => {
  const { delivery_assessment: omitted, ...oldCandidate } = rental;
  const { selected_candidate_index, delivery_assessment, ...oldCard } = editor;
  const hash = (body: unknown) => createHash('sha256').update(JSON.stringify(body)).digest('hex');
  for (const artifact of [
    { role: 'host', output: { ...host, candidates: [oldCandidate] } },
    { role: 'editor', output: oldCard },
  ] as const) {
    const event = {
      attempt_id: 'old',
      outcome: 'completed',
      tick: 1,
      artifact,
      content_hash: hash(artifact),
    };
    const original = JSON.stringify(event);
    const stored = readSettlement(2, event);
    expect(stored.artifact).toEqual(artifact);
    expect(hash(stored.artifact)).toBe(event.content_hash);
    expect(JSON.stringify(event)).toBe(original);
    expect(roleArtifactSchema.safeParse(artifact).success).toBe(false);
  }
});
it('accepts only the fixed description paired with each backend failure kind', () => {
  for (const detail of ['PRIVATE-SERVER-TEXT', '认证失败'])
    expect(attemptFailureSchema.safeParse({ kind: 'timeout', detail }).success).toBe(false);
});
it.each(roles)(
  'assembles, fingerprints and validates the strict contract for $role/$variant',
  (b) => {
    const p = rolePrompt(b, pin.rules_version);
    expect(p.developerInstructions).not.toMatch(/@include|\{\{/);
    expect(p.developerInstructions).toContain(p.prompt_version);
    const keywords = new Set([
      '$schema',
      'type',
      'properties',
      'required',
      'additionalProperties',
      'items',
      'enum',
      'const',
      'anyOf',
      'description',
      'minItems',
      'maxItems',
      'minLength',
      'maxLength',
      'pattern',
      'minimum',
      'maximum',
      'not',
      '$ref',
      'definitions',
    ]);
    function verifyWire(node: z.core.JSONSchema.JSONSchema) {
      for (const key of Object.keys(node)) expect(keywords.has(key), key).toBe(true);
      if (node.type === 'object') expect(node).toHaveProperty('additionalProperties', false);
      if (node.type === 'array') {
        expect(node).toHaveProperty('maxItems');
        expect(node.items).toStrictEqual(expect.any(Object));
        expect(Array.isArray(node.items)).toBe(false);
      }
      const definitions = node.definitions as
        Record<string, z.core.JSONSchema.JSONSchema> | undefined;
      for (const child of [
        ...Object.values(node.properties ?? {}),
        ...Object.values(definitions ?? {}),
        ...(node.anyOf ?? []),
        node.items,
        node.not,
        node.additionalProperties,
      ])
        if (child && typeof child === 'object' && !Array.isArray(child)) verifyWire(child);
    }
    verifyWire(p.outputSchema);
    expect(p.schema_version).toBe(jsonVersion(p.outputSchema));
    const raw = fixture(b, results);
    expect(check(b, raw).checks.map((c) => c.passed)).toEqual([true, true, true, true, true]);
    expect(check(b, { ...(raw as object), unexpected: true }).checks[0]?.name).toBe('schema');
    expect(check(b, {}).artifact).toBeNull();
    expect(roleArtifactSchema.parse({ ...b, output: raw }).role).toBe(b.role);
  },
);
it('rewrites only homogeneous tuples and keeps both role parsers strict about intervals', () => {
  expect(() => modelOutputSchema(z.tuple([z.number(), z.string()]))).toThrow(/heterogeneous/i);
  expect(() => modelOutputSchema(z.tuple([z.number(), z.number().min(1)]))).toThrow();
  const wireInterval = {
    anyOf: [
      { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
      { type: 'null' },
    ],
  };
  expect(rolePrompt({ role: 'editor' }, pin.rules_version).outputSchema).toHaveProperty(
    'properties.numbers.items.properties.interval',
    wireInterval,
  );
  expect(
    rolePrompt({ role: 'researcher', variant: 'd1' }, pin.rules_version).outputSchema,
  ).toHaveProperty(
    'properties.sourcing.items.properties.options.items.properties.cost.properties.interval',
    wireInterval,
  );
  const record = computeFormula(
    'labor_minutes_v1',
    rows('labor_minutes_v1', [1, 1, 1, 1, 1], [2, 2, 2, 2, 2]),
  );
  const d1 = roleSchemas['researcher-d1'].parse(
    fixture({ role: 'researcher', variant: 'd1' }, results),
  );
  for (const interval of [[5, 10], [5], [5, 10, 15], [10, 5]]) {
    const cost = { ...record, interval };
    const accepted = interval.length === 2 && interval[0]! <= interval[1]!;
    expect(roleSchemas.editor.safeParse({ ...editor, numbers: [cost] }).success).toBe(accepted);
    expect(
      roleSchemas['researcher-d1'].safeParse({
        ...d1,
        sourcing: [
          {
            material: '材料',
            options: [{ description: '报价', restrictions: null, evidence_refs: [], cost }],
          },
        ],
      }).success,
    ).toBe(accepted);
  }
});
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
it('checks a scope date against only the evidence of its own host claim', () => {
  const first = structuredClone(host.claims[0]!);
  first.scope.time_window = '截至2026-11-26';
  const other = { ...first, local_id: 'C2', support: ['E2'] };
  expect(check({ role: 'host' }, { ...host, claims: [first] }).artifact).not.toBeNull();
  expect(check({ role: 'host' }, { ...host, claims: [first, other] }).checks).toEqual([
    {
      name: 'numbers',
      passed: false,
      detail: 'claims[1].scope.time_window: unsubstantiated numeric text',
    },
  ]);
  first.scope.time_window = '截至2026-11-27';
  expect(check({ role: 'host' }, { ...host, claims: [first] }).artifact).toBeNull();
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
    ['编号 200', null, 200, false],
    ['预算 ￥2万', '元→分', 200, false],
    ['预算 1，200元', '元→分', 20000, false],
    ['预算 1e2元', '元→分', 200, false],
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
it('offers only excerpt-backed price options and input-specific pinned costs for the incident shape', () => {
  const b = { role: 'researcher', variant: 'd2' } as const;
  const cited = evidence.map((e, i) => ({ ...e, excerpt: ['￥200元', '￥99.00'][i]! }));
  const price = {
    ...computeFormula('net_contribution_v1', []),
    kind: 'observed' as const,
    metric: 'observed_price',
    unit: '人民币分 / 项',
    estimate: 20000,
    evidence_refs: ['E1'],
    formula_id: null,
    missing_inputs: [],
  };
  const card = {
    ...editor,
    numbers: [
      price,
      { ...price, estimate: 9900, unit: '人民币分 / 套餐', evidence_refs: ['E2'] },
      { ...price, estimate: 9901, evidence_refs: ['E2'] },
      { ...price, evidence_refs: ['outside'] },
    ],
  };
  const rules = structuredClone(pin.rules);
  rules.cost_assumptions.find((p) => p.assumption_id === 'reference_hourly_labor')!.value = 7100;
  const guide = economicsInputGuide(card, cited, rules);
  const options = (input: string) => guide.inputs.find((r) => r.input === input)!.candidate_options;
  expect(options('price_fen')).toEqual([
    { ref: 'E1', value: 20000, conversion: '元→分', unit: 'fen', source: 'evidence' },
    { ref: 'E2', value: 9900, conversion: '元→分', unit: 'fen', source: 'evidence' },
  ]);
  expect(options('reference_hourly_labor')).toEqual([
    {
      ref: 'reference_hourly_labor',
      value: 7100,
      conversion: null,
      unit: 'fen',
      source: 'cost_assumption',
    },
  ]);
  const d = roleSchemas['researcher-d2'].parse(fixture(b));
  for (const row of d.inputs) if (options(row.input).length) row.candidates = options(row.input);
  d.status = 'completed';
  const context = { ...ctx(b), evidence: cited, rules };
  expect(validateOutput(d, context).artifact?.output).toMatchObject({
    status: 'insufficient_inputs',
  });
  expect(d.status).toBe('completed');
  for (const [input, candidate] of [
    ['price_fen', { ...options('price_fen')[0], ref: 'E2' }],
    ['reference_hourly_labor', { ...options('reference_hourly_labor')[0], value: 6000 }],
    ['reference_hourly_labor', { ...options('reference_hourly_labor')[0], conversion: '除以60' }],
    ['production_min', options('initial_prep_min')[0]],
  ] as const) {
    const invalid = structuredClone(d);
    Object.assign(invalid.inputs.find((r) => r.input === input)!.candidates[0]!, candidate);
    expect(validateOutput(invalid, context).artifact, input).toBeNull();
  }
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
  const r = { ...results, pin: loadRules(undefined, 'legacy'), card, review },
    base = projectResearch(run, r)!;
  expect(base.card).toMatchObject({
    score: 85,
    grade: 'S',
    unknown_dimensions: ['hourly_return'],
    recommendable: false,
  });
  expect(projectResearch(run, { ...r, revealed: false })?.review?.comparison).toEqual([]);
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

it('normalizes seven pinned dimensions and separates deferred hourly return from unknown zeroes', () => {
  const run = newRun('run', defaultConfig(), results.snapshot!.at);
  const card = structuredClone(editor);
  const review = structuredClone(results.review!);
  review.mode = 'independent';
  review.output.verdict = 'supports_action';
  card.evidence_level = { level: 'E2', basis: ['E1'] };
  for (const v of Object.values(card.veto)) v.result = 'pass';
  const project = () => projectResearch(run, { ...results, card, review })!.card!;
  for (const d of ['demand', 'timing', 'competition', 'acquisition'] as const)
    card.dimensions[d] = {
      tier: d === 'acquisition' ? 1 : pin.rules.dimensions[d].tiers.at(-1)!.tier,
      basis: ['E1'],
      reason: '合成材料',
    };
  expect(project()).toMatchObject({
    score: 71,
    grade: 'A',
    recommendable: true,
    score_basis: { earned: 60, possible: 85 },
    deferred_dimensions: ['hourly_return'],
    unknown_dimensions: ['delivery', 'automation', 'aftercare'],
    dimensions: {
      hourly_return: { points: null, tier: null },
      delivery: { points: 0, tier: null },
    },
  });
  card.evidence_level.level = 'E1';
  expect(project().recommendable).toBe(false);
  card.evidence_level.level = 'E2';
  card.dimensions.acquisition.tier = null;
  expect(project()).toMatchObject({ score: 65, grade: 'B', recommendable: false });
  for (const d of Object.keys(card.dimensions) as (keyof typeof card.dimensions)[])
    card.dimensions[d].tier = pin.rules.dimensions[d].tiers.at(-1)!.tier;
  expect(project()).toMatchObject({ score: 100, grade: 'S', unknown_dimensions: [] });
  card.dimensions.demand.tier = 2;
  card.dimensions.automation.tier = 1;
  // 71/85 rounds to 84; at 73/85 the S threshold is met.
  expect(project()).toMatchObject({ score: 84, grade: 'A' });
  card.dimensions.automation.tier = 2;
  expect(project()).toMatchObject({ score: 86, grade: 'S' });
});

it('collects bounded, program-generated failures across review topics and validation rules', () => {
  const b = { role: 'reviewer' } as const;
  const raw = structuredClone(reviewer);
  const demand = raw.questions.find((q) => q.topic === 'demand')!;
  const payer = raw.questions.find((q) => q.topic === 'payer')!;
  Object.assign(demand, { status: 'inferred', assumptions: ['适用于同类买方'] });
  Object.assign(payer, { status: 'corroborated', support: ['E1', 'E2'] });
  expect(check(b, raw).artifact).not.toBeNull();
  const sentinel = 'CANARY-自由文本-<script>';
  demand.assumptions = [];
  payer.support = ['E1', 'E1'];
  payer.opposition = ['E2'];
  demand.judgment = sentinel + ' https://example.org/ 9999元';
  raw.risk_signals = [{ kind: 'other', note: sentinel, evidence_id: 'CANARY-bad-ref' }];
  const failed = check(b, raw);
  expect(failed.artifact).toBeNull();
  const details = failed.checks.flatMap((c) => c.detail.split('\n'));
  expect(details).toEqual(
    expect.arrayContaining([
      'questions[topic=demand]: inferred requires assumptions',
      'questions[topic=payer]: corroborated requires two distinct source domains',
      'questions[topic=payer]: corroborated requires empty opposition',
      'risk_signals[0].evidence_id: reference outside stage input',
    ]),
  );
  expect(failed.checks.map((c) => c.name)).toEqual(['references', 'structure', 'numbers', 'links']);
  expect(details.join(' ')).not.toMatch(/CANARY|script|example.org|9999/);
  const invalidSchema = {
    ...raw,
    [sentinel]: sentinel,
    questions: raw.questions.map(({ assumptions, ...q }) => q),
  };
  const schemaDetails = check(b, invalidSchema).checks[0]!.detail;
  expect(schemaDetails).toContain('questions[topic=demand]: inferred requires assumptions');
  expect(schemaDetails).not.toContain(sentinel);
  const claims = Array.from({ length: 30 }, (_, i) => ({
    ...host.claims[0],
    local_id: 'C' + (i + 1),
    status: 'corroborated',
  }));
  const limited = check({ role: 'host' }, { ...host, claims }).checks.flatMap((c) =>
    c.detail.split('\n'),
  );
  expect(limited).toHaveLength(20);
  expect(limited).toContain('claims[C7]: corroborated requires two distinct source domains');
});
it('reads earlier settled reviewer questions without modifying the event or accepting them as new output', () => {
  const old = { ...reviewer, questions: reviewer.questions.map(({ assumptions, ...q }) => q) };
  const event = {
    attempt_id: 'old',
    outcome: 'completed',
    tick: 1,
    content_hash: null,
    artifact: { role: 'reviewer', output: old },
  };
  const read = readSettlement(2, event);
  expect(read.artifact).toMatchObject({ output: { questions: reviewer.questions } });
  expect(event.artifact.output.questions[0]).not.toHaveProperty('assumptions');
  expect(check({ role: 'reviewer' }, old).artifact).toBeNull();
});

it('pins the combined lens across the Beijing date boundary and accepts earlier scheduled runs', () => {
  const config = { ...defaultConfig(), mode: 'discovery' as const };
  const run = newRun('run', config, '2026-01-31T16:00:00Z');
  expect(run.config).toMatchObject({ discovery_lens: 'combined' });
  expect(run.trend_window).toEqual({
    start_date: '2026-01-19',
    end_date: '2026-02-01',
    days: 14,
    timezone: 'Asia/Shanghai',
  });
  const { trend_window, ...old } = run;
  const legacy = scheduleEvents.RunScheduled.parse({
    run: { ...old, config },
    workspace_id: 'ws',
    tick: 0,
    active_ms: 1,
    deadline_ms: 1,
    grace_ms: 0,
  });
  expect(legacy.run.config).not.toHaveProperty('discovery_lens');
  expect(legacy.run).not.toHaveProperty('trend_window');
  expect(surferSlice(0, 1, 'combined').cells).toHaveLength(40);
  expect(surferSlice(0, 1, 'demand').query_roles).not.toContain('recent_trend');
});
it.each(['host', 'reviewer'] as const)(
  'binds %s motives to buyer words, source attribution and nonempty assumptions',
  (role) => {
    const b = { role };
    const quote = '求现成的';
    const motive = {
      category: 'convenience',
      status: 'source_statement_checked',
      evidence_id: 'E1',
      quote,
      assumption: null,
    };
    const raw = role === 'host' ? host : reviewer;
    const source = {
      ...evidence[0]!,
      excerpt: quote,
      model_proposal: {
        proposed_type: 'explicit_paid_request' as const,
        buyer_voice: { quote, kind: 'reason' as const },
      },
    };
    const context = { ...ctx(b), evidence: [source] };
    const valid = (m: object) =>
      validateOutput({ ...raw, buyer_motives: [{ ...motive, ...m }] }, context).artifact;
    expect(valid({})).not.toBeNull();
    for (const patch of [
      { evidence_id: 'foreign' },
      { quote: '无此原话' },
      { quote: ' ' },
      { status: 'inferred' },
      { status: 'inferred', assumption: ' ' },
    ])
      expect(valid(patch)).toBeNull();
    expect(valid({ status: 'inferred', assumption: '假设对方希望节省时间' })).not.toBeNull();
    expect(
      validateOutput(
        { ...raw, buyer_motives: [motive] },
        {
          ...context,
          evidence: [
            {
              ...source,
              model_proposal: { ...source.model_proposal, buyer_voice: { quote, kind: 'other' } },
            },
          ],
        },
      ).artifact,
    ).toBeNull();
  },
);
it.each(['reviewer', 'editor'] as const)(
  'caps %s payment grades using only cited payment evidence',
  (role) => {
    const raw = role === 'reviewer' ? reviewer : editor;
    const review = structuredClone(results.review!);
    review.output.evidence_level.level = 'E3';
    const valid = (
      level: string,
      p: NonNullable<ValidationInput['evidence'][number]['model_proposal']>,
    ) =>
      validateOutput(
        { ...raw, evidence_level: { ...raw.evidence_level, level, basis: ['E1'] } },
        {
          ...ctx({ role }),
          results: { ...results, review },
          evidence: [
            {
              ...evidence[0]!,
              excerpt: '原创攻略 ' + (p.platform_counter?.display ?? '实付12元'),
              model_proposal: p,
            },
          ],
        },
      ).artifact;
    const sales = {
      proposed_type: 'platform_sales' as const,
      platform_counter: { kind: 'units_sold' as const, display: '已售 83 件' },
    };
    expect(valid('E2', sales)).not.toBeNull();
    expect(valid('E3', sales)).toBeNull();
    expect(
      valid('E2', { ...sales, platform_counter: { kind: 'units_sold', display: '已售 0 件' } }),
    ).toBeNull();
    for (const proposed_type of [
      'trend_trigger',
      'seller_offer',
      'seller_claim',
      'pain_signal',
    ] as const)
      expect(valid('E2', { proposed_type })).toBeNull();
    expect(valid('E3', { proposed_type: 'buyer_budget' })).toBeNull();
    expect(valid('E3', { proposed_type: 'reported_transaction' })).toBeNull();
    const assessment = intakeAssessment('E1');
    assessment.provenance_status = 'independent';
    const independent = () =>
      validateOutput(
        { ...raw, evidence_level: { ...raw.evidence_level, level: 'E3', basis: ['E1'] } },
        {
          ...ctx({ role }),
          results: { ...results, review },
          evidence: [
            {
              ...evidence[0]!,
              model_proposal: { proposed_type: 'reported_transaction' },
              assessment,
            },
          ],
        },
      ).artifact;
    expect(independent()).toBeNull();
    Object.assign(assessment, {
      semantic_status: 'assessed',
      assessed_type: 'reported_transaction',
      quote_match_status: 'matched',
    });
    expect(independent()).not.toBeNull();
    expect(
      valid('E3', {
        proposed_type: 'reported_transaction',
        transaction_fields: { offering: '原创攻略', payment: '实付12元' },
      }),
    ).not.toBeNull();
  },
);
it.each(['reviewer', 'editor'] as const)(
  'requires a qualifying non-relayed transaction for %s E3, even with mixed citations',
  (role) => {
    const raw = role === 'reviewer' ? reviewer : editor;
    const review = structuredClone(results.review!);
    review.output.evidence_level.level = 'E3';
    const reported = {
      evidence_id: 'E1',
      source_url: 'https://one.example/tx',
      excerpt: '桌游收纳，实付12元',
      model_proposal: {
        proposed_type: 'reported_transaction' as const,
        transaction_fields: { offering: '桌游收纳', payment: '实付12元' },
      },
    };
    const relayed = {
      ...reported,
      external_relay: {
        max_evidence_level: 'E2' as const,
        request_id: 'relay',
        question_id: 'Q1',
        observed_at: '2026-11-28T10:00:00Z',
        published_at: null,
      },
    };
    const native = { ...reported, evidence_id: 'E2' };
    const grade = (level: string, extra: ValidationInput['evidence'], basis: string[]) =>
      validateOutput(
        { ...raw, evidence_level: { ...raw.evidence_level, level, basis } },
        {
          ...ctx({ role }),
          results: { ...results, review },
          evidence: [relayed, ...extra],
        },
      ).artifact;
    expect(grade('E2', [], ['E1'])).not.toBeNull();
    expect(grade('E3', [], ['E1'])).toBeNull();
    expect(grade('E3', [native], ['E1'])).toBeNull();
    expect(
      grade('E3', [{ ...native, model_proposal: { proposed_type: 'pain_signal' } }], ['E1', 'E2']),
    ).toBeNull();
    expect(grade('E3', [native], ['E1', 'E2'])).not.toBeNull();
  },
);
it('accepts only excerpt-backed prices in card figures and D1 costs that cite relay observations', () => {
  const source = {
    ...evidence[0]!,
    external_relay: {
      max_evidence_level: 'E2' as const,
      request_id: 'relay',
      question_id: 'Q1',
      observed_at: '2026-11-28T10:00:00Z',
      published_at: null,
    },
  };
  const record = {
    ...computeFormula('reachable_orders_v1', []),
    kind: 'observed' as const,
    estimate: 1250,
    unit: '分',
    metric: 'observed_price',
    evidence_refs: ['E1'],
    missing_inputs: [],
  };
  const validate = (estimate: number, metric: string) =>
    validateOutput(
      { ...editor, numbers: [{ ...record, estimate, metric }] },
      { ...ctx({ role: 'editor' }), evidence: [source] },
    ).artifact;
  expect(validate(1250, 'observed_price')).not.toBeNull();
  expect(validate(1823, 'observed_price')).toBeNull();
  expect(validate(1250, 'reachable_demand')).toBeNull();
  const binding = { role: 'researcher', variant: 'd1' } as const;
  const research = roleSchemas['researcher-d1'].parse(fixture(binding, results));
  const cost = (estimate: number) =>
    validateOutput(
      {
        ...research,
        sourcing: [
          {
            material: '样片',
            options: [
              {
                description: '公开报价',
                restrictions: null,
                evidence_refs: ['E1'],
                cost: { ...record, estimate },
              },
            ],
          },
        ],
      },
      {
        ...ctx(binding),
        evidence: [source],
      },
    ).artifact;
  expect(cost(1250)).not.toBeNull();
  expect(cost(1823)).toBeNull();
});
it('requires a dated trigger within the pinned window, and prevents a page count from becoming a sales forecast', () => {
  const window = newRun('run', defaultConfig(), '2026-01-31T16:00:00Z').trend_window!;
  const input = { ...ctx({ role: 'editor' }), trend_window: window };
  const trend = { evidence_id: 'E1', window_status: 'possibly_over' };
  const trigger = {
    ...evidence[0]!,
    received_at: '2026-02-01T12:00:00+08:00',
    model_proposal: { proposed_type: 'trend_trigger' as const },
  };
  const validate = (e: ValidationInput['evidence'][number]) =>
    validateOutput({ ...editor, trend }, { ...input, evidence: [e] }).artifact;
  expect(validate(trigger)).not.toBeNull();
  expect(
    validate({
      ...trigger,
      model_proposal: {
        ...trigger.model_proposal,
        claimed_published_at: '2026-01-18T12:00:00+08:00',
      },
    }),
  ).toBeNull();
  expect(validate({ ...trigger, received_at: undefined })).toBeNull();
  expect(validate({ ...trigger, model_proposal: { proposed_type: 'seller_offer' } })).toBeNull();
  const sales = {
    ...evidence[0]!,
    excerpt: '已售 83 件',
    model_proposal: {
      proposed_type: 'platform_sales' as const,
      platform_counter: { kind: 'units_sold' as const, display: '已售 83 件' },
    },
  };
  const record = {
    ...computeFormula('reachable_orders_v1', []),
    kind: 'observed',
    estimate: 83,
    metric: 'reachable_demand',
    evidence_refs: ['E1'],
    missing_inputs: [],
  };
  const result = validateOutput({ ...editor, numbers: [record] }, { ...input, evidence: [sales] });
  expect(result.artifact).toBeNull();
  expect(result.checks).toContainEqual({
    name: 'structure',
    passed: false,
    detail: 'numbers[0]: trend or platform count cannot supply a business metric',
  });
  for (const summary of ['已售 99 件', '99 sold', '９９ buyers'])
    expect(
      validateOutput({ ...editor, summary }, { ...input, evidence: [sales] }).artifact,
    ).toBeNull();
});
it('checks counter labels and literal evidence at intake', () => {
  const parse = (p: object) =>
    toolInputs.submit_evidence.safeParse({
      idempotency_key: 'probe',
      source_url: 'https://example.org/demo',
      excerpt: '83 人付款',
      locator: '平台计数栏',
      language: 'zh',
      reason_refs: [],
      proposed_type: 'platform_sales',
      ...p,
    }).success;
  expect(parse({ platform_counter: { kind: 'payers', display: '83 人付款' } })).toBe(true);
  for (const p of [
    {},
    { platform_counter: { kind: 'units_sold', display: '83 人付款' } },
    { platform_counter: { kind: 'payers', display: '99 人付款' } },
    { platform_counter: { kind: 'payers', display: '3 人付款' } },
    { proposed_type: 'explicit_paid_request', buyer_voice: { kind: 'reason', quote: '我想省事' } },
  ])
    expect(parse(p)).toBe(false);
});
it('rejects numbers and inherited evaluations on variants from either author', () => {
  const variant = {
    status: 'unverified',
    payer: '玩家',
    offering: '原创攻略',
    avoids: ['ip'],
    rationale: '自行撰写。',
  };
  for (const role of ['host', 'editor'] as const) {
    const raw = role === 'host' ? host : editor;
    const valid = (patch: object) =>
      check({ role }, { ...raw, compliant_variants: [{ ...variant, ...patch }] }).artifact;
    expect(valid({})).not.toBeNull();
    for (const patch of [
      { payer: '３位买家' },
      { offering: '十条路线' },
      { rationale: '预计售出23件' },
      { score: 88 },
      { evidence_level: 'E2' },
      { recommendable: true },
    ])
      expect(valid(patch)).toBeNull();
  }
});
