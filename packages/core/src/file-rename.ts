import { renameSync } from 'node:fs';

export function renameWithRetry(source: string, target: string, canRetry = () => true) {
  // A Windows indexer or reader can briefly hold a handle without delete sharing.
  // Contended writer locks opt out as soon as another owner's guard exists.
  for (let delay = 10; ; delay *= 2) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        process.platform !== 'win32' ||
        (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') ||
        delay > 160 ||
        !canRetry()
      )
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}
