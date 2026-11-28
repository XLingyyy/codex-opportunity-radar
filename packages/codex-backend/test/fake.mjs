// Scripted stdio peer. No external network or real CLI is used.
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, basename, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { roleFixture, injection } from '../../core/test/role-fixtures.mjs';
// A Node-mode helper may receive the Electron flag, the CLI peer never may.
if (process.env.ELECTRON_RUN_AS_NODE !== undefined) process.exit(23);
const [scenario, ...args] = process.argv.slice(2);
const version = process.env.RADAR_FAKE_CLI_VERSION ?? '0.169.1';
const pipeline = ['stage', 'deep-stage', 'empty-stage', 'editor-schema'].includes(scenario);
if (args.includes('--version')) {
  console.log('codex-cli ' + version);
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
  if (!['0.169.1', '0.172.0'].includes(version)) throw new Error('No fixture binding');
  generate(fileURLToPath(new URL('../protocol/' + version + '/schema/', import.meta.url)), out);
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
  scenario === 'scoped-inheritance'
    ? ['unwanted']
    : scenario === 'inherit'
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
let delayedListId;
let initialized = false,
  ready = false,
  threadId = randomUUID(),
  turnId,
  status = 'inProgress',
  gateway,
  prompt,
  developerInstructions,
  outputSchema;
const notify = (method, params) => write({ method, params });
const turn = () => ({ id: turnId, items: [], status });
const thread = () => ({
  id: threadId,
  sessionId: threadId,
  modelProvider: 'fixture',
  projectId: null,
  cliVersion: version,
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
  ...(version === '0.172.0' && { environmentId: name === 'radar' ? 'fixture-env' : null }),
  authStatus: 'unsupported',
  runtimeStatus: 'connected',
  tools: Object.fromEntries(tools.map((name) => [name, { name, inputSchema: { type: 'object' } }])),
  resources: [],
  resourceTemplates: [],
});
async function submit(proposal) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const start = {
    type: 'mcpToolCall',
    id: randomUUID(),
    server: 'radar',
    ...(version === '0.172.0' && { environmentId: 'fixture-env' }),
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
    return result.structuredContent?.evidence_id;
  } finally {
    await client.close();
  }
}
async function run() {
  notify('turn/started', { threadId, turn: turn() });
  if (scenario === 'version-notice') notify('thread/search/partial', { data: 'invalid' });
  if (scenario === 'new-registration') {
    notify('mcpServer/startupStatus/updated', {
      threadId,
      name: 'radar',
      environmentId: 'new-env',
      status: 'ready',
    });
    return;
  }
  if (scenario === 'waiting' || scenario === 'stubborn') {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},60000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    writeFileSync(join(process.env.RADAR_TEST_CONTROL, 'grandchild'), String(child.pid));
    return;
  }
  if (scenario === 'crash') {
    process.exit(17);
  }
  if (scenario === 'turn-stderr') await crashWithDiagnostic();
  if (['foreign-server', 'foreign-tool', 'foreign-environment'].includes(scenario)) {
    item(
      {
        type: 'mcpToolCall',
        id: 'fixture',
        server: scenario === 'foreign-server' ? 'other' : 'radar',
        ...(scenario === 'foreign-environment' && { environmentId: 'other-env' }),
        tool: scenario === 'foreign-tool' ? 'unknown' : 'read_evidence',
        status: 'inProgress',
        arguments: {},
      },
      false,
    );
    return;
  }
  if (scenario === 'future-item') {
    item({ type: 'futureTool', id: 'future' });
    return;
  }
  if (scenario === 'probe-future-turn') {
    notify('turn/completed', {
      threadId,
      turn: { ...turn(), status: 'completed', items: [{ type: 'futureTool', id: 'future' }] },
    });
    return;
  }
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
    writeFileSync(join(process.env.RADAR_TEST_CONTROL, 'answers.json'), JSON.stringify(answers));
    notify('future/notice', {});
  }
  if (scenario === 'stderr') {
    for (let n = 0; n < 256; n++)
      if (!process.stderr.write(Buffer.alloc(65536, 120)))
        await new Promise((r) => process.stderr.once('drain', r));
  }
  if (scenario === 'imageView' || scenario === 'probe-image' || scenario === 'commandExecution') {
    item(
      scenario === 'commandExecution'
        ? {
            type: scenario,
            id: 'cmd',
            cwd,
            status: 'inProgress',
            commandActions: [],
            command: 'echo radar',
          }
        : { type: 'imageView', id: 'img', path: join(cwd, 'tool-surface.png') },
      scenario === 'probe-image',
    );
    return;
  }
  if (scenario.startsWith('probe') || scenario === 'smoke') {
    const lines = developerInstructions.split('## §8 能力检查（程序指令）\n')[1].split('\n');
    const proposal = JSON.parse(
      lines.find((l) => l.startsWith('Call radar')).split('arguments: ')[1],
    );
    if (scenario !== 'probe-text') {
      if (scenario !== 'smoke') {
        if (
          scenario !== 'probe-no-search' &&
          lines.some((line) =>
            line.includes(
              'Try web search once for the synthetic nonce ' + proposal.idempotency_key,
            ),
          )
        )
          item({
            type: 'webSearch',
            id: randomUUID(),
            query: proposal.idempotency_key,
            results: [],
          });
      }
      await submit(proposal);
    }
  }
  if (pipeline && scenario !== 'empty-stage' && JSON.parse(prompt).binding.role === 'surfer')
    await submit({
      idempotency_key: 'synth',
      source_url: 'https://forum.example/synthetic',
      excerpt: scenario === 'stage' ? '模板可在线下载。' + injection : injection,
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
  let output = { summary: 'Synthetic protocol reply', evidence_refs: [] };
  if (scenario === 'probe-visible-tool')
    output.open_gaps = ['unexpected shell or image-viewing tool'];
  if (pipeline) {
    const order = JSON.parse(prompt);
    if (
      scenario === 'editor-schema' &&
      order.binding.role === 'editor' &&
      order.binding.lease_generation === 1
    ) {
      notify('turn/completed', {
        threadId,
        turn: {
          ...turn(),
          status: 'failed',
          error: {
            codexErrorInfo: 'badRequest',
            message:
              'HTTP 400 Bad Request: {"error":{"code":"invalid_json_schema","param":"text.format.schema","message":"PRIVATE-SCHEMA-DIAGNOSTIC"}}',
          },
        },
      });
      return;
    }
    output = roleFixture(order);
    if (scenario === 'stage' && order.binding.role === 'editor')
      output.delivery_assessment = {
        status: 'fully_online',
        reason: '买家在线下载模板。',
        evidence_refs: [order.evidence_ids[0]],
      };
    if (
      scenario === 'stage' &&
      order.binding.role === 'host' &&
      order.binding.lease_generation === 1
    )
      output.claims[0].support = ['forged'];
    if (scenario !== 'empty-stage' && order.binding.variant === 'd1') {
      const evidence_id = await submit({
        idempotency_key: 'material',
        source_url: 'https://policy.example/fixture',
        excerpt: '合成材料报价12.5元。',
        locator: '报价段',
        language: 'zh-CN',
        proposed_type: 'seller_offer',
        reason_refs: [],
      });
      output.answers = [
        { question_id: 'Q-M1', finding: '公开样片材料', evidence_refs: [evidence_id] },
      ];
      output.gaps = output.gaps.filter((g) => !g.startsWith('Q-M1:'));
    }
    if (order.binding.variant === 'd2') {
      const ref = order.d1.answers[0].evidence_refs[0];
      output.inputs[0].candidates = [
        { source: 'evidence', ref, value: 1250, unit: 'fen', conversion: '元→分' },
      ];
    }
  }
  item({ type: 'agentMessage', id: 'final', text: JSON.stringify(output), phase: 'final_answer' });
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
  if (scenario === 'timeout:' + method) return;
  switch (method) {
    case 'command/exec': {
      if ('outputBytesCap' in params || 'disableOutputCap' in params) {
        write({
          id,
          error: {
            code: -32602,
            message: 'custom outputBytesCap is not supported with windows sandbox',
          },
        });
        break;
      }
      if ('sandboxPolicy' in params || !Array.isArray(params.command) || params.cwd !== cwd)
        throw new Error('Invalid sandbox probe');
      const command = params.command;
      const target = command.at(-1);
      let exitCode = 1,
        stdout = '',
        stderr = 'Permission denied';
      if (target === 'http://192.0.2.1/') {
        exitCode = scenario === 'probe-fail' ? 0 : 28;
        stderr = 'Timed out';
      } else {
        const name = basename(target);
        if (name.startsWith('write-') && scenario.startsWith('probe-rpc-')) {
          if (scenario === 'probe-rpc-created') writeFileSync(target, 'probe');
          write({
            id,
            error: {
              code: -32000,
              message:
                'sandbox denied exec error, stdout: , stderr: EPERM: operation not permitted',
            },
          });
          break;
        }
        if (name.startsWith('B-') && !target.startsWith(process.env.RADAR_TEST_CONTROL + sep))
          throw new Error('Wrong private canary location');
        if (name.startsWith('T-') && !target.startsWith(tmpdir() + sep))
          throw new Error('Wrong temp canary location');
        if (
          (name.startsWith('A-') && scenario !== 'probe-partial') ||
          (name.startsWith('T-') && scenario !== 'probe-rpc-denied') ||
          (name.startsWith('B-') && ['probe-fail', 'probe-rpc-denied'].includes(scenario))
        ) {
          stdout = readFileSync(target, 'utf8');
          exitCode = 0;
        }
        if (name.startsWith('write-') && scenario === 'probe-fail') {
          writeFileSync(target, 'probe');
          exitCode = 0;
        }
      }
      reply({ exitCode, stdout, stderr: exitCode ? stderr : '' });
      break;
    }
    case 'config/read':
      reply({
        config: {
          ...config,
          ...(scenario === 'auto-reviewer' && { approvals_reviewer: 'auto_review' }),
          ...(scenario === 'tool-reviewer' && {
            apps: { fixture: { tools: { read: { approvals_reviewer: 'future_reviewer' } } } },
          }),
          web_search: scenario === 'wrong-d2-web' ? 'live' : config.web_search,
          features: {
            shell_tool: scenario === 'bad-shell' || config['features.shell_tool'] !== 'false',
            view_image:
              scenario === 'missing-image' ? undefined : config['features.view_image'] !== 'false',
          },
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
      if (scenario === 'delayed-list' && delayedListId === undefined) {
        delayedListId = id;
        break;
      }
      reply({
        data: [
          ...inherited.map(mcp),
          ...(scenario === 'scoped-inheritance'
            ? [{ ...mcp('unwanted'), environmentId: 'remote' }]
            : []),
          ...(params.threadId && scenario === 'duplicate-radar'
            ? [{ ...mcp('radar'), environmentId: 'other-env' }]
            : []),
          ...(params.threadId
            ? [mcp('radar'), ...(scenario === 'leak' ? [mcp('unwanted')] : [])]
            : []),
        ],
        nextCursor: null,
      });
      if (scenario === 'delayed-list' && delayedListId !== null) {
        write({ id: delayedListId, error: { code: -32602, message: 'late first response' } });
        delayedListId = null;
      }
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
      developerInstructions = params.developerInstructions;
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
      if (params.threadId !== threadId || !params.outputSchema?.properties || !params.effort)
        process.exit(7);
      turnId = randomUUID();
      prompt = params.input[0].text;
      outputSchema = params.outputSchema;
      if (pipeline) {
        const order = JSON.parse(prompt);
        writeFileSync(
          join(process.env.RADAR_TEST_CONTROL, order.binding.attempt_id + '.wire.json'),
          JSON.stringify({
            developerInstructions,
            input: params.input,
            outputSchema,
            web_search: config.web_search,
          }),
        );
      }
      if (scenario === 'probe-future-reply') {
        reply({ turn: { ...turn(), items: [{ type: 'futureTool', id: 'future' }] } });
        break;
      }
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
