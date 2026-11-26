import type { Socket } from 'node:net';
import { z } from 'zod';
export const ipcVersion = 1;
export const frameLimit = 64 * 1024;
export const requestSchema = z.strictObject({
  version: z.literal(ipcVersion),
  token: z.string().min(1).max(128),
  tool: z.string().max(64),
  args: z.unknown(),
});
export const responseSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    version: z.literal(ipcVersion),
    ok: z.literal(true),
    result: z.record(z.string(), z.json()),
  }),
  z.strictObject({ version: z.literal(ipcVersion), ok: z.literal(false), error: z.string() }),
]);
export function encodeFrame(value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > frameLimit) throw new Error('IPC frame too large');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}
// One bounded frame per connection, including when a peer fragments the header.
export function receiveFrame(socket: Socket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const buffer = Buffer.alloc(frameLimit + 4);
    let size = 0;
    const fail = () => reject(new Error('Writer IPC connection closed or timed out'));
    socket.setTimeout(5000, () => socket.destroy(new Error('Writer IPC timeout')));
    socket.once('error', reject);
    socket.once('close', fail);
    socket.on('data', (chunk: Buffer) => {
      try {
        if (size + chunk.length > buffer.length) throw new Error('IPC frame too large');
        chunk.copy(buffer, size);
        size += chunk.length;
        if (size < 4) return;
        const length = buffer.readUInt32BE(0);
        if (length > frameLimit || size > 4 + length) throw new Error('Invalid IPC frame size');
        if (size === 4 + length)
          resolve(
            JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(4, size))),
          );
      } catch (error) {
        reject(error);
      }
    });
  });
}
