import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { attachJob, jobIsEmpty, stopJob } from '../src/windows-job.js';

it.runIf(process.platform === 'win32')(
  'owns and reaps a process in a workspace outside the Windows ANSI code page',
  async () => {
    const parent = resolve('workspace/tests');
    mkdirSync(parent, { recursive: true });
    const directory = mkdtempSync(join(parent, 'job-\u{1f310}-'));
    const receipt = randomUUID() + '.exit';
    const owner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = once(owner, 'close');
    try {
      const armed = new Promise<true>((ready) =>
        attachJob(owner, directory, () => ready(true), receipt),
      );
      expect(await Promise.race([armed, closed.then(() => false)])).toBe(true);
      expect(readFileSync(join(directory, receipt + '.armed'), 'utf8')).toBe(String(owner.pid));
      expect(await jobIsEmpty(directory, receipt)).toBe(false);

      await stopJob(owner);
      await closed;
      expect(readFileSync(join(directory, receipt), 'utf8')).toBe(String(owner.pid));
      expect(await jobIsEmpty(directory, receipt)).toBe(true);
    } finally {
      await stopJob(owner)?.catch(() => {});
      if (owner.exitCode === null && owner.signalCode === null) owner.kill();
      await closed;
      rmSync(directory, { recursive: true, force: true });
    }
  },
  20000,
);
