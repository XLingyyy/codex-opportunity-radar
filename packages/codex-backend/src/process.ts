import {
  execFile,
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { attachJob, stopJob } from './windows-job.js';
import { setTimeout as delay } from 'node:timers/promises';
export interface Command {
  file: string;
  args: string[];
  path: string;
}
export function command(
  executable = process.env.RADAR_CODEX_EXECUTABLE ?? 'codex',
  prefix: string[] = [],
): Command {
  const win = process.platform === 'win32';
  const explicit = isAbsolute(executable) || /[\\/]/.test(executable);
  const bases = explicit
    ? [resolve(executable)]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => resolve(dir, executable));
  const paths = bases.flatMap((file) =>
    win && !extname(file) ? [file + '.exe', file + '.cmd'] : [file],
  );
  const path = paths.find((file) => existsSync(file) && statSync(file).isFile());
  if (!path) throw new Error('CLI executable unavailable');
  // npm's Windows wrapper ultimately invokes this package bin. Never interpret batch content.
  if (win && extname(path).toLowerCase() === '.cmd') {
    if (basename(path).toLowerCase() !== 'codex.cmd') throw new Error('Unsupported npm Codex shim');
    const dir = dirname(path);
    const bin = [
      join(dir, 'node_modules/@openai/codex/bin/codex.js'),
      join(dir, '../@openai/codex/bin/codex.js'),
    ].find(existsSync);
    if (!bin) throw new Error('Unsupported npm Codex shim layout');
    // The npm shim needs a real Node interpreter. Keep Electron's Node-mode flag out of Codex.
    const node = process.versions.electron
      ? [
          join(dir, 'node.exe'),
          ...(process.env.PATH ?? '')
            .split(delimiter)
            .filter(Boolean)
            .map((p) => join(p, 'node.exe')),
        ].find(existsSync)
      : process.execPath;
    if (!node) throw new Error('Node executable unavailable');
    return { path, file: node, args: [bin, ...prefix] };
  }
  return { path, file: path, args: prefix };
}
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
export function codexEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
export function nodeModeEnv(): Record<string, string> {
  return process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
}
export const runFile = promisify(execFile);
export async function cliVersion(cmd: Command, cwd?: string, signal?: AbortSignal) {
  const { stdout } = await runFile(cmd.file, [...cmd.args, '--version'], {
    cwd,
    signal,
    env: codexEnv(),
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 4096,
  });
  const version = /^codex(?:-cli)?\s+(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?:\s|$)/.exec(
    stdout.trim(),
  )?.[1];
  if (!version) throw new Error('无法识别 CLI 版本');
  return version;
}
export async function stdioOptions(cmd: Command, cwd: string, signal: AbortSignal) {
  const { stdout } = await runFile(cmd.file, [...cmd.args, 'app-server', '--help'], {
    cwd,
    env: codexEnv(),
    signal,
    windowsHide: true,
    timeout: 10000,
    maxBuffer: 256 * 1024,
  });
  // CLI switches are outside the JSON schema. Use only opt-outs advertised by this executable.
  const flags = (stdout.match(/--[a-z0-9-]+/g) ?? []).filter((flag) =>
    /^--no-(?:use-)?(?:shared-(?:(?:background|app-server)-)?(?:service|daemon|process|server)|shared-app-server|daemon)$/.test(
      flag,
    ),
  );
  return [...new Set(flags)];
}
export async function killTree(child: ChildProcess, closed: Promise<void>) {
  const pid = child.pid;
  if (!pid) {
    await closed;
    return;
  }
  if (process.platform === 'win32') {
    try {
      if (child.exitCode === null && child.signalCode === null && alive(pid))
        await runFile(
          join(process.env.SystemRoot!, 'System32/taskkill.exe'),
          ['/PID', String(pid), '/T', '/F'],
          {
            windowsHide: true,
            timeout: 10000,
          },
        );
    } catch (error) {
      const confirmed = stopJob(child);
      if (!confirmed) throw error;
      await confirmed;
    }
    await stopJob(child);
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  }
  for (let i = 0; i < 200 && alive(process.platform === 'win32' ? pid : -pid); i++) await delay(25);
  if (alive(process.platform === 'win32' ? pid : -pid))
    throw new Error('Process tree exit unconfirmed');
  await closed;
}
export function launch(cmd: Command, cwd: string, args: string[], receipt?: string, scratch = cwd) {
  // A dedicated Windows parent keeps a live taskkill target and monitors the controller IPC.
  const child = spawn(process.execPath, [fileURLToPath(new URL('./owner.js', import.meta.url))], {
    cwd,
    shell: false,
    windowsHide: true,
    env: { ...process.env, ...nodeModeEnv() },
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const start = () => child.send({ file: cmd.file, args: [...cmd.args, ...args] }, () => {});
  try {
    if (process.platform === 'win32')
      attachJob(child as ChildProcessWithoutNullStreams, scratch, start, receipt);
    else start();
  } catch (error) {
    child.kill();
    throw error;
  }
  return child as ChildProcessWithoutNullStreams;
}
