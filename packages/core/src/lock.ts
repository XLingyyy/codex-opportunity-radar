import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { renameWithRetry } from './file-rename.js';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

const ownerSchema = z.object({
  host: z.string(),
  pid: z.number().int().positive().safe(),
  nonce: z.uuid().optional(),
});
type Owner = z.infer<typeof ownerSchema>;
const refusal = 'Workspace writer lock exists; inspect the owner and recover manually offline';
function ownerAt(path: string): Owner {
  try {
    return ownerSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    throw new Error(refusal);
  }
}
function requireDead(owner: Owner) {
  if (owner.host === hostname()) {
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    }
  }
  throw new Error(refusal);
}
function fingerprint(owner: Owner) {
  return createHash('sha256').update(JSON.stringify(owner)).digest('hex');
}
export function acquireWriterLock(directory: string) {
  const owner = { host: hostname(), pid: process.pid, nonce: randomUUID() };
  const gate = join(directory, 'writer.guard');
  const candidate = join(directory, 'writer-candidate-' + owner.nonce);
  const legacy = join(directory, 'writer.lock');
  mkdirSync(candidate, { mode: 0o700 });
  try {
    writeFileSync(join(candidate, 'owner'), JSON.stringify(owner), { mode: 0o600, flush: true });
    for (;;) {
      try {
        renameWithRetry(candidate, gate, () => !existsSync(gate));
        break;
      } catch (error) {
        if (!existsSync(gate)) throw error;
      }
      const previous = ownerAt(join(gate, 'owner'));
      requireDead(previous);
      // A nonempty directory cannot replace another nonempty directory. Even a
      // delayed contender cannot rename a new owner's gate over this tombstone.
      try {
        renameSync(gate, join(directory, 'writer-recovered-' + fingerprint(previous)));
      } catch {
        throw new Error(refusal);
      }
    }
  } finally {
    if (existsSync(candidate)) rmSync(candidate, { recursive: true });
  }
  function releaseGuard() {
    renameWithRetry(gate, candidate, () => !existsSync(candidate));
    rmSync(candidate, { recursive: true });
  }
  try {
    if (existsSync(legacy)) {
      const previous = ownerAt(legacy);
      requireDead(previous);
      // Covers v1 workspaces as well as crashes after publishing the v2 guard.
      renameSync(legacy, join(directory, 'writer-previous-' + fingerprint(previous)));
    }
    const recoveries = new Map<string, Owner>();
    for (const name of readdirSync(directory)) {
      if (name.startsWith('writer-recovered-') || name.startsWith('writer-previous-')) {
        const previous = ownerAt(
          name.startsWith('writer-recovered-')
            ? join(directory, name, 'owner')
            : join(directory, name),
        );
        recoveries.set(fingerprint(previous), previous);
      }
    }
    writeFileSync(legacy, JSON.stringify(owner), { flag: 'wx', mode: 0o600, flush: true });
    return {
      recoveries,
      release() {
        unlinkSync(legacy);
        releaseGuard();
      },
    };
  } catch (error) {
    releaseGuard();
    throw error;
  }
}
