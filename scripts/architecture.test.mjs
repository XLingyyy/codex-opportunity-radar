import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('keeps Electron runtime entry points out of the renderer and permits type-only imports', () => {
  const parent = resolve('workspace/tests');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'architecture-'));
  try {
    const desktop = join(root, 'apps/desktop');
    const renderer = join(desktop, 'src/renderer');
    const main = join(desktop, 'src/main');
    mkdirSync(join(root, 'scripts'));
    mkdirSync(renderer, { recursive: true });
    mkdirSync(main);
    copyFileSync('scripts/architecture.mjs', join(root, 'scripts/architecture.mjs'));
    writeFileSync(
      join(desktop, 'package.json'),
      JSON.stringify({ name: '@radar/desktop', devDependencies: { electron: '*' } }),
    );
    writeFileSync(join(main, 'index.ts'), "import 'electron/main';");
    const entry = join(renderer, 'index.ts');
    const check = () =>
      spawnSync(process.execPath, ['scripts/architecture.mjs'], { cwd: root, encoding: 'utf8' });

    writeFileSync(entry, "import type { IpcRenderer } from 'electron/renderer';");
    const portable = check();
    expect(portable.status, portable.stderr).toBe(0);

    writeFileSync(entry, "import 'electron/renderer';\nimport 'electron/common';");
    const runtime = check();
    expect(runtime.stderr).toContain(
      'Browser dependency: apps/desktop/src/renderer/index.ts -> electron/renderer',
    );
    expect(runtime.stderr).toContain(
      'Browser dependency: apps/desktop/src/renderer/index.ts -> electron/common',
    );
    expect(runtime.status).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
