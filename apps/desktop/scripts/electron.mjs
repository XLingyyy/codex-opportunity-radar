import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

export function buildDesktopSpawnArgs(args, parentEnv, profile) {
  const env = { ...parentEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const smoke = args.includes('--test-smoke');
  const argv = ['.', ...args];
  if (smoke) {
    // Chromium sees an empty private profile from process startup, even before app.ready.
    Object.assign(env, {
      APPDATA: profile,
      LOCALAPPDATA: profile,
      TMP: profile,
      TEMP: profile,
      TMPDIR: profile,
      RADAR_CODEX_EXECUTABLE: join(profile, 'unavailable-cli'),
    });
    argv.push('--user-data-dir=' + join(profile, 'profile'), '--disable-background-networking');
  }
  const options = {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env,
    stdio: args.includes('--radar-dev') ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    windowsHide: smoke,
  };
  return { argv, options };
}

export function launchDesktop(args) {
  let profile;
  if (args.includes('--test-smoke')) {
    const parent = fileURLToPath(new URL('../../../workspace/tests/', import.meta.url));
    mkdirSync(parent, { recursive: true });
    profile = mkdtempSync(join(parent, 'electron-smoke-'));
  }
  const { argv, options } = buildDesktopSpawnArgs(args, process.env, profile);
  const child = spawn(electron, argv, options);
  const timeout = profile ? setTimeout(() => child.kill(), 30000) : undefined;
  child.once('close', () => {
    clearTimeout(timeout);
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return child;
}
