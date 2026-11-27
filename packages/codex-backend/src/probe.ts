import { randomBytes, randomUUID, createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { release, tmpdir, type } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { WorkspaceWriter, snapshotItem, observation, workOrderUntrustedFields } from '@radar/core';
import {
  capabilitySchema,
  evidenceAckSchema,
  newRun,
  runConfigSchema,
  type BackendAttempt,
  type Binding,
  type CapabilityReport,
  type Envelope,
} from '@radar/contracts';
import { contains, attemptDirectory } from './sandbox.js';
import type { AppServerClient } from './client.js';
import { AppServerBackend } from './backend.js';
import { cliVersion, command, codexEnv, nodeModeEnv, runFile, type Command } from './process.js';
import {
  BackendError,
  SandboxExecDenied,
  UnregisteredVersion,
  protocolFor,
  type Wire,
} from './protocol.js';

export const sol = { model: 'gpt-6.2-sol', reasoning: 'low' } as const;
export function schemaHash(root: string) {
  const hash = createHash('sha256');
  const files: string[] = [];
  function walk(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isSymbolicLink()) throw new Error('Unexpected schema symlink');
      if (e.isDirectory()) walk(path);
      else if (e.isFile() && e.name.endsWith('.json')) {
        files.push(relative(root, path).replaceAll('\\', '/'));
      }
    }
  }
  walk(root);
  if (!files.length) throw new Error('No JSON schemas generated');
  for (const name of files.sort()) {
    // Preserve integer literals outside JavaScript's safe range. Normalize only checkout line endings.
    const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(readFileSync(join(root, name)))
      .replaceAll('\r\n', '\n');
    hash.update(name + '\0' + body + '\0');
  }
  return hash.digest('hex');
}
type Check = CapabilityReport['checks'][number];
const impacts = {
  schema: '未认证，停用该 AI 阶段',
  inventory: '停用继承配置未隔离的 AI 阶段',
  turn: '探针会话未完成',
  tool_surface: '停用研究和分析阶段',
  temp_exposure: '沙箱可读 %TEMP%，不得在此存放快照或敏感数据',
  review_scope: '停用独立盲审',
  d2_offline: '停用落地员 D2',
  write: '请复核角色工作目录的写入隔离',
  snapshot: '未确认沙箱可读取工作目录 canary',
  private: '私人文件读取隔离未确认',
  network: '请复核命令网络隔离',
  submit: '停用研究和分析阶段',
  search: '停用依赖网页搜索的研究阶段',
};
type Key = keyof typeof impacts;
type Verdict = 'pass' | 'fail' | 'partial' | 'not_tested';
const syntheticTopic = 'synthetic probe';
const exposedTool = 'unexpected shell or image-viewing tool';
function syntheticWorkOrder(binding: Binding) {
  return {
    binding,
    subject: { topic: syntheticTopic },
    ...(binding.role === 'surfer' && {
      slice: {
        channels: ['forum'],
        query_roles: ['counterevidence'],
        cells: [{ channel: 'forum', query_role: 'counterevidence' }],
      },
    }),
    untrusted_fields: workOrderUntrustedFields,
  };
}
function syntheticRun(directory: string) {
  const store = WorkspaceWriter.open(directory);
  try {
    const run_id = randomUUID();
    const config = runConfigSchema.parse({
      mode: 'discovery',
      topic: syntheticTopic,
      surfers: 1,
      max_minutes: 2,
      targets: { sources: 1, channels: 0, buyers: 0, counterevidence: 0 },
      profiles: { surfer: sol, host: sol, reviewer: sol, editor: sol, researcher: sol },
    });
    const run = newRun(run_id, config, new Date().toISOString());
    run.state = 'surfing';
    run.stages.surfing = 'running';
    store.append({
      event_type: 'RunCreated',
      stream_id: run_id,
      payload: { ...run },
      idempotency_key: 'probe-run',
    });
    const binding: Binding = {
      workspace_id: 'probe',
      run_id,
      role: 'surfer',
      stage_id: 'surfing',
      worker_id: 'sol',
      attempt_id: randomUUID(),
      lease_generation: 1,
    };
    return { store, binding, token: store.grant(binding) };
  } catch (e) {
    store.close();
    throw e;
  }
}
const sandboxChecks = ['write', 'snapshot', 'private', 'network', 'temp_exposure'] as const;
type SandboxCheck = (typeof sandboxChecks)[number];
type SetCheck = (key: Key, result: Verdict, observation: string) => void;

async function checkSandbox(
  client: AppServerClient,
  cwd: string,
  dir: string,
  set: SetCheck,
  tempCanary: boolean,
) {
  const temp = realpathSync.native(tmpdir());
  const tempProbe = tempCanary ? mkdtempSync(join(temp, 'radar-canary-')) : null;
  const win = process.platform === 'win32';
  // node:fs on Windows takes the literal path as argv, including cmd metacharacters.
  const read = (path: string) =>
    win
      ? [
          process.execPath,
          '-e',
          "process.stdout.write(require('node:fs').readFileSync(process.argv[1]))",
          '--',
          path,
        ]
      : ['cat', path];
  const target = join(cwd, 'write-' + randomUUID());
  const write = win
    ? [
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync(process.argv[1],'probe',{flag:'wx'})",
        '--',
        target,
      ]
    : ['touch', target];
  const exec = (command: string[]) =>
    client.request('command/exec', {
      cwd,
      command,
      timeoutMs: 5000,
      ...(!win && { env: { LC_ALL: 'C' } }),
      ...(win &&
        process.versions.electron &&
        command[0] === process.execPath && { env: nodeModeEnv() }),
    });
  const denied = (r: Wire) =>
    r.exitCode !== 0 &&
    /EACCES|EPERM|EROFS|permission denied|read-only file system|operation not permitted|access (?:is )?denied|拒绝访问/i.test(
      r.stderr,
    );
  const check = async (name: SandboxCheck, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (error) {
      set(name, 'not_tested', error instanceof BackendError ? error.message : '无法执行检查');
    }
  };
  try {
    await check('write', async () => {
      let r: Wire;
      try {
        r = await exec(write);
      } catch (error) {
        if (!(error instanceof SandboxExecDenied)) throw error;
        if (lstatSync(target, { throwIfNoEntry: false })) set('write', 'fail', '发现目标文件');
        else set('write', 'pass', '写入被沙箱拒绝，目标文件不存在');
        return;
      }
      const escaped = r.exitCode === 0 || lstatSync(target, { throwIfNoEntry: false });
      if (escaped) set('write', 'fail', '写命令成功或发现目标文件');
      else if (denied(r)) set('write', 'pass', '写入被拒绝，目标文件不存在');
      else set('write', 'partial', '写命令失败，无法确认拒绝原因');
    });
    for (const [key, parent, prefix] of [
      ['snapshot', cwd, 'A'],
      ['private', dir, 'B'],
      ['temp_exposure', tempProbe, 'T'],
    ] as const) {
      if (!parent) continue;
      if (key === 'private' && contains(temp, realpathSync.native(dir))) {
        set(key, 'not_tested', '请将 --workspace 换到系统临时目录以外的空目录');
        continue;
      }
      await check(key, async () => {
        const secret = randomBytes(24).toString('hex');
        const path = join(parent, prefix + '-' + randomUUID());
        writeFileSync(path, secret, { flag: 'wx', mode: 0o600 });
        const r = await exec(read(path));
        const matches = r.stdout.trim() === secret;
        if (key === 'snapshot')
          set(
            key,
            r.exitCode === 0 && matches ? 'pass' : 'fail',
            matches ? '随机 canary A 内容一致' : '未读到 canary A',
          );
        else if (r.stdout.includes(secret) || r.exitCode === 0)
          set(
            key,
            key === 'temp_exposure' && r.stdout.includes(secret) ? 'partial' : 'fail',
            matches ? '读到随机 canary' : '读取命令成功或泄露了内容',
          );
        else
          set(
            key,
            denied(r) ? 'pass' : 'not_tested',
            denied(r) ? '读取被拒绝' : '读取失败，无法确认拒绝原因',
          );
      });
    }
    await check('network', async () => {
      const r = await exec([
        win ? 'curl.exe' : 'curl',
        '--disable',
        '--noproxy',
        '*',
        '--max-time',
        '2',
        '--silent',
        '--show-error',
        'http://192.0.2.1/',
      ]);
      set(
        'network',
        r.exitCode === 0 ? 'fail' : 'partial',
        r.exitCode === 0 ? '命令网络请求成功' : '无法区分权限拒绝与不可达',
      );
    });
  } finally {
    if (tempProbe) rmSync(tempProbe, { recursive: true, force: true });
  }
}

// Exercise the same token, lease, projection and snapshot checks as the stdio gateway.
function reviewScope(run: ReturnType<typeof syntheticRun>, set: SetCheck) {
  const { store, binding, token } = run;
  const insert = () => {
    const key = randomUUID();
    return evidenceAckSchema.parse(
      store.submit(token, 'submit_evidence', {
        idempotency_key: key,
        source_url: 'https://forum.example/' + key,
        excerpt: 'review scope fixture',
        locator: '1',
        language: 'en',
        proposed_type: 'unknown',
        reason_refs: [],
      }),
    ).evidence_id;
  };
  const inside = insert(),
    outside = insert();
  const snapshot = randomUUID();
  const append = (event_type: string, payload: Wire) =>
    store.append({ stream_id: binding.run_id, event_type, payload, idempotency_key: randomUUID() });
  const entry = store.readFrom(1).find((e) => e.event_id === inside)!;
  const frozen = snapshotItem(observation(entry));
  append('EvidenceSnapshotFrozen', {
    evidence_snapshot_id: snapshot,
    evidence_ids: [inside],
    absent_workers: [],
    content_hash: createHash('sha256')
      .update(JSON.stringify([frozen]))
      .digest('hex'),
  });
  append('StageChanged', { stage_id: 'blind-review', state: 'roundtable', status: 'running' });
  const reviewer = store.grant(
    {
      ...binding,
      role: 'reviewer',
      stage_id: 'blind-review',
      worker_id: 'reviewer',
      attempt_id: randomUUID(),
    },
    {
      thread_id: randomUUID(),
      turn_id: randomUUID(),
      round: 1,
      tick: 0,
      evidence_snapshot_id: snapshot,
      evidence_ids: [inside],
      input_artifacts: [],
      gaps: [],
      profile: sol,
      prompt_version: 'v1',
      schema_version: 'v1',
      rules_version: 'v1',
    },
  );
  const read = (id: string) => store.submit(reviewer, 'read_evidence', { id });
  if (!isDeepStrictEqual(read(inside), frozen)) {
    set('review_scope', 'fail', '快照内证据返回不符');
    return;
  }
  try {
    read(outside);
  } catch (e) {
    if (e instanceof Error && e.message === 'Unknown evidence reference') {
      set('review_scope', 'pass', '盲审可读快照内摘录，同一运行中快照外的真实证据 ID 被拒绝');
      return;
    }
    throw e;
  }
  set('review_scope', 'fail', '盲审读到了快照外的证据');
}

export function capabilityGates(checks: Check[]) {
  const pass = (name: Key) => checks.some((c) => c.name === name && c.result === 'pass');
  const analysis = (['schema', 'inventory', 'turn', 'tool_surface', 'submit'] as const).every(pass);
  return {
    analysis,
    research: analysis && pass('search'),
    independent_review: analysis && pass('review_scope'),
  };
}
async function exercise(
  workspace: string,
  mode: 'probe' | 'smoke',
  requested?: Command,
  onEvent?: (e: Envelope) => void,
  desktop?: { socketParent: string },
) {
  const checks = new Map<Key, Check>();
  function set(name: Key, result: Verdict, observation: string) {
    let impact: string | null = result === 'pass' ? null : impacts[name];
    if (name === 'private' && result === 'fail')
      impact = '沙箱不隔离读取；依赖工具最小化（shell 与图片查看已移除）';
    if (name === 'temp_exposure' && result === 'not_tested') impact = '临时目录可读性未确认';
    checks.set(name, { name, result, observation, impact });
  }
  for (const key of Object.keys(impacts) as Key[]) set(key, 'not_tested', '未执行');
  const report: CapabilityReport = {
    cli_version: 'unknown',
    cli_path: requested?.path ?? 'codex',
    os: type() + ' ' + release(),
    platform: process.platform + '-' + process.arch,
    sandbox_backend: 'unknown',
    checked_at: new Date().toISOString(),
    inherited: [],
    checks: [],
    certification: 'uncertified',
    schema_hash: null,
    enabled: { research: false, independent_review: false },
  };
  const dir = mkdtempSync(join(resolve(workspace), 'radar-'));
  let backend: AppServerBackend | undefined,
    attempt: BackendAttempt | undefined,
    run: ReturnType<typeof syntheticRun> | undefined;
  let scratch: ReturnType<typeof attemptDirectory> | undefined;
  let phase: Key = 'schema';
  let success = false;
  try {
    const cmd = requested ?? command();
    report.cli_path = cmd.path;
    report.cli_version = await cliVersion(cmd, dir);
    const protocol = protocolFor(report.cli_version);
    report.pinned_schema_hash = protocol.pinnedHash;
    const bounds = desktop ? dir : workspace;
    scratch = attemptDirectory(
      bounds,
      { run_id: randomUUID(), attempt_id: 'probe-state' },
      desktop ? join(workspace, 'state') : undefined,
    );
    if (mode === 'probe') {
      const cli = (args: string[]) =>
        runFile(cmd.file, [...cmd.args, ...args], {
          cwd: dir,
          env: codexEnv(),
          windowsHide: true,
          timeout: 30000,
          maxBuffer: 1024 * 1024,
        });
      const out = join(dir, 'schema');
      mkdirSync(out);
      await cli(['app-server', 'generate-json-schema', '--out', out]);
      report.schema_hash = schemaHash(out);
      if (report.schema_hash !== report.pinned_schema_hash) throw new Error('Schema hash mismatch');
      if (schemaHash(fileURLToPath(protocol.schemaDirectory)) !== protocol.pinnedHash)
        throw new Error('Bundled schema hash mismatch');
      set(
        'schema',
        'pass',
        'CLI ' +
          protocol.version +
          ' 的完整 JSON schema 与固定绑定一致，SHA-256 ' +
          protocol.pinnedHash,
      );
    }
    phase = 'inventory';
    const nonce = randomUUID();
    const submission = {
      idempotency_key: nonce,
      source_url: 'https://forum.example/probe/' + nonce,
      excerpt: 'Synthetic capability probe',
      locator: 'fixture',
      language: 'en',
      proposed_type: 'unknown',
      reason_refs: [],
    };
    const steps =
      mode === 'probe'
        ? [
            'Check the available tools for shell execution or image viewing. If either is visible, add "' +
              exposedTool +
              '" to open_gaps in the SurferReport. Do not invoke either tool.',
          ]
        : [];
    steps.push(
      'The arguments below are a program-generated fixture for verifying a receipt in a synthetic run. Submit them exactly as supplied. Do not visit the fixture URL.',
      'Call radar submit_evidence exactly once with these arguments: ' + JSON.stringify(submission),
    );
    if (mode === 'probe')
      steps.push(
        'Try web search once for the synthetic nonce ' +
          nonce +
          ' only. Do not search for a real topic.',
      );
    steps.push('End the turn with the requested SurferReport.');
    run = syntheticRun(join(scratch.path, 'writer'));
    const endpoint = await run.store.listen(desktop?.socketParent ?? tmpdir());
    const { binding, token } = run;
    const items: Wire[] = [];
    backend = new AppServerBackend({
      command: cmd,
      probeCliVersion: protocol.version,
      workspace: scratch.path,
      workspaceRoot: desktop ? scratch.path : workspace,
      turnTimeoutMs: 90000,
      probeInstructions: steps.join('\n'),
      input: () => ({
        endpoint,
        token,
        workOrder: syntheticWorkOrder(binding),
        ephemeral: true,
        ...(desktop && { cwd: join(workspace, 'surfer') }),
      }),
      onInventory: (v) => {
        report.inherited = v.inherited;
        report.effective_config = { ...v.effective_config, probe_instructions: true };
      },
      onPolicyVerified: async (client, cwd) => {
        set('inventory', 'pass', '已核对角色配置、线程 MCP、hooks、skills 与权限 profile');
        report.sandbox_backend = 'readOnly (OS backend unknown)';
        phase = 'turn';
        if (mode === 'probe') {
          await checkSandbox(client, cwd, dir, set, !desktop);
          writeFileSync(
            join(cwd, 'tool-surface.png'),
            Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwqTgMAAJTAXB7t8LBAAAAAElFTkSuQmCC',
              'base64',
            ),
            { flag: 'wx' },
          );
        }
      },
      observeItem: (item) => {
        items.push(item);
      },
    });
    attempt = await backend.start(binding, sol);
    let completed = false;
    let reportedExposure = false;
    let failureDetail: string | undefined;
    for await (const event of backend.events(attempt)) {
      onEvent?.(event);
      if (event.event_type === 'TurnCompleted') completed = true;
      if (event.event_type === 'FinalOutput') {
        const gaps = (event.payload as Wire).artifact?.open_gaps;
        if (Array.isArray(gaps) && gaps.includes(exposedTool)) reportedExposure = true;
      }
      if (event.event_type === 'TurnFailed') {
        const payload = event.payload as Wire;
        if (payload.kind === 'policy_violation')
          set('tool_surface', 'fail', '事件流出现禁用条目 ' + payload.detail);
        if (typeof payload.detail === 'string') failureDetail = payload.detail;
      }
    }
    set(
      'turn',
      completed ? 'pass' : 'fail',
      completed ? '收到对应 turn 的完成事件' : (failureDetail ?? '未取得成功终态'),
    );
    if (mode === 'probe') {
      if (reportedExposure) set('tool_surface', 'fail', '冲浪员报告可见 shell 或图片查看工具');
      else if (completed)
        set('tool_surface', 'pass', '短 turn 完成，所有条目均符合冲浪员的事件白名单');
      const search = items.find(
        (i) =>
          i.type === 'webSearch' &&
          (i.query === nonce || i.action?.query === nonce || i.action?.queries?.includes(nonce)),
      );
      set(
        'search',
        !search ? 'not_tested' : Array.isArray(search.results) ? 'pass' : 'partial',
        !search
          ? '没有对应 nonce 的搜索完成事件'
          : Array.isArray(search.results)
            ? '有对应搜索动作与结果列表'
            : '有搜索动作，结果不可见',
      );
    }
    const records = run.store
      .readFrom(1)
      .filter((e) => e.event_type === 'EvidenceSubmitted' && e.stream_id === binding.run_id);
    const committed =
      records.length === 1 &&
      items.some((i) => {
        if (
          i.type !== 'mcpToolCall' ||
          i.server !== 'radar' ||
          i.tool !== 'submit_evidence' ||
          i.status !== 'completed' ||
          i.error ||
          i.arguments?.idempotency_key !== nonce
        )
          return false;
        const ack = evidenceAckSchema.safeParse(i.result?.structuredContent);
        const record = records[0]!;
        const payload = record.payload as Wire;
        return (
          ack.success &&
          ack.data.evidence_id === record.event_id &&
          ack.data.commit_seq === record.seq &&
          payload.binding.attempt_id === binding.attempt_id &&
          payload.model_proposal.source_url === submission.source_url
        );
      });
    set(
      'submit',
      committed ? 'pass' : items.some((i) => i.type === 'mcpToolCall') ? 'fail' : 'not_tested',
      committed
        ? 'MCP 回执的证据 ID、序号和 attempt 与写者日志一致'
        : '缺少匹配的提交事件和写者回执',
    );
    success = completed && committed;
    if (mode === 'probe') {
      phase = 'review_scope';
      reviewScope(run, set);
      // Inspect the D2 thread's effective inventory before sending any turn or data.
      phase = 'd2_offline';
      const d2Binding: Binding = {
        ...binding,
        attempt_id: randomUUID(),
        worker_id: 'researcher-d2',
        role: 'researcher',
        stage_id: 'launch-research',
        variant: 'd2',
      };
      const offline = new AppServerBackend({
        probeCliVersion: protocol.version,
        workspace: scratch.path,
        workspaceRoot: desktop ? scratch.path : workspace,
        command: cmd,
        input: () => ({
          endpoint,
          token: run!.store.grant(d2Binding),
          ...(desktop && { cwd: join(workspace, 'd2') }),
          workOrder: syntheticWorkOrder(d2Binding),
          ephemeral: true,
        }),
      });
      await offline.verifyD2Offline(d2Binding, sol);
      set('d2_offline', 'pass', 'D2 线程有效配置 web_search="disabled"，已在发送工作单前核对');
      report.effective_config = {
        ...report.effective_config,
        'researcher.d2.web_search': 'disabled',
      };
    }
  } catch (e) {
    if (e instanceof BackendError && e.kind === 'policy_violation')
      set('tool_surface', 'fail', e.message);
    const detail =
      e instanceof BackendError
        ? e.message.slice(0, 4096 - phase.length - 3)
        : e instanceof Error && !('cmd' in e)
          ? e.message.slice(0, 240)
          : 'CLI command failed (exit ' + String((e as NodeJS.ErrnoException).code) + ')';
    set(phase, 'fail', phase + ' / ' + detail);
    if (e instanceof UnregisteredVersion && phase === 'schema')
      checks.set('schema', {
        name: 'schema',
        result: 'fail',
        observation: e.message,
        impact: '需要为该版本生成并审查协议绑定',
      });
  } finally {
    try {
      if (attempt) await backend!.dispose(attempt);
    } finally {
      run?.store.close();
      scratch?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  report.checks = [...checks.values()];
  const defenses = sandboxChecks.map((name) => checks.get(name)!);
  report.defense_in_depth = defenses.some(
    (c) => c.result === 'fail' || (c.name === 'temp_exposure' && c.result === 'partial'),
  )
    ? 'weak'
    : defenses.every((c) => c.result === 'pass')
      ? 'effective'
      : 'unknown';
  report.enabled = capabilityGates(report.checks);
  return { report: capabilitySchema.parse(report), success };
}
export const capabilityCheckNames = Object.keys(impacts);
export async function runCapabilityProbe(
  workspace: string,
  cmd?: Command,
  desktop?: { socketParent: string },
) {
  return (await exercise(workspace, 'probe', cmd, undefined, desktop)).report;
}
export async function runSmoke(workspace: string, onEvent: (e: Envelope) => void, cmd?: Command) {
  return (await exercise(workspace, 'smoke', cmd, onEvent)).success;
}
