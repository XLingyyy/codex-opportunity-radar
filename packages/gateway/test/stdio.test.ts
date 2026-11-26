import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it, vi } from 'vitest';
import { evidenceAckSchema } from '@radar/contracts';
import { WorkspaceWriter } from '@radar/core';
import { binding, createWorkspace, proposal } from './support.js';

function connect(endpoint: string, token: string) {
  const client = new Client({ name: 'synthetic-test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('packages/gateway/dist/stdio.js')],
    env: {
      RADAR_WRITER_ENDPOINT: endpoint,
      RADAR_ATTEMPT_TOKEN: token,
      RADAR_BINDING: '{"run_id":"forged"}',
    },
  });
  return { client, transport, ready: client.connect(transport) };
}
it('serves only the four tools and binds the forged gateway environment to the server-side lease', async () => {
  const { dir, store, token } = createWorkspace();
  const endpoint = await store.listen();
  const { client, ready } = connect(endpoint, token);
  try {
    await ready;
    const tools = (await client.listTools()).tools;
    expect(Object.fromEntries(tools.map((t) => [t.name, t.annotations?.readOnlyHint]))).toEqual({
      submit_evidence: false,
      report_gap: false,
      request_finish: false,
      read_evidence: true,
    });
    const first = await client.callTool({ name: 'submit_evidence', arguments: proposal });
    expect(first.isError).toBeFalsy();
    const ack = evidenceAckSchema.parse(first.structuredContent);
    const read = await client.callTool({
      name: 'read_evidence',
      arguments: { id: ack.evidence_id },
    });
    expect(read.isError).toBeFalsy();
    expect(read.structuredContent).toMatchObject({ evidence_id: ack.evidence_id });
    expect(
      (await client.callTool({ name: 'submit_evidence', arguments: { ...proposal, run: 'fake' } }))
        .isError,
    ).toBe(true);
    store.grant({ ...binding, attempt_id: 'next', lease_generation: 2 });
    expect((await client.callTool({ name: 'submit_evidence', arguments: proposal })).isError).toBe(
      true,
    );
  } finally {
    await client.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('serializes three independent gateway processes with consecutive ACKs', async () => {
  const { dir, store, token } = createWorkspace();
  const endpoint = await store.listen();
  const tokens = [
    token,
    ...['B', 'C'].map((worker_id) =>
      store.grant({ ...binding, worker_id, attempt_id: 'try-' + worker_id }),
    ),
  ];
  const gateways = tokens.map((token) => connect(endpoint, token));
  try {
    await Promise.all(gateways.map((g) => g.ready));
    const replies = await Promise.all(
      gateways.map((g) => g.client.callTool({ name: 'submit_evidence', arguments: proposal })),
    );
    const seqs = replies
      .map((reply) => evidenceAckSchema.parse(reply.structuredContent).commit_seq)
      .sort((a, b) => a - b);
    expect(seqs).toEqual([seqs[0], seqs[0]! + 1, seqs[0]! + 2]);
    expect(
      store
        .readFrom(seqs[0]!)
        .map((e) => (e.payload as { binding: typeof binding }).binding.worker_id)
        .sort(),
    ).toEqual(['A', 'B', 'C']);
  } finally {
    await Promise.all(gateways.map((g) => g.client.close()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('kills a real gateway between durable append and delivery, then retries the original key', async () => {
  const { dir, store, token } = createWorkspace();
  const endpoint = await store.listen();
  const gateway = connect(endpoint, token);
  try {
    await gateway.ready;
    const append = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementationOnce((input) => {
      const durable = append(input);
      process.kill(gateway.transport.pid!, 'SIGKILL');
      return durable;
    });
    await expect(
      gateway.client.callTool({ name: 'submit_evidence', arguments: proposal }),
    ).rejects.toThrow();
    const retry = connect(endpoint, token);
    try {
      await retry.ready;
      const reply = await retry.client.callTool({ name: 'submit_evidence', arguments: proposal });
      const evidence = store
        .readFrom(1)
        .filter((event) => event.event_type === 'EvidenceSubmitted');
      expect(evidence).toHaveLength(1);
      expect(reply.structuredContent).toMatchObject({
        commit_seq: evidence[0]!.seq,
        evidence_id: evidence[0]!.event_id,
      });
      expect(
        (
          await retry.client.callTool({
            name: 'submit_evidence',
            arguments: { ...proposal, idempotency_key: 'another' },
          })
        ).isError,
      ).toBeFalsy();
      store.close();
      expect(
        (await retry.client.callTool({ name: 'submit_evidence', arguments: proposal })).content,
      ).toEqual([{ type: 'text', text: expect.stringMatching(/unreachable/i) }]);
    } finally {
      await retry.client.close();
    }
  } finally {
    await gateway.client.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('elects one of two process contenders after killing the orchestrator with committed evidence', async () => {
  const { dir, store } = createWorkspace();
  store.close();
  function child(source: string) {
    return spawn(process.execPath, ['--input-type=module', '-e', source], {
      env: { ...process.env, TEST_DIR: dir },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
  }
  const owner =
    child(`import {WorkspaceWriter} from '@radar/core';const writer=WorkspaceWriter.open(process.env.TEST_DIR);
    const token=writer.grant(${JSON.stringify({ ...binding, lease_generation: 2, attempt_id: 'owned' })});
    process.send(writer.submit(token,'submit_evidence',${JSON.stringify(proposal)}));setInterval(()=>{},1000)`);
  const exit = once(owner, 'exit');
  const peers: ReturnType<typeof child>[] = [];
  try {
    const [ack] = await Promise.race([once(owner, 'message'), exit]);
    const receipt = evidenceAckSchema.parse(ack);
    owner.kill('SIGKILL');
    await exit;
    for (let index = 0; index < 2; index++)
      peers.push(
        child(`import {WorkspaceWriter} from '@radar/core';
      process.on('message',()=>{try{globalThis.writer=WorkspaceWriter.open(process.env.TEST_DIR);process.send('won')}catch(e){process.send('lost')}});process.send('ready')`),
      );
    await Promise.all(peers.map((peer) => once(peer, 'message')));
    const decisions = peers.map((peer) => once(peer, 'message'));
    for (const peer of peers) peer.send('go');
    expect((await Promise.all(decisions)).map(([decision]) => decision).sort()).toEqual([
      'lost',
      'won',
    ]);
    const stops = peers.map((peer) => once(peer, 'exit'));
    for (const peer of peers) peer.kill('SIGKILL');
    await Promise.all(stops);
    const writer = WorkspaceWriter.open(dir);
    try {
      const records = writer.readFrom(1);
      expect(records.filter((e) => e.event_type === 'WriterLockRecovered')).toHaveLength(2);
      expect(records).toContainEqual(
        expect.objectContaining({
          event_type: 'WriterLockRecovered',
          payload: expect.objectContaining({ pid: owner.pid }),
        }),
      );
      expect(writer.readFrom(receipt.commit_seq)[0]?.event_id).toBe(receipt.evidence_id);
    } finally {
      writer.close();
    }
  } finally {
    for (const process of [owner, ...peers])
      if (process.exitCode === null && process.signalCode === null) {
        const done = once(process, 'exit');
        process.kill('SIGKILL');
        await done;
      }
    rmSync(dir, { recursive: true, force: true });
  }
});
