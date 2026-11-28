import {
  execFile,
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const jobs = new WeakMap<ChildProcess, { stop: () => Promise<void> }>();
const source = fileURLToPath(new URL('../windows/OwnedJob.cs', import.meta.url));
// Windows PowerShell's Add-Type source compiler loses characters outside the ANSI
// code page in its absolute output path. Give the same framework compiler a
// relative output name inside this monitor's private working directory.
const init = `
$ErrorActionPreference = 'Stop'
$compiler = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
& $compiler /nologo /noconfig /target:library /reference:System.dll /out:OwnedJob.dll $env:RADAR_JOB_SOURCE | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Add-Type -LiteralPath './OwnedJob.dll'
`;
function powershell() {
  return join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
}
function jobHostOptions(scratch: string, receipt?: string) {
  const cwd = mkdtempSync(join(resolve(scratch), '.job-'));
  return {
    cwd,
    windowsHide: true,
    env: {
      ...process.env,
      TEMP: cwd,
      TMP: cwd,
      RADAR_JOB_SOURCE: source,
      RADAR_JOB_RECEIPT: receipt ? resolve(scratch, receipt) : '',
    },
  };
}
export async function jobIsEmpty(scratch: string, receipt: string) {
  const options = jobHostOptions(scratch, receipt);
  try {
    const { stdout } = await promisify(execFile)(
      powershell(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        init + '[RadarOwnedJob]::Empty($env:RADAR_JOB_RECEIPT)',
      ],
      { ...options, timeout: 10000 },
    );
    return stdout.trim() === 'True';
  } finally {
    rmSync(options.cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
export function attachJob(
  owner: ChildProcessWithoutNullStreams,
  scratch: string,
  start: () => void,
  receipt?: string,
) {
  const options = jobHostOptions(scratch, receipt);
  const host = spawn(
    powershell(),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      init + '[RadarOwnedJob]::Monitor([int]$env:RADAR_JOB_PID,$env:RADAR_JOB_RECEIPT)',
    ],
    {
      ...options,
      env: { ...options.env, RADAR_JOB_PID: String(owner.pid) },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  let ready = false,
    stopped = false,
    closing = false;
  host.stderr.resume();
  host.stdin.on('error', () => {});
  createInterface({ input: host.stdout }).on('line', (line) => {
    if (line === 'READY') {
      ready = true;
      if (!closing) start();
    }
    if (line === 'STOPPED') stopped = true;
  });
  host.on('error', () => {});
  const closed = new Promise<void>((resolve, reject) =>
    host.once('close', () => {
      rmSync(options.cwd, { recursive: true, force: true, maxRetries: 3 });
      if (!ready) {
        owner.kill();
        if (closing) resolve();
        else reject(new Error('Could not establish Windows job ownership'));
      } else if (!stopped) reject(new Error('Windows job exit unconfirmed'));
      else resolve();
    }),
  );
  void closed.catch(() => {
    owner.kill();
  });
  const stop = () => {
    if (!closing) {
      closing = true;
      host.stdin.end('\n');
    }
    return closed;
  };
  owner.once('exit', () => {
    if (!closing) void stop().catch(() => {});
  });
  jobs.set(owner, { stop });
}
export function stopJob(owner: ChildProcess) {
  return jobs.get(owner)?.stop();
}
