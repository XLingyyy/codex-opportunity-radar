import { createConnection } from 'node:net';
import { rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, it } from 'vitest';
import { encodeFrame, frameLimit, receiveFrame } from '@radar/contracts/ipc';
import { forwardTool } from '@radar/gateway';
import { binding, createWorkspace, proposal } from './support.js';

async function exchange(endpoint: string, frame: Buffer) {
  const socket = createConnection(endpoint);
  try {
    const reply = receiveFrame(socket);
    socket.once('connect', () => socket.write(frame));
    return await reply;
  } finally {
    socket.destroy();
  }
}
it('rejects invalid and expired tokens, unrecognized versions, binding overrides and oversized frames', async () => {
  const { dir, store, token } = createWorkspace();
  try {
    const endpoint = await store.listen();
    if (process.platform !== 'win32') expect(statSync(dirname(endpoint)).mode & 0o777).toBe(0o700);
    const request = { version: 1, token, tool: 'submit_evidence', args: proposal };
    for (const fields of [{ version: 2 }, { token: 'incorrect' }, { binding }]) {
      expect(await exchange(endpoint, encodeFrame({ ...request, ...fields }))).toMatchObject({
        ok: false,
      });
    }
    const header = Buffer.alloc(4);
    header.writeUInt32BE(frameLimit + 1);
    expect(await exchange(endpoint, header)).toMatchObject({ ok: false });
    expect(
      store.readFrom(1).filter((event) => event.event_type === 'EvidenceSubmitted'),
    ).toHaveLength(0);
    const current = store.grant({ ...binding, attempt_id: 'try-2', lease_generation: 2 });
    await expect(forwardTool(endpoint, token, 'submit_evidence', proposal)).rejects.toThrow(
      /token/,
    );
    await expect(
      forwardTool(endpoint, current, 'submit_evidence', proposal),
    ).resolves.toMatchObject({ submission_status: 'committed' });
    store.revoke('try-2');
    await expect(forwardTool(endpoint, current, 'submit_evidence', proposal)).rejects.toThrow(
      /token/,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
