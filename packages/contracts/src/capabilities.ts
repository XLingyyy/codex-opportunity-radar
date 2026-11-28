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

export function verifiedCapabilities(report: CapabilityReport | undefined) {
  if (!report?.enabled) return undefined;
  const passed = capabilityGates(report.checks);
  const { analysis, research, independent_review } = report.enabled;
  return {
    ...(analysis !== undefined && { analysis: analysis && passed.analysis }),
    research: research && passed.research,
    independent_review: independent_review && passed.independent_review,
  };
}

export function capabilityEnabled(
  report: CapabilityReport | undefined,
  gate: keyof NonNullable<CapabilityReport['enabled']>,
) {
  return verifiedCapabilities(report)?.[gate] === true;
}
