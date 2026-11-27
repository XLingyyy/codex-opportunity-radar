import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildDesktopSpawnArgs } from '../scripts/electron.mjs';

const inherited = {
  APPDATA: 'roaming',
  LOCALAPPDATA: 'local',
  TMP: 'tmp',
  TEMP: 'temp',
  TMPDIR: 'tmpdir',
  RADAR_CODEX_EXECUTABLE: 'configured-cli',
  PATH: 'existing-path',
};
const parentEnv = Object.freeze({ ...inherited, ELECTRON_RUN_AS_NODE: '1' });

it.each([
  { mode: 'normal', args: [], stdio: 'inherit' },
  { mode: 'development', args: ['--radar-dev'], stdio: ['inherit', 'inherit', 'inherit', 'ipc'] },
])('keeps the $mode window visible and inherits the user environment', ({ args, stdio }) => {
  const { argv, options } = buildDesktopSpawnArgs(Object.freeze(args), parentEnv);
  expect(argv).toEqual(['.', ...args]);
  expect(options.windowsHide).toBe(false);
  expect(options.env).toEqual(inherited);
  expect(options.stdio).toEqual(stdio);
});

it('hides the smoke window and isolates its profile', () => {
  const profile = 'smoke-profile';
  const { argv, options } = buildDesktopSpawnArgs(
    Object.freeze(['--test-smoke']),
    parentEnv,
    profile,
  );
  expect(options.windowsHide).toBe(true);
  expect(options.env).toEqual({
    ...inherited,
    APPDATA: profile,
    LOCALAPPDATA: profile,
    TMP: profile,
    TEMP: profile,
    TMPDIR: profile,
    RADAR_CODEX_EXECUTABLE: join(profile, 'unavailable-cli'),
  });
  expect(argv).toEqual([
    '.',
    '--test-smoke',
    '--user-data-dir=' + join(profile, 'profile'),
    '--disable-background-networking',
  ]);
});
