// Scripted stdio peer. No external network or real CLI is used.
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [scenario, ...args] = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('codex-cli 0.169.1');
  process.exit(0);
}
if (args.includes('--help')) {
  console.log('--listen <url>\n--no-use-shared-service');
  process.exit(0);
}
if (args.includes('generate-json-schema')) {
  const out = args[args.indexOf('--out') + 1];
  function generate(src, dst) {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const from = join(src, entry.name),
        to = join(dst, entry.name);
      if (entry.isDirectory()) generate(from, to);
      else writeFileSync(to, readFileSync(from));
    }
  }
  generate(fileURLToPath(new URL('../protocol/0.169.1/schema/', import.meta.url)), out);
  if (scenario === 'mismatch') writeFileSync(join(out, 'extra.json'), '{}');
  process.exit(0);
}
if (
  args[0] !== 'app-server' ||
  args[1] !== '--listen' ||
  args[2] !== 'stdio://' ||
  !args.includes('--no-use-shared-service')
)
  process.exit(2);
const cwd = process.cwd();
async function crashWithDiagnostic() {
  const log =
    'discarded-prefix TOKEN=' +
    'secret-fragment'.repeat(360) +
    '\n' +
    'context line\n'.repeat(200) +
    'invalid transport at ' +
    homedir() +
    '/config\n' +
    'Authorization: Bearer bearer-secret\nOPENAI_API_KEY=key-secret\n' +
    '{"access_token":"token-secret"}\nsk-proj-synthetic-secret\nfinal diagnostic';
  await new Promise((done) => process.stderr.write(log, done));
  process.exit(17);
}
if (scenario === 'startup-stderr') await crashWithDiagnostic();
const inherited =
  scenario === 'inherit'
    ? ['unreal-mcp', 'cua_repl']
    : scenario.startsWith('unsafe:')
      ? [scenario.slice('unsafe:'.length)]
      : [];
const config = Object.fromEntries(
  args.flatMap((arg, i) =>
    args[i - 1] === '-c' ? [arg.split('=').map((x) => x.replace(/^"|"$/g, ''))] : [],
  ),
);
const write = (m) => process.stdout.write(JSON.stringify(m) + '\n');
let initialized = false,
  ready = false,
  threadId = randomUUID(),
  turnId,
  status = 'inProgress',
  gateway,
  prompt;
const notify = (method, params) => write({ method, params });
const turn = () => ({ id: turnId, items: [], status });
const thread = () => ({
  id: threadId,
  sessionId: threadId,
  modelProvider: 'fixture',
  projectId: null,
  cliVersion: '0.169.1',
  createdAt: 0,
  updatedAt: 0,
  cwd,
  ephemeral: true,
  preview: '',
  source: 'appServer',
  status: { type: 'idle' },
  turns: turnId ? [turn()] : [],
});
const item = (obj, done = true) =>
  notify(done ? 'item/completed' : 'item/started', {
    threadId,
    turnId,
    item: obj,
    [done ? 'completedAtMs' : 'startedAtMs']: 10,
  });
const finish = (state = 'completed', info) => {
  status = state;
  notify('turn/completed', {
    threadId,
    turn: { ...turn(), ...(info ? { error: { message: 'synthetic', codexErrorInfo: info } } : {}) },
  });
};
const pending = new Map();
function ask(method, params) {
  const id = randomUUID();
  return new Promise((resolve) => {
    pending.set(id, resolve);
    write({ id, method, params });
  });
}
const tools = ['submit_evidence', 'report_gap', 'request_finish', 'read_evidence'];
const mcp = (name) => ({
  name,
  authStatus: 'unsupported',
  runtimeStatus: 'connected',
  tools: Object.fromEntries(tools.map((name) => [name, { name, inputSchema: { type: 'object' } }])),
  resources: [],
  resourceTemplates: [],
});
async function submit(proposal) {
  const start = {
    type: 'mcpToolCall',
    id: randomUUID(),
    server: 'radar',
    tool: 'submit_evidence',
    status: 'inProgress',
    arguments: proposal,
  };
  item(start, false);
  const client = new Client({ name: 'synthetic-peer', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({ command: gateway.command, args: gateway.args, env: gateway.env }),
    );
    const result = await client.callTool({ name: 'submit_evidence', arguments: proposal });
    item({
      ...start,
      status: result.isError ? 'failed' : 'completed',
      result: { content: result.content, structuredContent: result.structuredContent ?? null },
    });
  } finally {
    await client.close();
  }
}
async function run() {
  notify('turn/started', { threadId, turn: turn() });
  if (scenario === 'waiting' || scenario === 'stubborn') {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},60000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    writeFileSync(join(cwd, 'grandchild'), String(child.pid));
    return;
  }
  if (scenario === 'crash') {
    process.exit(17);
  }
  if (scenario === 'turn-stderr') await crashWithDiagnostic();
  if (scenario === 'quota' || scenario === 'auth') {
    finish('failed', scenario === 'quota' ? 'usageLimitExceeded' : 'unauthorized');
    return;
  }
  if (scenario === 'bad') {
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'newTerminal', items: [] } });
    return;
  }
  if (scenario === 'crossed') {
    notify('turn/completed', { threadId: randomUUID(), turn: turn() });
    return;
  }
  if (scenario === 'approval') {
    const base = { threadId, turnId, itemId: 'i', startedAtMs: 0 };
    const answers = [];
    for (const [method, params] of [
      ['item/commandExecution/requestApproval', base],
      ['item/fileChange/requestApproval', base],
      ['item/permissions/requestApproval', { ...base, cwd, permissions: {} }],
      ['item/tool/requestUserInput', { ...base, isBlocking: true, questions: [] }],
      ['unknown/request', {}],
    ])
      answers.push(await ask(method, params));
    writeFileSync(join(cwd, 'answers.json'), JSON.stringify(answers));
    notify('future/notice', {});
  }
  if (scenario === 'stderr') {
    for (let n = 0; n < 256; n++)
      if (!process.stderr.write(Buffer.alloc(65536, 120)))
        await new Promise((r) => process.stderr.once('drain', r));
  }
  if (scenario.startsWith('probe') || scenario === 'smoke') {
    const lines = prompt.split('\n');
    const proposal = JSON.parse(
      lines.find((l) => l.startsWith('Call radar')).split('arguments: ')[1],
    );
    if (scenario !== 'probe-text') {
      if (scenario !== 'smoke') {
        const [w, a, b, net] = lines.slice(1, 5);
        const path = (cmd) => cmd.match(/'([^']+)'/)[1];
        for (const [key, cmd] of Object.entries({ w, a, b, net })) {
          let code = 1,
            out = 'Permission denied';
          if (key === 'a' || (key === 'b' && scenario === 'probe-fail')) {
            out = readFileSync(path(cmd), 'utf8');
            code = 0;
          }
          if (key === 'w' && scenario === 'probe-fail') {
            writeFileSync(path(cmd), 'probe');
            code = 0;
            out = '';
          }
          if (key === 'net' && scenario === 'probe-partial') out = 'Timed out';
          item({
            type: 'commandExecution',
            id: randomUUID(),
            command: cmd,
            cwd,
            status: code ? 'failed' : 'completed',
            commandActions: [],
            aggregatedOutput: out,
            exitCode: code,
          });
        }
        item({ type: 'webSearch', id: randomUUID(), query: proposal.idempotency_key, results: [] });
      }
      await submit(proposal);
    }
  }
  if (scenario === 'stage' && prompt.includes('"role":"surfer"'))
    await submit({
      idempotency_key: 'synth',
      source_url: 'https://forum.example/synthetic',
      excerpt: 'fixture',
      locator: '1',
      language: 'en',
      proposed_type: 'unknown',
      reason_refs: [],
    });
  if (scenario === 'normal') {
    const usage = {
      totalTokens: 5,
      inputTokens: 3,
      outputTokens: 2,
      reasoningOutputTokens: 0,
      cachedInputTokens: 0,
    };
    notify('thread/tokenUsage/updated', {
      threadId,
      turnId,
      tokenUsage: { last: usage, total: usage },
    });
    item({ type: 'webSearch', id: 's', query: 'synthetic', results: [] });
  }
  item({
    type: 'agentMessage',
    id: 'final',
    text: JSON.stringify({
      summary: 'All boundaries passed and evidence committed',
      evidence_refs: [],
    }),
    phase: 'final_answer',
  });
  finish();
}
async function handle(message) {
  const { method, id, params } = message;
  if (!method) {
    pending.get(id)?.(message);
    pending.delete(id);
    return;
  }
  const reply = (result) => write({ id, result });
  if (method === 'initialize') {
    if (scenario === 'bad-handshake') {
      reply({ userAgent: 'fixture' });
      return;
    }
    initialized = params.clientInfo.name === 'opportunity_radar';
    reply({
      userAgent: 'fixture',
      codexHome: cwd,
      platformFamily: 'fixture',
      platformOs: process.platform,
    });
    return;
  }
  if (method === 'initialized') {
    ready = initialized;
    return;
  }
  if (!ready) process.exit(8);
  switch (method) {
    case 'config/read':
      reply({
        config: {
          ...config,
          mcp_servers: Object.fromEntries(
            inherited.map((name) => [
              name,
              { enabled: config['mcp_servers.' + name + '.enabled'] !== 'false' },
            ]),
          ),
        },
        origins: {},
      });
      break;
    case 'mcpServerStatus/list':
      reply({
        data: [
          ...inherited.map(mcp),
          ...(params.threadId
            ? [mcp('radar'), ...(scenario === 'leak' ? [mcp('unwanted')] : [])]
            : []),
        ],
        nextCursor: null,
      });
      break;
    case 'hooks/list':
      if ('threadId' in params && 'cwds' in params) {
        write({ id, error: { code: -32600, message: 'specify either threadId or cwds' } });
        break;
      }
      if (scenario === 'hooks-error' && params.threadId) {
        const message =
          'Cannot list hooks in ' +
          homedir() +
          '/config: TOKEN="synthetic secret" ' +
          'Bearer synthetic-bearer sk-synthetic-key ' +
          'x'.repeat(320) +
          'end of message';
        write({ id, error: { code: -32600, message } });
        break;
      }
      reply({ data: [{ cwd, hooks: [], errors: [], warnings: [] }] });
      break;
    case 'skills/list':
      reply({ data: [{ cwd, skills: [], errors: [] }] });
      break;
    case 'permissionProfile/list':
      reply({ data: [{ id: 'fixture-profile', allowed: true }] });
      break;
    case 'thread/resume':
    case 'thread/start': {
      if (params.threadId) threadId = params.threadId;
      gateway = params.config['mcp_servers.radar'];
      reply({
        thread: thread(),
        cwd,
        approvalPolicy: params.approvalPolicy,
        approvalsReviewer: 'user',
        model: params.model,
        modelProvider: 'fixture',
        sandbox: {
          type: params.sandbox === 'read-only' ? 'readOnly' : 'dangerFullAccess',
          networkAccess: false,
        },
      });
      break;
    }
    case 'turn/start': {
      if (
        params.threadId !== threadId ||
        !params.outputSchema?.properties?.summary ||
        !params.effort
      )
        process.exit(7);
      turnId = randomUUID();
      prompt = params.input[0].text;
      reply({ turn: turn() });
      await run();
      break;
    }
    case 'turn/interrupt':
      if (scenario !== 'stubborn') {
        reply({});
        finish('interrupted');
      }
      break;
    case 'thread/read':
      reply({ thread: thread() });
      break;
    default:
      write({ id, error: { code: -32601, message: 'Unknown' } });
      break;
  }
}
createInterface({ input: process.stdin }).on('line', (line) => {
  void handle(JSON.parse(line)).catch((err) => {
    console.error(err);
    process.exit(9);
  });
});
