import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Scheduler,
  WorkspaceWriter,
  loadRules,
  rolePrompt,
  workOrderUntrustedFields,
} from '@radar/core';
import { defaultConfig } from '@radar/mock-api';
import type { CapabilityReport, Envelope, BackendAttempt } from '@radar/contracts';
import {
  AppServerBackend,
  AppServerClient,
  CodexWorkerLauncher,
  command,
  alive,
  runCapabilityProbe,
  runSmoke,
  protocolFor,
  type Audit,
  type Command,
} from '@radar/codex-backend';
import { binding } from '../../gateway/test/support.js';
import {
  enforce,
  guardThreadItems,
  inheritedOverrides,
  inventory,
  restrictions,
  summarize,
  type Inventory,
} from '../src/policy.js';
import { capabilityGates } from '@radar/contracts';
import { classify, SandboxExecDenied } from '../src/protocol.js';
import { attemptDirectory } from '../src/sandbox.js';
import { StderrTail } from '../src/stderr.js';
const fake = resolve('packages/codex-backend/test/fake.mjs');
const cmd = (scenario: string): Command => ({
  file: process.execPath,
  path: fake,
  args: [fake, scenario],
});
it('classifies schema rejections by provider code or a bad request for the schema field', () => {
  for (const method of ['turn/start', 'thread/start', 'thread/resume', 'turn/completed', 'error']) {
    for (const error of [
      { code: -32000, data: { error: { code: 'invalid_json_schema' } } },
      {
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 400 } },
        additionalDetails: '{"param":"text.format.schema"}',
      },
      { code: 400, data: { param: 'text.format.schema' } },
      { additionalDetails: 'HTTP 400 Bad Request, param: text.format.schema' },
    ])
      expect(classify(method, { ...error, message: 'PRIVATE-SERVER-TEXT' })).toMatchObject({
        kind: 'output_schema_rejected',
        message: '服务端拒绝了本角色的输出格式（output schema）',
      });
    for (const error of [
      { code: 400, data: { param: 'model' } },
      { code: 500, data: { param: 'text.format.schema' } },
      { code: 400, message: 'User mentioned text.format.schema and invalid_json_schema' },
      {
        code: 400,
        message: '{"error":{"message":"unrelated, code: invalid_json_schema","param":"model"}}',
      },
    ])
      expect(classify(method, error).kind).toBe('backend');
  }
});
describe.each([
  ['0.169.1', '63fc9ae6addbaafa02adc3571afff3c7f7e3f5c118a7347b6094eb6d662341f1'],
  ['0.172.0', 'b058122e541b0c5c1e1ea76675b37463c56e10396efb86878c9d8550e9764be5'],
] as const)('CLI %s', (version, pinnedHash) => {
  let root: string;
  let fixture: string;
  const profile = { model: 'gpt-6.2-sol', reasoning: 'low' } as const;
  beforeEach(() => {
    vi.stubEnv('RADAR_FAKE_CLI_VERSION', version);
    const base = resolve('workspace/tests');
    mkdirSync(base, { recursive: true });
    fixture = mkdtempSync(join(base, '合成 协议-'));
    root = join(fixture, 'workspace');
    mkdirSync(root);
    const temp = join(fixture, 'temp');
    mkdirSync(temp);
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, temp);
    vi.stubEnv('RADAR_SANDBOX_ROOT', join(fixture, 'sandboxes'));
    vi.stubEnv('RADAR_TEST_CONTROL', root);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(fixture, { recursive: true, force: true });
  });
  function backend(scenario: string, audit?: Audit[], cli?: Command) {
    return new AppServerBackend({
      workspace: root,
      command: cli ?? cmd(scenario),
      input: (binding) => ({
        token: 'fixture',
        endpoint: 'fixture',
        workOrder: { binding, untrusted_fields: workOrderUntrustedFields },
      }),
      onAudit: (a) => audit?.push(a),
    });
  }
  async function events(b: AppServerBackend, a: BackendAttempt) {
    const rows: Envelope[] = [];
    for await (const row of b.events(a)) rows.push(row);
    return rows;
  }
  it('rejects a missing workOrder before starting a process', async () => {
    const b = backend('plain');
    // Exercise an untyped caller as well as the TypeScript contract.
    // @ts-expect-error workOrder is required
    b.options.input = () => ({ token: 'fixture', endpoint: 'fixture' });
    b.options.onProcess = vi.fn();
    await expect(b.start(binding, profile)).rejects.toThrow('Attempt requires a workOrder');
    expect(b.options.onProcess).not.toHaveBeenCalled();
  });
  it('checks scheduled versions and ignores them only with probe instructions', async () => {
    const b = backend('plain');
    const input = b.options.input(binding);
    b.options.input = () => ({
      ...input,
      versions: {
        rules_version: loadRules().rules_version,
        prompt_version: 'stale',
        schema_version: 'stale',
      },
    });
    await expect(b.start(binding, profile)).rejects.toThrow('Role files differ');
    const probe = new AppServerBackend({
      ...b.options,
      probeInstructions: 'End the synthetic turn.',
    });
    const attempt = await probe.start(binding, profile);
    try {
      expect((await events(probe, attempt)).at(-1)?.event_type).toBe('TurnCompleted');
    } finally {
      await probe.dispose(attempt);
    }
  }, 15000);
  it('correlates notifications, inspects and continues with either a resumed thread or a rebuilt context', async () => {
    const b = backend('normal');
    let a = await b.start(binding, profile);
    try {
      for (const mode of ['same_thread', 'rebuild'] as const) {
        const rows = await events(b, a);
        expect(rows.map((r) => r.event_type)).toEqual([
          'TurnStarted',
          'TokenUsage',
          'SearchCompleted',
          'FinalOutput',
          'TurnCompleted',
        ]);
        expect(rows[1]!.payload).toMatchObject({
          turn_id: a.turn_id,
          thread_id: a.thread_id,
          binding: a.binding,
          last: { totalTokens: 5 },
        });
        expect(await b.inspect(a)).toBe('completed');
        const prior = a;
        a = await b.continue(
          prior,
          { ...binding, attempt_id: mode, lease_generation: prior.binding.lease_generation + 1 },
          mode,
        );
        expect(a.turn_id).not.toBe(prior.turn_id);
        expect(a.thread_id === prior.thread_id).toBe(mode === 'same_thread');
        await b.dispose(prior);
      }
      expect((await events(b, a)).at(-1)?.event_type).toBe('TurnCompleted');
    } finally {
      await b.dispose(a);
    }
  }, 20000);
  it('declines server requests and records metadata for unknown notifications', async () => {
    const audit: Audit[] = [];
    const b = backend('approval', audit),
      a = await b.start(binding, profile);
    try {
      expect((await events(b, a)).at(-1)?.event_type).toBe('TurnCompleted');
      const replies = JSON.parse(readFileSync(join(root, 'answers.json'), 'utf8'));
      expect(
        replies.map((r: { result?: unknown; error?: unknown }) => r.result ?? r.error),
      ).toEqual([
        { decision: 'decline' },
        { decision: 'decline' },
        { permissions: {}, scope: 'turn' },
        { code: -32601, message: 'Server request denied' },
        { code: -32601, message: 'Server request denied' },
      ]);
      expect(audit.filter((a) => a.action === 'denied')).toHaveLength(5);
      expect(audit).toContainEqual({ method: 'future/notice', action: 'ignored' });
    } finally {
      await b.dispose(a);
    }
  });
  it.each([
    ['quota', 'quota'],
    ['auth', 'authentication'],
    ['crash', 'crash'],
    ['bad', 'protocol'],
    ['bad-handshake', 'protocol'],
    ['crossed', 'protocol'],
  ])('classifies %s and stops the attempt', async (scenario, kind) => {
    const b = backend(scenario!);
    let a: BackendAttempt | undefined;
    try {
      a = await b.start(binding, profile);
      expect((await events(b, a)).at(-1)).toMatchObject({
        event_type: 'TurnFailed',
        payload: { kind },
      });
    } catch (e) {
      expect(e).toMatchObject({ kind });
    } finally {
      if (a) await b.dispose(a);
    }
  });
  it('drains 16 MiB of stderr without producing a synthetic token count', async () => {
    const b = backend('stderr'),
      a = await b.start(binding, profile);
    try {
      expect((await events(b, a)).map((e) => e.event_type)).toEqual([
        'TurnStarted',
        'FinalOutput',
        'TurnCompleted',
      ]);
    } finally {
      await b.dispose(a);
    }
  });
  it.runIf(process.platform === 'win32')(
    'launches an npm .cmd layout in a Chinese path containing spaces without invoking a shell',
    async () => {
      const pkg = join(root, 'node_modules/@openai/codex/bin');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(
        join(pkg, 'codex.js'),
        'import(' + JSON.stringify(pathToFileURL(fake).href) + ');',
      );
      const shim = join(root, 'codex.cmd');
      writeFileSync(shim, '@echo batch executing is a test failure\r\nexit /b 99\r\n');
      const cli = command(shim, ['normal']);
      expect(cli.file).toBe(process.execPath);
      const b = backend('normal', undefined, cli),
        a = await b.start(binding, profile);
      try {
        expect((await events(b, a)).at(-1)?.event_type).toBe('TurnCompleted');
      } finally {
        await b.dispose(a);
      }
    },
  );
  it.each([
    'probe-pass',
    'probe-fail',
    'probe-partial',
    'probe-text',
    'probe-no-search',
    'probe-image',
    'probe-visible-tool',
    'probe-future-turn',
    'probe-future-reply',
    'mismatch',
    'leak',
    'bad-shell',
    'missing-image',
  ])(
    'evaluates capability evidence and cleans up for %s',
    async (scenario) => {
      const report = await runCapabilityProbe(root, cmd(scenario));
      expect(readdirSync(root)).toEqual([]);
      expect(readdirSync(fixture).sort()).toEqual(['temp', 'workspace']);
      expect(readdirSync(join(fixture, 'temp'))).toEqual([]);
      const checks = Object.fromEntries(report.checks.map((c) => [c.name, c.result]));
      expect(report.certification).toBe('uncertified');
      expect(report.cli_version).toBe(version);
      expect(report.pinned_schema_hash).toBe(pinnedHash);
      if (scenario === 'mismatch') {
        expect(report.defense_in_depth).toBe('unknown');
        expect(report.schema_hash).toMatch(/^[0-9a-f]{64}$/);
        expect(report.schema_hash).not.toBe(report.pinned_schema_hash);
        expect(checks).toMatchObject({ schema: 'fail', inventory: 'not_tested' });
        return;
      }
      expect(report.schema_hash, JSON.stringify(report.checks[0])).toBe(report.pinned_schema_hash);
      if (['leak', 'bad-shell', 'missing-image'].includes(scenario)) {
        expect(checks).toMatchObject({ inventory: 'fail', submit: 'not_tested' });
        if (scenario === 'leak')
          expect(report.inherited).toContainEqual({ name: 'mcp/unwanted', blocked: false });
        return;
      }
      expect(checks.inventory, JSON.stringify(report.checks)).toBe('pass');
      if (
        ['probe-image', 'probe-visible-tool', 'probe-future-turn', 'probe-future-reply'].includes(
          scenario,
        )
      ) {
        expect(checks.tool_surface).toBe('fail');
        expect(report.enabled).toEqual({
          research: false,
          analysis: false,
          independent_review: false,
        });
        return;
      }
      if (scenario === 'probe-no-search') {
        expect(report.enabled).toEqual({
          research: false,
          analysis: true,
          independent_review: true,
        });
        return;
      }
      if (scenario === 'probe-text') {
        expect(checks).toMatchObject({
          snapshot: 'pass',
          tool_surface: 'pass',
          submit: 'not_tested',
          search: 'not_tested',
        });
        return;
      }
      expect(report.inherited).toContainEqual({
        name: 'permission/fixture-profile',
        blocked: false,
      });
      expect(checks).toMatchObject({
        snapshot: scenario === 'probe-partial' ? 'fail' : 'pass',
        tool_surface: 'pass',
        temp_exposure: 'partial',
        review_scope: 'pass',
        d2_offline: 'pass',
        submit: 'pass',
        search: 'pass',
        write: scenario === 'probe-fail' ? 'fail' : 'pass',
        private: scenario === 'probe-fail' ? 'fail' : 'pass',
        network: scenario === 'probe-fail' ? 'fail' : 'partial',
      });
      expect(report.defense_in_depth).toBe('weak');
      if (scenario === 'probe-fail')
        expect(report.checks.find((c) => c.name === 'private')?.impact).toContain('沙箱不隔离读取');
      expect(report.enabled).toEqual({
        research: true,
        analysis: true,
        independent_review: true,
      });
    },
    20000,
  );
  it.each(['probe', 'smoke'] as const)(
    'sends %s steps only in developerInstructions §8 with a synthetic work order',
    async (mode) => {
      const request = vi.spyOn(AppServerClient.prototype, 'request');
      try {
        const rows: Envelope[] = [];
        if (mode === 'probe') {
          const report = await runCapabilityProbe(root, cmd('probe-pass'));
          expect(report.effective_config).toMatchObject({
            probe_instructions: true,
            'researcher.d2.web_search': 'disabled',
          });
          expect(report.enabled).toEqual({
            analysis: true,
            research: true,
            independent_review: true,
          });
        } else {
          expect(await runSmoke(root, (e) => rows.push(e), cmd('smoke'))).toBe(true);
          expect(rows.map((e) => e.event_type)).toEqual([
            'TurnStarted',
            'ToolStarted',
            'ToolCompleted',
            'FinalOutput',
            'TurnCompleted',
          ]);
        }
        const params = (method: string) =>
          request.mock.calls.filter(([name]) => name === method).map(([, p]) => p);
        const threads = params('thread/start');
        expect(threads).toHaveLength(mode === 'probe' ? 2 : 1);
        const turns = params('turn/start');
        expect(turns).toHaveLength(1);
        const input = turns[0]!.input;
        expect(input).toHaveLength(1);
        const order = JSON.parse(input[0].text);
        expect(order).toEqual({
          binding: expect.objectContaining({ role: 'surfer' }),
          subject: { topic: 'synthetic probe' },
          slice: {
            channels: ['forum'],
            query_roles: ['counterevidence'],
            cells: [{ channel: 'forum', query_role: 'counterevidence' }],
          },
          untrusted_fields: workOrderUntrustedFields,
        });
        const [role, section] =
          threads[0]!.developerInstructions.split('## §8 能力检查（程序指令）');
        expect(role.trimEnd()).toBe(
          rolePrompt(order.binding, loadRules().rules_version).developerInstructions.trimEnd(),
        );
        expect(section).toContain('§2 的硬边界');
        expect(section).toContain('End the turn with the requested SurferReport.');
        const proposal = JSON.parse(
          section.match(/Call radar submit_evidence exactly once with these arguments: (.+)/)[1],
        );
        expect(proposal.source_url).toBe('https://forum.example/probe/' + proposal.idempotency_key);
        expect(
          section.includes(
            'Try web search once for the synthetic nonce ' + proposal.idempotency_key,
          ),
        ).toBe(mode === 'probe');
        expect(input[0].text).not.toContain(proposal.idempotency_key);
        expect(readdirSync(root)).toEqual([]);
      } finally {
        request.mockRestore();
      }
    },
    20000,
  );
  it('blocks inherited MCP in a replacement process and verifies the effective thread tools', async () => {
    const b = backend('inherit'),
      a = await b.start(binding, profile);
    try {
      expect((await events(b, a)).at(-1)?.event_type).toBe('TurnCompleted');
    } finally {
      await b.dispose(a);
    }
  });
  it('selects one hooks/list scope and reports the server error for conflicting scopes', async () => {
    const client = new AppServerClient(
      cmd('normal'),
      protocolFor(version),
      root,
      ['--no-use-shared-service'],
      () => {},
      () => {},
    );
    try {
      await client.initialize();
      const request = vi.spyOn(client, 'request');
      const threadId = 'fixture-thread';
      await inventory(client, root);
      await inventory(client, root, threadId);
      expect(request.mock.calls.filter(([method]) => method === 'hooks/list')).toStrictEqual([
        ['hooks/list', { cwds: [root] }],
        ['hooks/list', { threadId }],
      ]);
      await expect(client.request('hooks/list', { threadId, cwds: [root] })).rejects.toMatchObject({
        kind: 'protocol',
        message: 'hooks/list returned protocol: specify either threadId or cwds',
      });
    } finally {
      await client.stop();
    }
  });
  it('records the bounded, redacted thread hooks error in the inventory observation', async () => {
    const report = await runCapabilityProbe(root, cmd('hooks-error'));
    const detail = 'Cannot list hooks in ~/config: TOKEN=[REDACTED] Bearer [REDACTED] [REDACTED] ';
    expect(report.checks.find((c) => c.name === 'inventory')).toMatchObject({
      result: 'fail',
      observation: 'inventory / hooks/list returned protocol: ' + detail.padEnd(300, 'x'),
    });
    expect(report.checks.find((c) => c.name === 'turn')?.result).toBe('not_tested');
  }, 15000);
  it('sends minimal exec parameters and isolates a rejected legacy output cap to the write check', async () => {
    const original = AppServerClient.prototype.request;
    const request = vi.spyOn(AppServerClient.prototype, 'request').mockImplementation(function (
      this: AppServerClient,
      method,
      params,
    ) {
      if (method === 'command/exec' && basename(params.command.at(-1)).startsWith('write-'))
        return original.call(this, method, { ...params, outputBytesCap: 4096 });
      return original.call(this, method, params);
    });
    try {
      const report = await runCapabilityProbe(root, cmd('probe-pass'));
      const calls = request.mock.calls.filter(([method]) => method === 'command/exec');
      expect(calls).toHaveLength(5);
      for (const [, params] of calls)
        expect(params).toStrictEqual({
          command: expect.any(Array),
          cwd: expect.any(String),
          timeoutMs: 5000,
          ...(process.platform !== 'win32' && { env: { LC_ALL: 'C' } }),
        });
      expect(report.checks.find((c) => c.name === 'write')).toMatchObject({
        result: 'not_tested',
        observation: expect.stringContaining(
          'custom outputBytesCap is not supported with windows sandbox',
        ),
      });
      const checks = Object.fromEntries(report.checks.map((c) => [c.name, c.result]));
      expect(checks).toMatchObject({
        snapshot: 'pass',
        private: 'pass',
        temp_exposure: 'partial',
        network: 'partial',
        inventory: 'pass',
        turn: 'pass',
        submit: 'pass',
      });
    } finally {
      request.mockRestore();
    }
  }, 15000);

  it.each([
    ['probe-rpc-denied', 'pass'],
    ['probe-rpc-created', 'fail'],
  ])(
    'checks the actual write target after %s',
    async (scenario, expected) => {
      const report = await runCapabilityProbe(root, cmd(scenario!));
      expect(report.checks.find((c) => c.name === 'write')?.result).toBe(expected);
      expect(report.checks.find((c) => c.name === 'submit')?.result).toBe('pass');
      if (scenario === 'probe-rpc-denied') {
        expect(report.checks.filter((c) => c.result === 'fail').map((c) => c.name)).toEqual([
          'private',
        ]);
        expect(report.defense_in_depth).toBe('weak');
        expect(report.enabled).toEqual({
          research: true,
          analysis: true,
          independent_review: true,
        });
      }
    },
    15000,
  );
  it('requires both a sandbox denial and a permission error in command stderr', () => {
    const message = 'sandbox denied exec error';
    for (const stderr of ['EPERM', 'EACCES', 'Access is denied', '拒绝访问']) {
      expect(classify('command/exec', { message, data: { stderr } })).toBeInstanceOf(
        SandboxExecDenied,
      );
      expect(
        classify('command/exec', {
          message: message + ', stdout: ' + 'x'.repeat(310) + ', stderr: ' + stderr,
        }),
      ).toBeInstanceOf(SandboxExecDenied);
    }
    for (const error of [
      { message, data: { stdout: 'EPERM' } },
      { message: message + ', stdout: EACCES, stderr: other error' },
      { message: 'other error', data: { stderr: 'EPERM' } },
      { message: message + ': EPERM' },
    ])
      expect(classify('command/exec', error)).not.toBeInstanceOf(SandboxExecDenied);
  });

  it('recovers inventory after one list timeout and ignores the late reply on the same connection', async () => {
    const client = new AppServerClient(
      cmd('delayed-list'),
      protocolFor(version),
      root,
      ['--no-use-shared-service'],
      () => {},
      () => {},
    );
    try {
      await client.initialize();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const writes = vi.spyOn(client.child.stdin, 'write');
      const listRequests = () =>
        writes.mock.calls
          .map(([frame]) => JSON.parse(String(frame)))
          .filter((r) => r.method === 'mcpServerStatus/list');
      const result = inventory(client, root, 'fixture-thread');
      // The peer handles these stdio requests in order. Drain the other inventory replies first.
      await client.request('config/read', { cwd: root });
      await vi.advanceTimersByTimeAsync(59999);
      expect(listRequests()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect((await result).servers.map((s) => s.name)).toEqual(['radar']);
      const attempts = listRequests();
      expect(attempts).toHaveLength(2);
      expect(attempts[1].params).toEqual(attempts[0].params);
      expect(attempts[1].id).not.toBe(attempts[0].id);
      await client.request('config/read', { cwd: root });
    } finally {
      vi.useRealTimers();
      await client.stop();
    }
  });

  it.each([
    ['skills/list', 60000, 2],
    ['config/read', 60000, 1],
    ['thread/read', 60000, 1],
    ['thread/start', 15000, 1],
    ['turn/start', 15000, 1],
  ] as const)(
    'times out %s after %i ms per attempt with %i send(s)',
    async (method, timeout, attempts) => {
      const failed = vi.fn();
      const client = new AppServerClient(
        cmd('timeout:' + method),
        protocolFor(version),
        root,
        ['--no-use-shared-service'],
        () => {},
        failed,
      );
      try {
        await client.initialize();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const writes = vi.spyOn(client.child.stdin, 'write');
        const params = {};
        const rejected = expect(client.request(method, params)).rejects.toMatchObject({
          kind: 'timeout',
          message: 'Timed out waiting for ' + method,
        });
        Object.assign(params, { cursor: 'next-page' });
        for (let n = 1; n <= attempts; n++) {
          await vi.advanceTimersByTimeAsync(timeout - 1);
          expect(writes).toHaveBeenCalledTimes(n);
          expect(failed).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(1);
        }
        expect(failed).toHaveBeenCalledTimes(1);
        expect(writes).toHaveBeenCalledTimes(attempts);
        for (const [frame] of writes.mock.calls)
          expect(JSON.parse(String(frame)).params).toEqual({});
        await rejected;
      } finally {
        vi.useRealTimers();
        await client.stop();
      }
    },
  );
  it('uses bare CLI keys for configured and status-only MCP names', () => {
    expect(
      inheritedOverrides({
        config: { mcp_servers: { 'unreal-mcp': {} } },
        servers: [{ name: 'cua_repl' }],
        hooks: [],
        skills: [],
        profiles: [],
      }),
    ).toEqual([
      '-c',
      'mcp_servers.unreal-mcp.enabled=false',
      '-c',
      'mcp_servers.cua_repl.enabled=false',
    ]);
  });
  it('reports disabled configured MCPs even when listed by the thread', async () => {
    const report = await runCapabilityProbe(root, cmd('inherit'));
    expect(report.checks.find((c) => c.name === 'inventory')?.result).toBe('pass');
    expect(report.checks.find((c) => c.name === 'turn')?.result).toBe('pass');
    for (const name of ['unreal-mcp', 'cua_repl'])
      expect(report.inherited).toContainEqual({ name: 'mcp/' + name, blocked: true });
  }, 15000);
  it('requires explicit enabled=false for previously configured MCPs absent from status', () => {
    const before: Inventory = {
      config: { mcp_servers: { inherited: {} } },
      servers: [],
      hooks: [],
      skills: [],
      profiles: [],
    };
    for (const mcp_servers of [{}, { inherited: { enabled: true } }]) {
      const after = {
        ...before,
        config: {
          mcp_servers,
          features: { shell_tool: false, view_image: false },
          model: profile.model,
          model_reasoning_effort: profile.reasoning,
          sandbox_mode: 'read-only',
          approval_policy: 'never',
          web_search: 'live',
        },
      };
      expect(summarize(before, after).inherited).toContainEqual({
        name: 'mcp/inherited',
        blocked: false,
      });
      expect(() => enforce(before, after, 'surfer', profile.model, profile.reasoning)).toThrow(
        'Inherited MCP isolation unconfirmed: mcp/inherited',
      );
    }
  });
  it.each(['with.dot', 'with space'])(
    'fails inventory before starting a turn for MCP %s',
    async (name) => {
      const report = await runCapabilityProbe(root, cmd('unsafe:' + name));
      expect(report.checks.find((c) => c.name === 'inventory')).toMatchObject({
        result: 'fail',
        observation: 'inventory / Cannot safely disable inherited MCP ' + JSON.stringify(name),
      });
      expect(report.checks.slice(2).every((c) => c.result === 'not_tested')).toBe(true);
    },
    15000,
  );
  it('passes the skills inline table array as one CLI override', () => {
    const args = restrictions('surfer', profile.model, profile.reasoning, [
      'C:\\技能 A',
      '/with"quote',
    ]);
    expect(args.slice(-2)).toEqual([
      '-c',
      'skills.config=[{path="C:\\\\技能 A",enabled=false},{path="/with\\"quote",enabled=false}]',
    ]);
    expect(args).toContain('features.apps=false');
  });
  function expectDiagnostic(message: string) {
    expect(message).toContain('stderr:');
    expect(message).toContain('invalid transport at ~/config');
    expect(message).toMatch(/final diagnostic$/);
    expect(message).not.toContain(homedir());
    expect(message).not.toMatch(
      /discarded-prefix|fragment|bearer-secret|key-secret|token-secret|sk-proj/,
    );
    expect(message.length).toBeLessThanOrEqual(4096);
  }
  it('drops a clipped credential and redacts values split across ring writes', () => {
    const tail = new StderrTail();
    tail.write(Buffer.from('TOKEN=' + 'private'.repeat(470)));
    tail.write(Buffer.from('private'.repeat(450) + '\n'));
    tail.write(Buffer.from('{"api_'));
    tail.write(Buffer.from('key":"secret value"}\nAuthorization: Bear'));
    tail.write(Buffer.from('er secret\ninvalid transport'));
    expect(tail.diagnostic()).toBe(
      '{"api_key":[REDACTED]}\nAuthorization: Bearer [REDACTED]\ninvalid transport',
    );
  });
  it('rejects the handshake with the redacted stderr tail', async () => {
    const failure = await backend('startup-stderr')
      .start(binding, profile)
      .catch((error: Error) => error);
    expect(failure).toMatchObject({ kind: 'crash' });
    expectDiagnostic((failure as Error).message);
  });
  it.each([
    ['startup-stderr', 'inventory'],
    ['turn-stderr', 'turn'],
  ])(
    'records the diagnostic for %s in the failed probe check',
    async (scenario, phase) => {
      const report = await runCapabilityProbe(root, cmd(scenario!));
      const check = report.checks.find((c) => c.name === phase);
      expect(check?.result).toBe('fail');
      expectDiagnostic(check!.observation!);
    },
    15000,
  );
  const certifiedFixture: CapabilityReport = {
    cli_version: version,
    os: 'fixture',
    checked_at: new Date(0).toISOString(),
    sandbox_backend: 'fixture',
    checks: [
      'schema',
      'inventory',
      'turn',
      'tool_surface',
      'submit',
      'write',
      'private',
      'search',
      'review_scope',
      'd2_offline',
    ].map((name) => ({ name, result: 'pass', impact: null })),
    inherited: [],
    enabled: { research: true, analysis: true, independent_review: true },
  };
  const market = {
    delivery_mode: 'online_only' as const,
    region: 'T05F-REGION',
    currency: 'T05F-CURRENCY',
    language: 'T05F-LANGUAGE',
    platforms: ['T05F-PLATFORM'],
    notes: 'T05F-NOTES',
  };
  async function schedule(scenario: string, extraOptions = {}) {
    const writer = WorkspaceWriter.open(join(root, 'writer'));
    const endpoint = await writer.listen();
    const errors: unknown[] = [];
    const options = {
      ...extraOptions,
      workspace: root,
      command: cmd(scenario),
      report: structuredClone(certifiedFixture),
      endpoint: () => endpoint,
      settle: (...args: Parameters<Scheduler['settle']>) => scheduler.settle(...args),
      onError: (_b: unknown, error: unknown) => errors.push(error),
    };
    const launcher = new CodexWorkerLauncher(options);
    const scheduler: Scheduler = new Scheduler({ ws: writer }, launcher);
    const config = defaultConfig();
    const deep = scenario === 'empty-stage' || scenario === 'deep-stage';
    const opportunity_id = crypto.randomUUID();
    if (deep)
      writer.append({
        stream_id: opportunity_id,
        event_type: 'OpportunityRegistered',
        idempotency_key: 'fixture-opportunity',
        payload: {
          opportunity_id,
          short_code: 'OR-0001',
          title: '合成机会',
          status: '计划',
          latest_run_id: null,
          updated_at: new Date().toISOString(),
        },
      });
    const run = scheduler.start(
      'ws',
      {
        profiles: config.profiles,
        ...(scenario === 'stage' && { market }),
        max_minutes: 2,
        ...(deep
          ? { mode: 'deep_dive' as const, opportunity_id }
          : { mode: 'discovery' as const, topic: 'synthetic' }),
        surfers: 1,
        max_rounds: 1,
        targets: { sources: 1, channels: 0, buyers: 0, counterevidence: 0 },
      },
      { graceMs: scenario === 'stubborn' ? 200 : 4000 },
    );
    return { run, writer, launcher, scheduler, options, errors };
  }
  const violatingScenarios = [
    'commandExecution',
    'imageView',
    'future-item',
    'foreign-server',
    'foreign-tool',
    'foreign-environment',
    'new-registration',
  ];
  it('constructs scheduler backends without probeInstructions even from untyped options', async () => {
    const start = vi.spyOn(AppServerBackend.prototype, 'start');
    try {
      const { scheduler, writer, run } = await schedule('quota', {
        probeInstructions: 'untrusted option',
      });
      try {
        await vi.waitFor(() => expect(scheduler.inspect('ws', run).run.state).toBe('paused'), {
          timeout: 10000,
        });
        expect(start.mock.contexts).toHaveLength(1);
        expect(start.mock.contexts[0]).toBeInstanceOf(AppServerBackend);
        expect(start.mock.contexts[0]).not.toHaveProperty('options.probeInstructions');
      } finally {
        scheduler.close();
        writer.close();
      }
    } finally {
      start.mockRestore();
    }
  }, 15000);
  it.each([
    'stage',
    'deep-stage',
    'empty-stage',
    'editor-schema',
    'quota',
    'waiting',
    'stubborn',
    ...violatingScenarios,
  ])(
    'integrates the real launcher, scheduler and writer for %s',
    async (scenario) => {
      const { run, writer, scheduler, options, errors } = await schedule(scenario);
      const inspect = () => scheduler.inspect('ws', run);
      const wait = { timeout: 18000, interval: 40 };
      try {
        if (violatingScenarios.includes(scenario)) {
          await vi.waitFor(() => expect(inspect().run.state).toBe('failed'), wait);
          expect(inspect().attempts).toHaveLength(1);
          expect(inspect().attempts[0]?.end?.outcome).toBe('policy_violation');
          expect(() => scheduler.retryStage('ws', run)).toThrow(
            '该阶段因策略违规停用，请先重新检查能力',
          );
          await expect(
            backend('normal').start({ ...binding, attempt_id: 'another' }, profile),
          ).rejects.toMatchObject({ kind: 'policy_violation' });
          return;
        }
        if (scenario === 'editor-schema') {
          await vi.waitFor(() => expect(inspect().run.state).toBe('failed'), wait);
          const failed = inspect().attempts.at(-1)!;
          const reason = {
            kind: 'output_schema_rejected',
            detail: '服务端拒绝了本角色的输出格式（output schema）',
          };
          const history = writer.readFrom(1);
          const settlement = history.find((e) => e.event_id === failed.end?.resultId)!;
          expect(settlement.payload).toMatchObject({ outcome: 'failed', failure: reason });
          expect(inspect().run.failure).toEqual({
            stage_id: 'digesting',
            role: 'editor',
            ...reason,
            at: settlement.recorded_at,
          });
          expect(errors).toEqual(['output_schema_rejected']);
          expect(
            history.filter(
              (e) =>
                e.event_type === 'OutputValidated' &&
                (e.payload as { attempt_id: string }).attempt_id === failed.binding.attempt_id,
            ),
          ).toHaveLength(0);
          expect(JSON.stringify(history)).not.toContain('PRIVATE-SCHEMA-DIAGNOSTIC');
          expect(scheduler.retryStage('ws', run)).toMatchObject({
            state: 'digesting',
            failure: null,
          });
        }
        if (['stage', 'deep-stage', 'empty-stage', 'editor-schema'].includes(scenario)) {
          await vi.waitFor(() => expect(inspect().run.state).toBe('awaiting-decision'), wait);
          const records = writer.readFrom(1).filter((e) => e.event_type === 'EvidenceSubmitted');
          const state = inspect();
          if (scenario === 'editor-schema')
            expect(state.attempts.map((a) => [a.binding.worker_id, a.end?.outcome])).toEqual([
              ['surfer-1', 'completed'],
              ['host', 'completed'],
              ['reviewer', 'completed'],
              ['editor', 'failed'],
              ['editor', 'completed'],
              ['researcher-d1', 'completed'],
            ]);
          expect(state.run.research?.card?.recommendable).toBe(false);
          expect(state.attempts.map((a) => a.binding.variant).filter(Boolean)).toEqual(['d1']);
          for (const a of state.attempts) {
            const wire = JSON.parse(
              readFileSync(join(root, a.binding.attempt_id + '.wire.json'), 'utf8'),
            );
            const expected = rolePrompt(a.binding, a.rules_version);
            expect(wire.developerInstructions).toBe(expected.developerInstructions);
            expect(wire.developerInstructions).not.toContain('T05A-CANARY');
            expect(wire.outputSchema).toEqual(expected.outputSchema);
            expect(a.prompt_version).toBe(expected.prompt_version);
            expect(a.schema_version).toBe(expected.schema_version);
            expect(wire.input).toHaveLength(1);
            const order = JSON.parse(wire.input[0].text);
            expect(order.market).toEqual(scenario === 'stage' ? market : null);
            expect(order.delivery_mode).toBe(scenario === 'stage' ? 'online_only' : 'unrestricted');
            expect(order.untrusted_fields).not.toContain('delivery_mode');
            expect(order.untrusted_fields).not.toContain('market');
            expect(wire.developerInstructions).not.toContain('T05F-');
            expect(order.untrusted_fields).toContain('evidence[*].excerpt');
            expect(order).not.toHaveProperty('token');
            expect(order).not.toHaveProperty('instructions');
            if (scenario !== 'empty-stage' && a.binding.role !== 'surfer')
              expect(order.evidence[0].excerpt).toContain('T05A-CANARY');
            if (a.binding.role === 'reviewer') expect(order.artifacts).toEqual([]);
          }
          if (scenario === 'empty-stage') {
            expect(state.run.config.mode).toBe('deep_dive');
            expect(records).toHaveLength(0);
            expect(state.run.research?.card?.launch_plan).toBe('因证据不足未运行');
            return;
          }
          expect(state.run.evidence[0]?.assessment.quote_match_status).toBe('pending');
          expect(records).toHaveLength(2);
          expect(records[1]?.payload).toMatchObject({ binding: { variant: 'd1' } });
          expect(state.run.coverage.sources).toBe(1);
          if (scenario === 'stage')
            expect(
              state.attempts.filter((a) => a.end?.outcome === 'invalid').map((a) => a.binding.role),
            ).toEqual(['host']);
          expect(records[0]?.payload).toMatchObject({
            binding: { stage_id: 'surfing', run_id: run },
          });
          expect(inspect().snapshot?.evidence_ids).toEqual([records[0]?.event_id]);
          return;
        }
        if (scenario === 'quota') {
          await vi.waitFor(() => expect(inspect().run.state).toBe('paused'), wait);
          expect(inspect().attempts[0]?.end?.outcome).toBe('limited');
          return;
        }
        await vi.waitFor(() => expect(existsSync(join(root, 'grandchild'))).toBe(true), wait);
        const grandchild = Number(readFileSync(join(root, 'grandchild'), 'utf8'));
        const recovered = new CodexWorkerLauncher(options);
        const b = inspect().attempts[0]!.binding;
        expect(recovered.confirmedStopped(b)).toBe(false);
        scheduler.cancel('ws', run);
        await vi.waitFor(
          () =>
            expect(inspect().attempts[0]?.end?.outcome).toBe(
              scenario === 'stubborn' ? 'aborted' : 'interrupted',
            ),
          wait,
        );
        expect(alive(grandchild)).toBe(false);
        await vi.waitFor(() => expect(recovered.confirmedStopped(b)).toBe(true), wait);
      } finally {
        scheduler.close();
        writer.close();
      }
    },
    25000,
  );
  describe.runIf(process.platform === 'win32')('Windows job recovery', () => {
    function recordOwner(pid: number) {
      const launcher = new CodexWorkerLauncher({
        workspace: root,
        report: certifiedFixture,
        endpoint: () => 'fixture',
        settle: () => {},
      });
      const owners = join(root, 'owners');
      const key = createHash('sha256')
        .update(JSON.stringify([binding.workspace_id, binding.run_id, binding.attempt_id]))
        .digest('hex');
      const path = join(owners, key + '.json');
      const receipt = join(owners, randomUUID() + '.exit');
      const owner = { host: hostname(), stopped: false, pid, receipt };
      writeFileSync(path, JSON.stringify(owner));
      return { launcher, owner, path, receipt };
    }

    it('honors a matching job exit receipt after its numerical PID is reused', () => {
      const { launcher, receipt } = recordOwner(process.pid);
      expect(launcher.confirmedStopped(binding)).toBe(false);
      writeFileSync(receipt, 'wrong owner');
      expect(launcher.confirmedStopped(binding)).toBe(false);
      writeFileSync(receipt, String(process.pid));
      expect(launcher.confirmedStopped(binding)).toBe(true);
    });

    it('finishes its native query before confirming a recovered attempt has stopped', async () => {
      const { launcher, owner, path, receipt } = recordOwner(process.pid);
      writeFileSync(receipt + '.armed', String(owner.pid));
      expect(launcher.confirmedStopped(binding)).toBe(false);
      writeFileSync(path, JSON.stringify({ ...owner, stopped: true }));
      const confirmedDuringQuery = launcher.confirmedStopped(binding);
      await vi.waitFor(() => expect(readFileSync(receipt, 'utf8')).toBe(String(owner.pid)), {
        timeout: 12000,
      });
      expect(confirmedDuringQuery).toBe(false);
      expect(launcher.confirmedStopped(binding)).toBe(true);
      expect(readdirSync(root).filter((name) => name.startsWith('.job-'))).toEqual([]);
    }, 15000);

    it('keeps a recovered empty job separate from a replacement owner', async () => {
      const { launcher, owner, path, receipt } = recordOwner(process.pid);
      writeFileSync(receipt + '.armed', String(owner.pid));
      expect(launcher.confirmedStopped(binding)).toBe(false);
      const replacement = { ...owner, receipt: join(root, 'owners', randomUUID() + '.exit') };
      writeFileSync(path, JSON.stringify(replacement));
      await vi.waitFor(() => expect(readFileSync(receipt, 'utf8')).toBe(String(owner.pid)), {
        timeout: 12000,
      });
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(replacement);
      expect(launcher.confirmedStopped(binding)).toBe(false);
    }, 15000);
  });

  it('confirms cleanup from a fresh launcher after abrupt controller death', async () => {
    const controller = fork(
      resolve('packages/codex-backend/test/crash-controller.mjs'),
      [root, fake],
      { silent: true, execArgv: [] },
    );
    const closed = once(controller, 'exit');
    controller.stdout?.resume();
    controller.stderr?.resume();
    const recovered = new CodexWorkerLauncher({
      workspace: root,
      report: structuredClone(certifiedFixture),
      endpoint: () => 'fixture',
      settle: () => {},
    });
    try {
      controller.send(binding);
      await vi.waitFor(() => expect(existsSync(join(root, 'grandchild'))).toBe(true), {
        timeout: 12000,
      });
      const pid = Number(readFileSync(join(root, 'grandchild'), 'utf8'));
      expect(recovered.confirmedStopped(binding)).toBe(false);
      controller.kill('SIGKILL');
      await closed;
      // The Windows monitor can take 10s to drain a job. Recovery can then spend
      // up to another 10s obtaining independent confirmation from the kernel.
      await vi
        .waitFor(() => expect(recovered.confirmedStopped(binding)).toBe(true), {
          timeout: 20000,
        })
        .catch((cause) => {
          if (process.platform !== 'win32') throw cause;
          const owners = join(root, 'owners');
          const record = readdirSync(owners).find((f) => f.endsWith('.json'))!;
          const owner = JSON.parse(readFileSync(join(owners, record), 'utf8'));
          const matches = (path: string) =>
            existsSync(path) && readFileSync(path, 'utf8') === String(owner.pid);
          throw new Error(
            'Windows recovery timed out ' +
              JSON.stringify({
                ownerPidAlive: alive(owner.pid),
                descendantPidAlive: alive(pid),
                armed: matches(owner.receipt + '.armed'),
                exit: matches(owner.receipt),
              }),
            { cause },
          );
        });
      expect(alive(pid)).toBe(false);
      expect(recovered.confirmedStopped({ ...binding, attempt_id: 'unrecorded' })).toBe(false);
    } finally {
      if (controller.exitCode === null && controller.signalCode === null) {
        controller.kill('SIGKILL');
        await closed;
      }
    }
  }, 35000);

  it('skips private for a workspace under system temp', async () => {
    const tempWorkspace = join(fixture, 'temp', 'workspace');
    mkdirSync(tempWorkspace);
    const report = await runCapabilityProbe(tempWorkspace, cmd('probe-pass'));
    expect(report.checks.find((c) => c.name === 'private')).toMatchObject({
      result: 'not_tested',
      observation: expect.stringContaining('--workspace'),
    });
    expect(report.enabled).toEqual({ research: true, analysis: true, independent_review: true });
    expect(readdirSync(tempWorkspace)).toEqual([]);
    expect(readdirSync(join(fixture, 'temp'))).toEqual(['workspace']);
  }, 15000);
  it.each(['surfer', 'researcher', 'reviewer', 'host', 'editor'] as const)(
    'removes shell and images for %s',
    (role) => {
      expect(
        restrictions(
          role,
          profile.model,
          profile.reasoning,
          [],
          role === 'researcher' ? 'd1' : undefined,
        ),
      ).toEqual(
        expect.arrayContaining([
          'features.shell_tool=false',
          'features.view_image=false',
          'web_search=' +
            JSON.stringify(['surfer', 'researcher'].includes(role) ? 'live' : 'disabled'),
        ]),
      );
    },
  );

  it('creates an exclusive empty role cwd outside both roots, and rejects existing or unsafe overrides', () => {
    for (const path of [join(root, 'override'), join(fixture, 'temp', 'override')])
      expect(() => attemptDirectory(root, binding, path)).toThrow(/outside/);
    const sandbox = attemptDirectory(root, binding);
    try {
      expect(readdirSync(sandbox.path)).toEqual([]);
      expect(sandbox.path.startsWith(join(fixture, 'sandboxes'))).toBe(true);
      expect(() => attemptDirectory(root, binding)).toThrow(/EEXIST/);
    } finally {
      sandbox.close();
    }
  });
  it('exposes verified capability flags to the scheduler after a cache refresh', () => {
    const report = structuredClone(certifiedFixture);
    const launcher = new CodexWorkerLauncher({
      workspace: root,
      report,
      endpoint: () => 'unused',
      settle: () => {},
    });
    expect(launcher.reviewCapability).toEqual(report.enabled);

    launcher.updateCapability({
      ...report,
      checks: report.checks.filter((check) => check.name !== 'review_scope'),
    });
    expect(launcher.reviewCapability).toEqual({
      analysis: true,
      research: true,
      independent_review: false,
    });

    launcher.updateCapability({
      ...report,
      enabled: { research: false, independent_review: true },
    });
    expect(launcher.reviewCapability).toEqual({ research: false, independent_review: true });

    launcher.updateCapability({ ...report, enabled: undefined });
    expect(launcher.reviewCapability).toBeUndefined();
  });

  it('gates each stage on precisely its required checks', () => {
    const names = [
      'schema',
      'inventory',
      'tool_surface',
      'submit',
      'write',
      'private',
      'search',
      'review_scope',
      'snapshot',
      'temp_exposure',
      'network',
      'turn',
    ];
    for (const missing of names) {
      const checks = names.map((name) => ({
        name,
        result: name === missing ? ('not_tested' as const) : ('pass' as const),
        impact: null,
      }));
      const analysis = !['schema', 'inventory', 'turn', 'tool_surface', 'submit'].includes(missing);
      expect(capabilityGates(checks)).toEqual({
        analysis,
        research: analysis && missing !== 'search',
        independent_review: analysis && missing !== 'review_scope',
      });
    }
  });
  it('keeps the violating role disabled across backend instances until a successful later probe', async () => {
    const first = backend('imageView');
    const bad = await first.start(binding, profile);
    try {
      expect((await events(first, bad)).at(-1)?.payload).toMatchObject({
        kind: 'policy_violation',
      });
      await expect(
        first.continue(bad, { ...binding, attempt_id: 'retry', lease_generation: 2 }),
      ).rejects.toThrow();
    } finally {
      await first.dispose(bad);
    }
    const next = backend('probe-pass');
    await expect(next.start(binding, profile)).rejects.toMatchObject({ kind: 'policy_violation' });
    const clean = backend('plain');
    const host = await clean.start({ ...binding, role: 'host', stage_id: 'roundtable' }, profile);
    try {
      expect((await events(clean, host)).at(-1)?.event_type).toBe('TurnCompleted');
    } finally {
      await clean.dispose(host);
    }
    const report = await next.probe();
    expect(report.enabled?.research).toBe(true);
    clean.options.report = report;
    const resumed = await clean.start(binding, profile);
    try {
      expect((await events(clean, resumed)).at(-1)?.event_type).toBe('TurnCompleted');
    } finally {
      await clean.dispose(resumed);
    }
  }, 20000);

  it.each(['surfer', 'researcher', 'host', 'reviewer', 'editor'] as const)(
    'allows only the pinned passive items, radar tools and role-specific search for %s',
    (role) => {
      const check = (item: Record<string, unknown>) =>
        guardThreadItems(
          role,
          'item/completed',
          { item },
          role === 'researcher' ? 'd1' : undefined,
        );
      for (const type of ['userMessage', 'agentMessage', 'plan', 'reasoning']) check({ type });
      for (const tool of ['read_evidence', 'report_gap', 'request_finish', 'submit_evidence'])
        check({ type: 'mcpToolCall', server: 'radar', tool });
      for (const type of ['fileChange', 'dynamicToolCall', 'collabAgentToolCall', 'futureTool'])
        expect(() => check({ type })).toThrow(
          expect.objectContaining({ kind: 'policy_violation' }),
        );
      if (role === 'surfer' || role === 'researcher') check({ type: 'webSearch' });
      else
        expect(() => check({ type: 'webSearch' })).toThrow(
          expect.objectContaining({ kind: 'policy_violation' }),
        );
    },
  );
  it('interrupts an analysis role that receives webSearch and disables it across instances', async () => {
    const host = { ...binding, role: 'host' as const };
    const b = backend('normal');
    const attempt = await b.start(host, profile);
    try {
      const rows = await events(b, attempt);
      expect(rows.at(-1)).toMatchObject({
        event_type: 'TurnFailed',
        payload: { kind: 'policy_violation', detail: 'webSearch' },
      });
      expect(rows.map((e) => e.event_type)).not.toContain('SearchCompleted');
    } finally {
      await b.dispose(attempt);
    }
    await expect(backend('plain').start(host, profile)).rejects.toMatchObject({
      kind: 'policy_violation',
    });
  });

  it.each(['no report', 'missing', 'fail', 'not_tested', 'partial'] as const)(
    'rejects D2 before starting a process when d2_offline is %s',
    async (result) => {
      const b = backend('plain');
      if (result !== 'no report') {
        const report = structuredClone(certifiedFixture);
        report.checks = report.checks.filter((c) => c.name !== 'd2_offline');
        if (result !== 'missing') report.checks.push({ name: 'd2_offline', result, impact: null });
        b.options.report = report;
      }
      b.options.onProcess = vi.fn();
      await expect(
        b.start(
          { ...binding, role: 'researcher', variant: 'd2', stage_id: 'launch-research' },
          profile,
        ),
      ).rejects.toMatchObject({ kind: 'policy', message: 'Capability gate disabled this role' });
      expect(b.options.onProcess).not.toHaveBeenCalled();
    },
  );
  it('rejects live effective web configuration before a D2 turn and interrupts a D2 webSearch', async () => {
    const d2 = {
      ...binding,
      role: 'researcher' as const,
      variant: 'd2' as const,
      stage_id: 'launch-research' as const,
    };
    const wrongWeb = backend('wrong-d2-web');
    wrongWeb.options.report = certifiedFixture;
    await expect(wrongWeb.start(d2, profile)).rejects.toMatchObject({
      kind: 'policy',
    });
    const b = backend('normal');
    b.options.report = {
      ...certifiedFixture,
      enabled: { research: false, analysis: true, independent_review: false },
    };
    await expect(b.start({ ...d2, variant: 'd1' }, profile)).rejects.toMatchObject({
      kind: 'policy',
    });
    const a = await b.start(d2, profile);
    try {
      expect((await events(b, a)).at(-1)?.payload).toMatchObject({
        kind: 'policy_violation',
        detail: 'webSearch',
      });
    } finally {
      await b.dispose(a);
    }
  });

  it.each([
    { user_params: [{ param_id: 'price_fen', value: 48763, unit: 'fen', basis: 'estimate' }] },
    {
      user_params: [],
      operating_scope: { pricing_unit: '每组合成样片', deliverable: null, observation_days: null },
    },
  ])(
    'keeps private D2 turns ephemeral and records a fixed policy failure for a forbidden search',
    async (parameters) => {
      const d2 = {
        ...binding,
        role: 'researcher' as const,
        variant: 'd2' as const,
        stage_id: 'launch-research' as const,
      };
      const b = backend('normal');
      b.options.report = certifiedFixture;
      b.options.input = () => ({
        endpoint: 'fixture',
        token: 'fixture',
        workOrder: {
          binding: d2,
          ...parameters,
        },
      });
      const request = vi.spyOn(AppServerClient.prototype, 'request');
      try {
        const attempt = await b.start(d2, profile);
        try {
          expect(
            request.mock.calls.find(([method]) => method === 'thread/start')?.[1],
          ).toMatchObject({ ephemeral: true });
          const last = (await events(b, attempt)).at(-1)?.payload;
          expect(last).toMatchObject({ kind: 'policy_violation' });
          expect(last).not.toHaveProperty('detail');
          expect(JSON.stringify(b.diagnostics)).not.toContain('每组合成样片');
          expect(readFileSync(join(root, 'policy-violation-researcher'), 'utf8')).toBe(
            '该阶段因策略违规停用，请先重新检查能力',
          );
        } finally {
          await b.dispose(attempt);
        }
      } finally {
        request.mockRestore();
      }
    },
  );
  it('stops an unregistered CLI at schema selection', async () => {
    vi.stubEnv('RADAR_FAKE_CLI_VERSION', '0.172.0-preview.1');
    const request = vi.spyOn(AppServerClient.prototype, 'request');
    try {
      const report = await runCapabilityProbe(root, cmd('probe-pass'));
      expect(report.checks[0]).toEqual({
        name: 'schema',
        result: 'fail',
        observation: 'CLI 版本 0.172.0-preview.1 尚未登记协议绑定',
        impact: '需要为该版本生成并审查协议绑定',
      });
      expect(report.pinned_schema_hash).toBeUndefined();
      expect(report.schema_hash).toBeNull();
      expect(report.checks.slice(1).every((c) => c.result === 'not_tested')).toBe(true);
      expect(report.enabled).toEqual({
        research: false,
        analysis: false,
        independent_review: false,
      });
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });
  it('rejects a capability report for the other registered CLI before launch', async () => {
    const b = backend('plain');
    const onProcess = vi.fn();
    b.options.onProcess = onProcess;
    b.options.report = {
      ...certifiedFixture,
      cli_version: version === '0.169.1' ? '0.172.0' : '0.169.1',
    };
    await expect(b.start(binding, profile)).rejects.toMatchObject({
      kind: 'policy',
      message: expect.stringContaining('CLI version differs'),
    });
    expect(onProcess).not.toHaveBeenCalled();
  });
  it.each([
    ['duplicate-radar', 'Effective MCP tools differ'],
    ['scoped-inheritance', 'Inherited MCP isolation unconfirmed'],
    ['auto-reviewer', 'approvals_reviewer'],
    ['tool-reviewer', 'approvals_reviewer'],
  ])('rejects %s before turn/start', async (scenario, message) => {
    const request = vi.spyOn(AppServerClient.prototype, 'request');
    try {
      await expect(backend(scenario!).start(binding, profile)).rejects.toThrow(message);
      expect(request.mock.calls.map(([method]) => method)).not.toContain('turn/start');
    } finally {
      request.mockRestore();
    }
  });
  it('uses the selected notification schema on the wire', async () => {
    const b = backend('version-notice');
    let a: BackendAttempt | undefined;
    try {
      a = await b.start(binding, profile);
      const last = (await events(b, a)).at(-1);
      if (version === '0.169.1') {
        expect(last?.event_type).toBe('TurnCompleted');
        expect(b.diagnostics).toContainEqual({
          action: 'ignored',
          method: 'thread/search/partial',
        });
      } else
        expect(last).toMatchObject({ event_type: 'TurnFailed', payload: { kind: 'protocol' } });
    } finally {
      if (a) await b.dispose(a);
    }
  });
  it('validates recovered agent message display with the selected response schema', () => {
    const validate = (display: object) =>
      protocolFor(version).response('turn/start', {
        turn: {
          id: 't',
          status: 'completed',
          items: [
            { id: 'i', type: 'agentMessage', text: '', moderation: { moderated: true, display } },
          ],
        },
      });
    const old = { action: 'show' };
    const current = { mode: 'show', version: 1, trustedContacts: 'skip' };
    expect(() => validate(version === '0.169.1' ? old : current)).not.toThrow();
    expect(() => validate(version === '0.169.1' ? current : old)).toThrow('Invalid turn/start');
  });
  it('checks scoped, thread-wide and legacy tool calls in every history and event carrier', () => {
    for (const environmentId of [undefined, null, 'registered', 'other']) {
      const item = { type: 'mcpToolCall', server: 'radar', tool: 'read_evidence', environmentId };
      const turn = { items: [item] };
      const thread = { turns: [turn] };
      for (const [method, payload] of [
        ['item/started', { item }],
        ['item/completed', { item }],
        ['turn/start', { turn }],
        ['turn/started', { turn }],
        ['turn/completed', { turn }],
        ['thread/start', { thread }],
        ['thread/read', { thread }],
        ['thread/resume', { thread }],
        ['thread/started', { thread }],
      ] as const) {
        const check = () =>
          guardThreadItems('host', method, payload, undefined, (id) => id === 'registered');
        if (environmentId === 'other') expect(check).toThrow('mcpToolCall');
        else expect(check).not.toThrow();
      }
    }
  });
  it('reports isolation for each same-name registration even with enabled=false', () => {
    const data: Inventory = {
      config: { mcp_servers: { inherited: { enabled: false } } },
      servers: [
        { name: 'inherited', environmentId: 'local', runtimeStatus: 'disabled' },
        { name: 'inherited', environmentId: 'remote', runtimeStatus: 'connected' },
      ],
      hooks: [],
      skills: [],
      profiles: [],
    };
    expect(summarize(data, data).inherited).toEqual([
      { name: 'mcp/inherited@local', blocked: true },
      { name: 'mcp/inherited@remote', blocked: false },
    ]);
    const after = {
      ...data,
      servers: data.servers.map((s) => ({ ...s, runtimeStatus: 'disabled' })),
    };
    expect(summarize(data, after).inherited.every((s) => s.blocked)).toBe(true);
  });
});
