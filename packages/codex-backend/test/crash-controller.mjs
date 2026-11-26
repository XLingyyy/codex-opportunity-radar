import { CodexWorkerLauncher } from '@radar/codex-backend';
// This controller is killed by its parent after the fake server has spawned a grandchild.
const [cwd, file] = process.argv.slice(2);
const launcher = new CodexWorkerLauncher({
  workspace: cwd,
  command: { file: process.execPath, path: file, args: [file, 'stubborn'] },
  endpoint: () => 'synthetic',
  report: {
    enabled: { research: true },
    checks: ['schema', 'inventory', 'tool_surface', 'submit', 'write', 'private', 'search'].map(
      (name) => ({ name, result: 'pass', impact: null }),
    ),
  },
  settle: () => {},
});
process.once('message', (binding) =>
  launcher.start({
    binding,
    token: 'synthetic',
    profile: { model: 'gpt-6.2-sol', reasoning: 'low' },
  }),
);
