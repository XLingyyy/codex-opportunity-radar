import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, rmdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Binding } from '@radar/contracts';

export function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}
// Resolve the existing prefix as well, so a junction cannot put a new cwd back in the workspace.
function canonical(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  if (parent === path) throw new Error('Sandbox path has no accessible ancestor');
  return join(canonical(parent), basename(path));
}
function dataRoot() {
  if (process.platform === 'win32')
    return process.env.LOCALAPPDATA ?? join(homedir(), 'AppData/Local');
  if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support');
  return process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share');
}
export function attemptDirectory(
  workspace: string,
  binding: Pick<Binding, 'run_id' | 'attempt_id'>,
  custom?: string,
) {
  const component = (id: string) => {
    // Scheduler UUIDs retain their names. Other valid binding IDs may contain
    // Windows-reserved characters, device names, or trailing dots.
    if (/^[a-f0-9-]{36}$/i.test(id) || id === 'probe-state') return id;
    return 'id-' + createHash('sha256').update(id).digest('hex');
  };
  const root =
    process.env.RADAR_SANDBOX_ROOT ?? join(dataRoot(), 'codex-opportunity-radar/sandboxes');
  const path = canonical(
    resolve(custom ?? join(root, component(binding.run_id), component(binding.attempt_id))),
  );
  if (contains(canonical(resolve(workspace)), path) || contains(canonical(tmpdir()), path))
    throw new Error('Role cwd must be outside the workspace and system temp directory');
  const parents: string[] = [];
  for (let p = dirname(path); !existsSync(p); p = dirname(p)) parents.push(p);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  mkdirSync(path, { mode: 0o700 }); // Exclusively claim a new, empty attempt directory.
  return {
    path,
    close() {
      rmSync(path, { recursive: true, force: true, maxRetries: 3 });
      for (const parent of parents) {
        try {
          rmdirSync(parent);
        } catch (e) {
          if (['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? ''))
            break;
          throw e;
        }
      }
    },
  };
}
