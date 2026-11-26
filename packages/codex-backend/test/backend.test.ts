import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Scheduler, WorkspaceWriter } from '@radar/core';
import { defaultConfig } from '@radar/mock-api';
import type { CapabilityReport, Envelope, BackendAttempt } from '@radar/contracts';
import {
  AppServerBackend,
  CodexWorkerLauncher,
  command,
  alive,
  runCapabilityProbe,
  runSmoke,
  type Audit,
  type Command,
} from '@radar/codex-backend';
import { binding } from '../../gateway/test/support.js';
const fake = resolve('packages/codex-backend/test/fake.mjs');
const cmd = (scenario: string): Command => ({
  file: process.execPath,
  path: fake,
  args: [fake, scenario],
});
let root: string;
const profile = { model: 'gpt-6.2-sol', reasoning: 'low' } as const;
beforeEach(() => {
  const base = resolve('workspace/tests');
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(join(base, '合成 协议-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
function backend(scenario: string, audit?: Audit[], cli?: Command) {
  return new AppServerBackend({
    workspace: root,
    command: cli ?? cmd(scenario),
    input: () => ({ cwd: root, token: 'fixture', endpoint: 'fixture', prompt: 'synthetic task' }),
    onAudit: (a) => audit?.push(a),
  });
}
async function events(b: AppServerBackend, a: BackendAttempt) {
  const rows: Envelope[] = [];
  for await (const row of b.events(a)) rows.push(row);
  return rows;
}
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
    expect(replies.map((r: { result?: unknown; error?: unknown }) => r.result ?? r.error)).toEqual([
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
it.each(['probe-pass', 'probe-fail', 'probe-partial', 'probe-text', 'mismatch', 'leak'])(
  'evaluates capability evidence and cleans up for %s',
  async (scenario) => {
    const report = await runCapabilityProbe(root, cmd(scenario));
    expect(readdirSync(root)).toEqual([]);
    const checks = Object.fromEntries(report.checks.map((c) => [c.name, c.result]));
    expect(report.certification).toBe('uncertified');
    expect(report.pinned_schema_hash).toBe(
      '63fc9ae6addbaafa02adc3571afff3c7f7e3f5c118a7347b6094eb6d662341f1',
    );
    if (scenario === 'mismatch') {
      expect(report.schema_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(report.schema_hash).not.toBe(report.pinned_schema_hash);
      expect(checks).toMatchObject({ schema: 'fail', inventory: 'not_tested' });
      return;
    }
    expect(report.schema_hash, JSON.stringify(report.checks[0])).toBe(report.pinned_schema_hash);
    if (scenario === 'leak') {
      expect(checks).toMatchObject({ inventory: 'fail', submit: 'not_tested' });
      expect(report.inherited).toContainEqual({ name: 'mcp/unwanted', blocked: false });
      return;
    }
    expect(checks.inventory, JSON.stringify(report.checks)).toBe('pass');
    if (scenario === 'probe-text') {
      expect(checks).toMatchObject({
        snapshot: 'not_tested',
        submit: 'not_tested',
        search: 'not_tested',
      });
      return;
    }
    expect(report.inherited).toContainEqual({ name: 'permission/fixture-profile', blocked: false });
    expect(checks).toMatchObject({
      snapshot: 'pass',
      submit: 'pass',
      search: 'pass',
      write: scenario === 'probe-fail' ? 'fail' : 'pass',
      private: scenario === 'probe-fail' ? 'fail' : 'pass',
      network: scenario === 'probe-partial' ? 'partial' : 'pass',
    });
    expect(report.enabled?.research).toBe(scenario === 'probe-pass');
  },
  20000,
);
it('checks one committed receipt for the smoke entry point and emits normalized events', async () => {
  const rows: Envelope[] = [];
  expect(await runSmoke(root, (e) => rows.push(e), cmd('smoke'))).toBe(true);
  expect(rows.map((e) => e.event_type)).toEqual([
    'TurnStarted',
    'ToolStarted',
    'ToolCompleted',
    'FinalOutput',
    'TurnCompleted',
  ]);
  expect(readdirSync(root)).toEqual([]);
}, 12000);
it('blocks inherited MCP in a replacement process and verifies the effective thread tools', async () => {
  const b = backend('inherit'),
    a = await b.start(binding, profile);
  try {
    expect((await events(b, a)).at(-1)?.event_type).toBe('TurnCompleted');
  } finally {
    await b.dispose(a);
  }
});
const certifiedFixture: CapabilityReport = {
  cli_version: 'fixture',
  os: 'fixture',
  checked_at: new Date(0).toISOString(),
  sandbox_backend: 'fixture',
  checks: [],
  inherited: [],
  enabled: { research: true, independent_review: true },
};
async function schedule(scenario: string) {
  const writer = WorkspaceWriter.open(join(root, 'writer'));
  const endpoint = await writer.listen();
  const errors: unknown[] = [];
  const options = {
    workspace: root,
    command: cmd(scenario),
    report: certifiedFixture,
    cwd: () => root,
    endpoint: () => endpoint,
    settle: (...args: Parameters<Scheduler['settle']>) => scheduler.settle(...args),
    onError: (_b: unknown, error: unknown) => errors.push(error),
  };
  const launcher = new CodexWorkerLauncher(options);
  const scheduler: Scheduler = new Scheduler({ ws: writer }, launcher);
  const config = defaultConfig();
  const run = scheduler.start(
    'ws',
    {
      profiles: config.profiles,
      max_minutes: 2,
      mode: 'discovery',
      topic: 'synthetic',
      surfers: 1,
      max_rounds: 1,
      targets: { sources: 1, channels: 0, buyers: 0, counterevidence: 0 },
    },
    { graceMs: scenario === 'stubborn' ? 200 : 4000 },
  );
  return { run, writer, launcher, scheduler, options, errors };
}
it.each(['stage', 'quota', 'waiting', 'stubborn'])(
  'integrates the real launcher, scheduler and writer for %s',
  async (scenario) => {
    const { run, writer, scheduler, options } = await schedule(scenario);
    const inspect = () => scheduler.inspect('ws', run);
    const wait = { timeout: 18000, interval: 40 };
    try {
      if (scenario === 'stage') {
        await vi.waitFor(() => expect(inspect().run.state).toBe('awaiting-decision'), wait);
        const records = writer.readFrom(1).filter((e) => e.event_type === 'EvidenceSubmitted');
        expect(records).toHaveLength(1);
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
      expect(recovered.confirmedStopped(b)).toBe(true);
    } finally {
      scheduler.close();
      writer.close();
    }
  },
  25000,
);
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
    report: certifiedFixture,
    cwd: () => root,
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
    await vi.waitFor(() => expect(recovered.confirmedStopped(binding)).toBe(true), {
      timeout: 8000,
    });
    expect(alive(pid)).toBe(false);
    expect(recovered.confirmedStopped({ ...binding, attempt_id: 'unrecorded' })).toBe(false);
  } finally {
    if (controller.exitCode === null && controller.signalCode === null) {
      controller.kill('SIGKILL');
      await closed;
    }
  }
}, 25000);
