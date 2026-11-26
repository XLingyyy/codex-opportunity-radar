import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';
import { evidenceAckSchema } from '@radar/contracts';
import { JsonlEventStore } from '@radar/core';
import { binding, createWorkspace, proposal } from './support.js';

it('serves only the four tools over real stdio and rechecks durable worker identity on every call',async () => {
  const {dir,store} = createWorkspace();
  store.close();
  const client = new Client({name:'synthetic-test',version:'1'});
  const transport = new StdioClientTransport({command:process.execPath,args:[resolve('packages/gateway/dist/stdio.js')],
    env:{RADAR_WORKSPACE_DIR:dir,RADAR_BINDING:JSON.stringify(binding)}});
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools;
    expect(Object.fromEntries(tools.map(t => [t.name,t.annotations?.readOnlyHint]))).toEqual({
      submit_evidence:false, report_gap:false, request_finish:false, read_evidence:true,
    });
    const first = await client.callTool({name:'submit_evidence',arguments:proposal});
    expect(first.isError).toBeFalsy();
    const ack = evidenceAckSchema.parse(first.structuredContent);
    const read = await client.callTool({name:'read_evidence',arguments:{id:ack.evidence_id}});
    expect(read.structuredContent).toHaveProperty('model_proposal.excerpt',proposal.excerpt);
    expect((await client.callTool({name:'submit_evidence',arguments:{...proposal,run:'fake'}})).isError).toBe(true);
    const writer = JsonlEventStore.open(dir);
    try { writer.append({stream_id:binding.run_id,event_type:'LeaseGranted',idempotency_key:'renew',
      payload:{...binding,attempt_id:'next',lease_generation:2}}); } finally { writer.close(); }
    expect((await client.callTool({name:'submit_evidence',arguments:proposal})).isError).toBe(true);
  } finally { await client.close(); rmSync(dir,{recursive:true,force:true}); }
});
it('recovers after forcibly stopping the writer between durable submission and client delivery',async () => {
  const {dir,store} = createWorkspace();
  store.close();
  const child = spawn(process.execPath,['--input-type=module','-e',`
    import {JsonlEventStore} from '@radar/core';
    import {callTool} from '@radar/gateway';
    const store = JsonlEventStore.open(process.env.TEST_DIR);
    callTool(store,JSON.parse(process.env.TEST_BINDING),'submit_evidence',JSON.parse(process.env.TEST_INPUT));
    process.send('durable'); // Independent test barrier; the business receipt never reaches the client.
    setInterval(() => {}, 1000);
  `],{env:{...process.env,TEST_DIR:dir,TEST_BINDING:JSON.stringify(binding),TEST_INPUT:JSON.stringify(proposal)},stdio:['ignore','ignore','inherit','ipc']});
  const exited = once(child,'exit');
  try {
    expect((await Promise.race([once(child,'message'),exited]))[0]).toBe('durable');
    child.kill('SIGKILL');
    await exited;
    expect(() => JsonlEventStore.open(dir)).toThrow(/stale/i);
    renameSync(join(dir,'writer.lock'),join(dir,'writer.lock.stale'));
    const reopened = JsonlEventStore.open(dir);
    try {
      const {callTool} = await import('@radar/gateway');
      const retry = callTool(reopened,binding,'submit_evidence',proposal);
      const evidence = reopened.readFrom(1).filter(e => e.event_type === 'EvidenceSubmitted');
      expect(evidence).toHaveLength(1);
      expect(retry).toEqual({submission_status:'committed',verification_status:'pending',commit_seq:evidence[0]!.seq,evidence_id:evidence[0]!.event_id});
    } finally { reopened.close(); }
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
    rmSync(dir,{recursive:true,force:true});
  }
});
