// Run in Electron's Node mode in CI or as an Electron main entry during GUI review.
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Capabilities } from '../dist/main/capabilities.js';
const parent = resolve('workspace/tests');
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, 'electron-gateway-'));
let app;
if (process.type === 'browser') ({ app } = await import('electron'));
try {
  if (!process.versions.electron || !process.env.RADAR_TEST_NODE)
    throw new Error('Expected Electron and the test Node executable');
  const fixture = resolve('packages/codex-backend/test/fake.mjs');
  process.env.RADAR_TEST_CONTROL = dir;
  const cli = { file: process.env.RADAR_TEST_NODE, path: fixture, args: [fixture, 'probe-pass'] };
  const capabilities = new Capabilities(dir, async () => ({ cmd: cli, version: '0.169.1' }));
  const report = await capabilities.check();
  for (const name of ['schema', 'turn', 'submit', 'search', 'd2_offline']) {
    if (report.checks.find((c) => c.name === name)?.result !== 'pass')
      throw new Error('Unconfirmed check: ' + name);
  }
  if (
    report.checks.find((c) => c.name === 'temp_exposure')?.result !== 'not_tested' ||
    readdirSync(join(dir, 'probes')).length ||
    !(await capabilities.cached()).report.enabled.research
  )
    throw new Error('Unexpected desktop probe state');
  console.log('RADAR_GATEWAY_COMMITTED');
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
app?.quit();
