import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import electron from 'electron';
import { expect, it } from 'vitest';
it('commits through the real Electron executable and a fake CLI without the Node-mode flag', async () => {
  const { stdout } = await promisify(execFile)(
    electron as unknown as string,
    [resolve('apps/desktop/test/gateway-electron.mjs')],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RADAR_TEST_NODE: process.execPath },
      timeout: 40000,
      windowsHide: true,
    },
  );
  expect(stdout).toContain('RADAR_GATEWAY_COMMITTED');
}, 45000);
