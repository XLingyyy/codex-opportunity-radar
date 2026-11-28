import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = (path) => relative(root, path).split(sep).join('/');
const json = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const layers = {
  contracts: [],
  core: ['contracts'],
  gateway: ['contracts'],
  'codex-backend': ['contracts', 'core', 'gateway'],
  'mock-api': ['contracts', 'core'],
  'desktop/main': ['contracts', 'core', 'codex-backend'],
  'desktop/preload': ['contracts'],
  'desktop/renderer': ['contracts', 'mock-api'],
};
const errors = new Set();
const graph = new Map();
const packages = new Map();
const owners = new Map();
for (const manifest of ts.sys.readDirectory(
  root,
  ['.json'],
  [],
  ['packages/*/package.json', 'apps/*/package.json'],
)) {
  const dir = dirname(manifest);
  const data = json(local(manifest));
  const name = data.name.replace('@radar/', '');
  packages.set(name, { dir, data });
  for (const file of ts.sys.readDirectory(join(dir, 'src'), [
    '.ts',
    '.tsx',
    '.cts',
    '.mts',
    '.js',
    '.mjs',
    '.cjs',
  ])) {
    if (/\.(test|spec)\.[^.]+$/.test(file) || /\.d\.[cm]?ts$/.test(file)) continue;
    const id = local(file);
    const layer =
      name === 'desktop' ? 'desktop/' + relative(join(dir, 'src'), file).split(sep)[0] : name;
    owners.set(id, { name, layer, data });
    graph.set(id, []);
    if (!Object.hasOwn(layers, layer)) errors.add('Declare the architectural layer for ' + id);
  }
}

function resolveSource(specifier, importer) {
  return ts.resolveModuleName(
    specifier,
    importer,
    { moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true, allowJs: true },
    ts.sys,
  ).resolvedModule?.resolvedFileName;
}

// On a clean checkout, Node resolves unpublished build outputs through the workspace symlink.
function workspacePath(path) {
  return existsSync(path) ? realpathSync(path) : join(workspacePath(dirname(path)), basename(path));
}

function publicTarget(specifier, name) {
  // Node validates package exports. Map the published JS back through the package's tsc layout.
  const path = workspacePath(fileURLToPath(import.meta.resolve(specifier)));
  if (path.endsWith('.json')) {
    if (!existsSync(path)) throw new Error('Missing exported asset ' + specifier);
    return local(path);
  }
  const { dir } = packages.get(name);
  const config = json(local(join(dir, 'tsconfig.json'))).compilerOptions;
  const entry = resolve(dir, config.rootDir ?? 'src', relative(resolve(dir, config.outDir), path));
  const source = resolveSource('./' + basename(entry), entry);
  if (!source || !owners.has(local(source)))
    throw new Error('No source for exported entry ' + specifier);
  return local(source);
}

function record(file, specifier, typeOnly) {
  const { name, layer, data } = owners.get(file);
  const fail = (message) => errors.add(file + ' -> ' + specifier + ' (' + message + ')');
  let target = specifier;
  if (specifier.startsWith('.')) {
    const asset = resolve(root, dirname(file), specifier);
    if (
      asset.endsWith('.css') &&
      existsSync(asset) &&
      owners.get(file).layer === 'desktop/renderer' &&
      local(asset).startsWith('apps/desktop/src/renderer/')
    ) {
      graph.get(file).push({ target: local(asset), typeOnly });
      return;
    }
    const found = resolveSource(specifier, join(root, file));
    if (!found) {
      fail('unresolved local module');
      return;
    }
    target = local(found);
    const other = owners.get(target);
    const sharedFixture =
      name === 'mock-api' && target.startsWith('fixtures/') && target.endsWith('.json');
    const ownAsset =
      target.startsWith(local(packages.get(name).dir) + '/') && target.endsWith('.json');
    if (other ? other.layer !== layer : !sharedFixture && !ownAsset)
      fail('use a public package entry');
  } else if (!isBuiltin(specifier)) {
    const dependency = specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : specifier.split('/')[0];
    const development =
      dependency === 'electron' ||
      (layer === 'desktop/renderer' && dependency === '@radar/mock-api');
    if (
      !(dependency in (data.dependencies ?? {})) &&
      !((typeOnly || development) && dependency in (data.devDependencies ?? {}))
    )
      fail('undeclared package dependency');
    if (dependency.startsWith('@radar/')) {
      const other = dependency.slice('@radar/'.length);
      if (!layers[layer]?.includes(other)) fail('forbidden layer dependency');
      try {
        target = publicTarget(specifier, other);
      } catch {
        fail('missing public package entry');
      }
    }
  }
  graph.get(file).push({ target, typeOnly });
}

for (const file of graph.keys()) {
  const ast = ts.createSourceFile(
    file,
    readFileSync(join(root, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
        record(
          file,
          node.moduleSpecifier.text,
          !!(node.importClause?.isTypeOnly || node.isTypeOnly),
        );
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      record(file, node.argument.literal.text, true);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(file, node.moduleReference.expression.text, node.isTypeOnly);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(ast);
      if (
        callee === 'import' ||
        callee === 'require' ||
        callee === 'require.resolve' ||
        callee === 'import.meta.resolve' ||
        callee === 'createRequire(import.meta.url).resolve'
      ) {
        const specifier = node.arguments[0];
        if (specifier && ts.isStringLiteralLike(specifier)) record(file, specifier.text, false);
        else errors.add(file + ' uses a computed module dependency');
      }
    } else if (ts.isNewExpression(node) && node.expression.getText(ast) === 'URL') {
      const arg = node.arguments?.[0];
      if (
        arg &&
        ts.isStringLiteralLike(arg) &&
        arg.text.startsWith('.') &&
        node.arguments[1]?.getText(ast) === 'import.meta.url'
      ) {
        const path = resolve(root, dirname(file), arg.text);
        const dir = packages.get(owners.get(file).name).dir;
        if (relative(dir, path).split(sep)[0] === '..')
          errors.add(file + ' locates another package by filesystem layout: ' + arg.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}

const complete = new Set();
function visitRuntime(file, path) {
  if (path.includes(file)) {
    errors.add('Runtime cycle: ' + [...path.slice(path.indexOf(file)), file].join(' -> '));
    return;
  }
  if (complete.has(file) || !graph.has(file)) return;
  for (const edge of graph.get(file))
    if (!edge.typeOnly) visitRuntime(edge.target, [...path, file]);
  complete.add(file);
}
for (const file of graph.keys()) visitRuntime(file, []);

const portable = new Set();
function checkBrowser(file, path) {
  if (
    isBuiltin(file) ||
    file === 'electron' ||
    file.startsWith('electron/') ||
    file === 'packages/contracts/src/ipc.ts'
  )
    errors.add('Browser dependency: ' + [...path, file].join(' -> '));
  if (portable.has(file) || !graph.has(file)) return;
  portable.add(file);
  for (const edge of graph.get(file))
    if (!edge.typeOnly) checkBrowser(edge.target, [...path, file]);
}
for (const [file, { layer }] of owners)
  if (
    layer === 'desktop/renderer' ||
    layer === 'mock-api' ||
    file === 'packages/core/src/projection.ts' ||
    file === 'packages/contracts/src/index.ts'
  )
    checkBrowser(file, []);

if (process.argv.includes('--dot')) {
  console.log('digraph dependencies {');
  for (const [file, edges] of graph) {
    console.log('  ' + JSON.stringify(file) + ';');
    for (const { target, typeOnly } of edges)
      console.log(
        '  ' +
          JSON.stringify(file) +
          ' -> ' +
          JSON.stringify(target) +
          (typeOnly ? ' [style=dashed]' : '') +
          ';',
      );
  }
  console.log('}');
}
if (errors.size) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else if (!process.argv.includes('--dot')) {
  console.log(graph.size + ' production modules checked across ' + packages.size + ' workspaces.');
}
