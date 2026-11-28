import { existsSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { id, timestamp, type WorkspaceInfo } from '@radar/contracts';
import { writeJsonAtomically } from '@radar/core';

export class UserError extends Error {}
const entry = z.strictObject({
  workspace_id: id,
  path: z.string().refine(isAbsolute),
  last_opened_at: timestamp,
});
export type Recent = z.infer<typeof entry>;
export function within(parent: string, child: string) {
  const part = relative(parent, child);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}
export function forbidden(path: string, roots: string[]) {
  return roots.some((root) =>
    within(existsSync(root) ? realpathSync.native(root) : resolve(root), path),
  );
}
export function info(item: Recent): WorkspaceInfo {
  const home = homedir();
  return {
    workspace_id: item.workspace_id,
    last_opened_at: item.last_opened_at,
    name: basename(item.path) || item.path,
    display_path: within(home, item.path) ? join('~', relative(home, item.path)) : item.path,
  };
}
export class RecentWorkspaces {
  private items: Recent[] = [];
  private path: string;
  constructor(data: string) {
    this.path = join(data, 'recent-workspaces.json');
    if (existsSync(this.path)) {
      try {
        this.items = z
          .array(entry)
          .max(10)
          .parse(JSON.parse(readFileSync(this.path, 'utf8')))
          .sort((a, b) => Date.parse(b.last_opened_at) - Date.parse(a.last_opened_at));
      } catch {
        try {
          renameSync(this.path, this.path + '.bak');
        } catch {
          /* Still start with an empty list. */
        }
      }
    }
  }
  list() {
    return this.items.map(info);
  }
  find(id: string) {
    return this.items.find((item) => item.workspace_id === id);
  }
  remember(item: Recent) {
    this.save(
      [
        item,
        ...this.items.filter(
          (old) => old.workspace_id !== item.workspace_id && relative(old.path, item.path) !== '',
        ),
      ].slice(0, 10),
    );
  }
  forget(id: string) {
    this.save(this.items.filter((old) => old.workspace_id !== id));
  }
  private save(items: Recent[]) {
    writeJsonAtomically(this.path, items);
    this.items = items;
  }
}
