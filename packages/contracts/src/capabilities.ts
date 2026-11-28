import type { CapabilityReport } from './api.js';

export function capabilityGates(checks: CapabilityReport['checks']) {
  const passed = (name: string) => checks.some((c) => c.name === name && c.result === 'pass');
  const analysis = ['schema', 'inventory', 'turn', 'tool_surface', 'submit'].every(passed);
  return {
    analysis,
    research: analysis && passed('search'),
    independent_review: analysis && passed('review_scope'),
  };
}

export function capabilityEnabled(
  report: CapabilityReport | undefined,
  gate: keyof NonNullable<CapabilityReport['enabled']>,
) {
  return report?.enabled?.[gate] === true && capabilityGates(report.checks)[gate];
}
