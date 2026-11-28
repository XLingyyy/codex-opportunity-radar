import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acquireWriterLock } from '../src/lock.js';
import { writeJsonAtomically } from '../src/atomic-json.js';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

let dir: string;
let path: string;
beforeEach(() => {
  const parent = resolve('workspace/tests');
  mkdirSync(parent, { recursive: true });
  dir = mkdtempSync(join(parent, 'metadata-'));
  path = join(dir, 'metadata.json');
  writeJsonAtomically(path, { version: 1 });
  vi.mocked(renameSync).mockClear();
});
afterEach(() => {
  vi.mocked(renameSync).mockReset();
  rmSync(dir, { recursive: true, force: true });
});

it.runIf(process.platform === 'win32')(
  'retries a transient sharing conflict at the rename only',
  () => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1 });
      throw Object.assign(new Error('sharing conflict'), { code: 'EPERM' });
    });
    writeJsonAtomically(path, { version: 2 });
    expect(renameSync).toHaveBeenCalledTimes(2);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 2 });
    expect(readdirSync(dir)).toEqual(['metadata.json']);
  },
);

it.runIf(process.platform === 'win32')(
  'retries publishing an unoccupied guard and rejects a live owner',
  () => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('sharing conflict'), { code: 'EPERM' });
    });
    const lock = acquireWriterLock(dir);
    try {
      const owner = readFileSync(join(dir, 'writer.guard', 'owner'), 'utf8');
      expect(() => acquireWriterLock(dir)).toThrow(/lock/i);
      expect(readFileSync(join(dir, 'writer.guard', 'owner'), 'utf8')).toBe(owner);
    } finally {
      lock.release();
    }
  },
);

it('preserves the last published version and removes its temporary file on failure', () => {
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw Object.assign(new Error('disk error'), { code: 'EIO' });
  });
  expect(() => writeJsonAtomically(path, { version: 2 })).toThrow('disk error');
  expect(renameSync).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1 });
  expect(readdirSync(dir)).toEqual(['metadata.json']);
});
