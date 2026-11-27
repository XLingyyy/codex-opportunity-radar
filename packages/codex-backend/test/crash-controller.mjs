import { rolePrompt, loadRules } from '@radar/core';
import { CodexWorkerLauncher } from '@radar/codex-backend';
// This controller is killed by its parent after the fake server has spawned a grandchild.
const [cwd, file] = process.argv.slice(2);
const launcher = new CodexWorkerLauncher({
  workspace: cwd,
  command: { file: process.execPath, path: file, args: [file, 'stubborn'] },
  endpoint: () => 'synthetic',
  report: {
    cli_version: process.env.RADAR_FAKE_CLI_VERSION ?? '0.169.1',
    enabled: { research: true },
    checks: ['schema', 'inventory', 'turn', 'tool_surface', 'submit', 'search'].map((name) => ({
      name,
      result: 'pass',
      impact: null,
    })),
  },
  settle: () => {},
});
process.once('message', (binding) => {
  const { prompt_version, schema_version, rules_version } = rolePrompt(
    binding,
    loadRules().rules_version,
  );
  launcher.start({
    binding,
    prompt_version,
    schema_version,
    rules_version,
    token: 'synthetic',
    profile: { model: 'gpt-6.2-sol', reasoning: 'low' },
  });
});
