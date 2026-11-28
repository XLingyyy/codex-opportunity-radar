import { formulas, type Artifact, type LaunchEconomicsD2 } from '@radar/contracts';
import { questions } from './role-data.js';
import { evidenceNumber, pinnedCandidate, supportedRelayPrice } from './economics-inputs.js';
import { economicsAvailability, inputUnit } from './metrics.js';
import type { Check, ValidationInput } from './validation-context.js';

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
    const availability = economicsAvailability(d, privateInputs);
    if (!privateInputs && !c.hasOperatingScope)
      return {
        ...d,
        status: availability.status === 'insufficient_inputs' ? availability.status : d.status,
      };
    // Private inputs publish only program-derived details after the raw text and link checks.
    return { ...d, notes: [], ...availability };
  } catch {
    check(false, 'inputs', 'computed record exceeds contract');
  }
}
export function validateResearch(
  a: Extract<Artifact, { role: 'researcher' }>,
  c: ValidationInput,
  check: Check,
) {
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
  for (const [i, material] of d.sourcing.entries()) {
    for (const [j, option] of material.options.entries()) {
      const cost = option.cost;
      const cited = c.evidence.filter((e) => cost.evidence_refs.includes(e.evidence_id));
      if (
        cost.kind !== 'unavailable' &&
        (cited.some((e) => e.external_relay) ||
          (c.relay_run && (cost.kind === 'observed' || !cited.length)))
      )
        check(
          supportedRelayPrice(cost, cited),
          'sourcing[' + i + '].options[' + j + '].cost',
          'relayed costs require an excerpt-backed observed price',
        );
    }
  }
  if (d.status === 'completed') {
    check(d.workflow.length, 'workflow', 'completed research requires workflow');
    check(
      d.acquisition_channels.length,
      'acquisition_channels',
      'completed research requires channels',
    );
    for (const key of ['acquisition_channels', 'answers'] as const)
      d[key].forEach((x, i) =>
        check(x.evidence_refs.length, key + '[' + i + ']', 'completed research requires evidence'),
      );
  }
}
