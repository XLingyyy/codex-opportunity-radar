import {
  execFile,
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const jobs = new WeakMap<ChildProcess, { stop: () => Promise<void> }>();
const source = fileURLToPath(new URL('../windows/OwnedJob.cs', import.meta.url));
const init = "$ErrorActionPreference='Stop'; Add-Type -Path $env:RADAR_JOB_SOURCE; ";
function powershell() {
  return join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
}
export async function jobIsEmpty(scratch: string, receipt: string) {
  const temp = mkdtempSync(join(scratch, '.job-'));
  try {
    const { stdout } = await promisify(execFile)(
      powershell(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        init + '[RadarOwnedJob]::Empty($env:RADAR_JOB_RECEIPT)',
      ],
      {
        cwd: scratch,
        windowsHide: true,
        timeout: 10000,
        env: {
          ...process.env,
          TEMP: temp,
          TMP: temp,
          RADAR_JOB_SOURCE: source,
          RADAR_JOB_RECEIPT: receipt,
        },
      },
    );
    return stdout.trim() === 'True';
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
export function attachJob(
  owner: ChildProcessWithoutNullStreams,
  scratch: string,
  start: () => void,
  receipt?: string,
) {
  const temp = mkdtempSync(join(scratch, '.job-'));
  const host = spawn(
    powershell(),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      init + '[RadarOwnedJob]::Monitor([int]$env:RADAR_JOB_PID,$env:RADAR_JOB_RECEIPT)',
    ],
    {
      cwd: scratch,
      windowsHide: true,
      env: {
        ...process.env,
        TEMP: temp,
        TMP: temp,
        RADAR_JOB_SOURCE: source,
        RADAR_JOB_PID: String(owner.pid),
        RADAR_JOB_RECEIPT: receipt ?? '',
      },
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
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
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
