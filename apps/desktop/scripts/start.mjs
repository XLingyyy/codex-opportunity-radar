import { launchDesktop } from './electron.mjs';
const child = launchDesktop(process.argv.slice(2));
child.on('error', () => {
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
