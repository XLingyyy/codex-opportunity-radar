import { launchDesktop } from './electron.mjs';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const server = await createServer({
  mode: 'desktop',
  configFile: fileURLToPath(new URL('../vite.renderer.config.ts', import.meta.url)),
});
await server.listen();
const child = launchDesktop(['--radar-dev', ...process.argv.slice(2)]);
const closed = new Promise((resolve) => child.once('close', resolve));
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  if (child.connected && child.exitCode === null) child.send('quit', () => {});
  const force = setTimeout(() => child.kill(), 12000);
  try {
    // A dependency crawl can still be outstanding when the last window closes.
    await Promise.all([closed, Promise.race([server.close(), delay(2000)])]);
  } finally {
    clearTimeout(force);
    process.exit(code);
  }
}
child.on('error', () => void stop(1));
child.on('exit', (code) => void stop(code ?? 1));
server.httpServer.once('close', () => void stop(0));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void stop(0));
