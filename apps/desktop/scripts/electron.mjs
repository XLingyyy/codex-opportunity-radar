import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

export function launchDesktop(args) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let profile;
  if (args.includes('--test-smoke')) {
    const parent = fileURLToPath(new URL('../../../workspace/tests/', import.meta.url));
    mkdirSync(parent, { recursive: true });
    profile = mkdtempSync(join(parent, 'electron-smoke-'));
    // Chromium sees an empty private profile from process startup, even before app.ready.
    Object.assign(env, {
      APPDATA: profile,
      LOCALAPPDATA: profile,
      TMP: profile,
      TEMP: profile,
      TMPDIR: profile,
      RADAR_CODEX_EXECUTABLE: join(profile, 'unavailable-cli'),
    });
    args = [
      ...args,
      '--user-data-dir=' + join(profile, 'profile'),
      '--disable-background-networking',
    ];
  }
  const child = spawn(electron, ['.', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env,
    stdio: args.includes('--radar-dev') ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    windowsHide: true,
  });
  const timeout = profile ? setTimeout(() => child.kill(), 30000) : undefined;
  child.once('close', () => {
    clearTimeout(timeout);
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return child;
}
