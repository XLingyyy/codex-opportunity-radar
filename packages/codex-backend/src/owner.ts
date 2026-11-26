// A Windows job contains this owner before the controller sends the launch message.
import { codexEnv } from './process.js';
import { spawn } from 'node:child_process';
process.once('disconnect', () => {
  if (process.platform !== 'win32') process.kill(-process.pid, 'SIGKILL');
});
process.once('message', (message: { file: string; args: string[] }) => {
  const child = spawn(message.file, message.args, {
    env: codexEnv(),
    shell: false,
    windowsHide: true,
    stdio: 'inherit',
  });
  child.on('error', () => {});
  child.once('close', () => {
    if (process.connected) process.send?.('exit', () => {});
  });
  // Keep a stable tree root after an unexpected CLI exit until the job is reaped.
  setInterval(() => {}, 60000);
});
