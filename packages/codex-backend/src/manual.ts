import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve, parse, join, dirname } from 'node:path';
import { runCapabilityProbe, runSmoke } from './backend.js';
const [mode, flag, directory, ...extra] = process.argv.slice(2);
if ((mode !== 'probe' && mode !== 'smoke') || flag !== '--workspace' || !directory || extra.length)
  throw new Error('Expected probe|smoke --workspace <empty temporary directory>');
const root = resolve(directory);
if (root === parse(root).root) throw new Error('Expected an empty temporary directory');
if (!existsSync(root)) {
  if (realpathSync.native(dirname(root)) !== dirname(root))
    throw new Error('Expected an unlinked parent directory');
  mkdirSync(root);
}
if (realpathSync.native(root) !== root || readdirSync(root).length)
  throw new Error('Expected an empty, unlinked temporary directory');
if (mode === 'probe') {
  const report = await runCapabilityProbe(root);
  writeFileSync(join(root, 'capability-report.json'), JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
  });
  console.table(report.checks);
  console.log(report.certification, report.enabled);
  if (!report.enabled?.research) process.exitCode = 1;
} else {
  const success = await runSmoke(root, (event) => console.log(JSON.stringify(event)));
  console.log(
    success
      ? 'One synthetic submission verified'
      : 'Synthetic submission or turn completion unverified',
  );
  if (!success) process.exitCode = 1;
}
