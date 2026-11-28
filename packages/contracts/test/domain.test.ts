import { expect, it } from 'vitest';
import {
  numberRecordSchema,
  runConfigSchema,
  stage,
  role,
  stageForRole,
  roleForStage,
  type NumberRecord,
} from '@radar/contracts';
import { defaultConfig } from '@radar/mock-api';

it('assigns every working stage to exactly one role and leaves decisions to the user', () => {
  const working = stage.options.filter((id) => id !== 'awaiting-decision');
  expect(role.options.map((id) => stageForRole[id]).sort()).toEqual([...working].sort());
  for (const id of role.options) expect(roleForStage(stageForRole[id])).toBe(id);
});

const unavailable: NumberRecord = {
  kind: 'unavailable',
  metric: 'paid_conversion_rate',
  unit: '%',
  scope: { buyer_segment: null, channel: null, observation_window: null },
  sample: { successes: null, eligible_completed_trials: null },
  formula_id: null,
  estimate: null,
  interval: null,
  interval_kind: null,
  evidence_refs: [],
  assumptions: [],
  missing_inputs: ['完整尝试记录'],
  limitations: [],
  invalidation_conditions: [],
};
it('keeps unavailable metrics null and distinguishes assumptions, observations and statistical intervals', () => {
  expect(numberRecordSchema.parse(unavailable)).toEqual(unavailable);
  expect(numberRecordSchema.safeParse({ ...unavailable, estimate: 0 }).success).toBe(false);
  const scenario = {
    ...unavailable,
    kind: 'scenario',
    metric: 'delivery_time',
    unit: '小时',
    missing_inputs: [],
    interval: [2, 4],
    interval_kind: 'scenario_bounds',
    formula_id: 'user_bounds',
    assumptions: [{ value: '每条 2–4 小时', source: '合成用户设定' }],
  };
  expect(numberRecordSchema.safeParse(scenario).success).toBe(true);
  expect(
    numberRecordSchema.safeParse({ ...scenario, interval_kind: 'confidence_interval' }).success,
  ).toBe(false);
  expect(numberRecordSchema.safeParse({ ...scenario, assumptions: [] }).success).toBe(false);
  const observed = {
    ...scenario,
    kind: 'observed',
    interval_kind: 'observed_range',
    assumptions: [],
    evidence_refs: ['E-07'],
  };
  expect(numberRecordSchema.safeParse(observed).success).toBe(true);
  expect(numberRecordSchema.safeParse({ ...observed, evidence_refs: [] }).success).toBe(false);
});
it('requires scoped conversion data, a valid denominator and provenance for empirical estimates', () => {
  const measured = {
    ...unavailable,
    kind: 'empirical_estimate',
    estimate: 20,
    interval: [10.5, 34.76],
    interval_kind: 'confidence_interval',
    scope: { buyer_segment: '合成客群', channel: '合成渠道', observation_window: '14 天' },
    sample: { successes: 8, eligible_completed_trials: 40 },
    evidence_refs: ['E-synthetic'],
    formula_id: 'wilson',
    missing_inputs: [],
  };
  expect(numberRecordSchema.safeParse(measured).success).toBe(true);
  for (const change of [
    { scope: unavailable.scope },
    { sample: { successes: 0, eligible_completed_trials: 0 } },
    { sample: { successes: 8, eligible_completed_trials: 7 } },
    { interval: [-1, 20] },
    { formula_id: null },
  ]) {
    expect(numberRecordSchema.safeParse({ ...measured, ...change }).success).toBe(false);
  }
});
it('requires all five model profiles and the mode-specific selection', () => {
  const config = defaultConfig();
  expect(
    runConfigSchema.safeParse({ ...config, profiles: { surfer: config.profiles.surfer } }).success,
  ).toBe(false);
  expect(runConfigSchema.safeParse({ ...config, opportunity_id: 'OR-7F3A' }).success).toBe(false);
  expect(runConfigSchema.safeParse({ ...config, mode: 'discovery' }).success).toBe(true);
  expect(runConfigSchema.safeParse({ ...config, opportunity_id: undefined }).success).toBe(false);
  for (const topic of [undefined, '', '  '])
    expect(runConfigSchema.parse({ ...config, mode: 'discovery', topic })).not.toHaveProperty(
      'topic',
    );
});
