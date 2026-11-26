import { createConnection } from 'node:net';
import { isAbsolute } from 'node:path';
import type { Tool } from '@radar/contracts';
import { encodeFrame, receiveFrame, responseSchema, ipcVersion } from '@radar/contracts/ipc';

export async function forwardTool(endpoint: string, token: string, tool: Tool, args: unknown) {
  const local =
    process.platform === 'win32'
      ? /^\\\\\.\\pipe\\radar-[a-f0-9-]+$/i.test(endpoint)
      : isAbsolute(endpoint);
  if (!local) throw new Error('Invalid local writer endpoint');
  const frame = encodeFrame({ version: ipcVersion, token, tool, args });
  const socket = createConnection(endpoint);
  try {
    const response = receiveFrame(socket);
    socket.once('connect', () => socket.write(frame));
    const reply = responseSchema.parse(
      await response.catch(() => {
        throw new Error('Workspace writer unreachable or disconnected');
      }),
    );
    if (!reply.ok) throw new Error(reply.error);
    return reply.result;
  } finally {
    socket.destroy();
  }
}
