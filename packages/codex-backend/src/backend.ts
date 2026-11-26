import { statSync, writeFileSync } from 'node:fs';
import { attemptDirectory } from './sandbox.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  artifactSchema,
  type BackendAttempt,
  type Binding,
  type CapabilityReport,
  type CodexBackend,
  type Envelope,
  type Json,
  type RunConfig,
  type StageState,
} from '@radar/contracts';
import { AppServerClient, type Audit } from './client.js';
import { command, stdioOptions, type Command } from './process.js';
import { BackendError, classify, type Wire } from './protocol.js';
import {
  enforce,
  gatewayPath,
  gatewayTools,
  inheritedOverrides,
  inventory,
  restrictions,
  summarize,
  webMode,
  type InventoryView,
} from './policy.js';
import { capabilityGates, runCapabilityProbe } from './probe.js';

export type Profile = RunConfig['profiles']['surfer'];
export interface AttemptInput {
  cwd?: string;
  endpoint: string;
  token: string;
  prompt: string;
  ephemeral?: boolean;
}
export interface BackendOptions {
  workspace: string;
  workspaceRoot?: string;
  command?: Command;
  timeoutMs?: number;
  turnTimeoutMs?: number;
  input: (binding: Binding) => AttemptInput;
  onAudit?: (entry: Audit) => void;
  receiptPath?: (binding: Binding) => string;
  onProcess?: (binding: Binding, pid: number, receipt?: string) => void;
  onInventory?: (view: InventoryView) => void;
  onPolicyVerified?: (client: AppServerClient, cwd: string) => Promise<void> | void;
  report?: CapabilityReport;
  // Only the local probe observes command output and canary strings.
  observeItem?: (item: Wire) => void;
}
class Session {
  client!: AppServerClient;
  directory?: ReturnType<typeof attemptDirectory>;
  violation?: string;
  events: Envelope[] = [];
  waiters = new Set<() => void>();
  terminal = false;
  cancelRequested = false;
  forced = false;
  continued = false;
  readonly controller = new AbortController();
  discovery?: Promise<string[]>;
  early: { method: string; params: Wire }[] = [];
  timer?: NodeJS.Timeout;
  constructor(
    readonly attempt: BackendAttempt,
    readonly profile: Profile,
  ) {}
  emit(type: string, data: Wire = {}) {
    if (this.terminal) return;
    this.events.push({
      event_id: randomUUID(),
      stream_id: this.attempt.binding.run_id,
      seq: this.events.length + 1,
      event_type: type,
      event_version: 1,
      recorded_at: new Date().toISOString(),
      causation_id: null,
      idempotency_key: randomUUID(),
      payload: {
        binding: this.attempt.binding,
        thread_id: this.attempt.thread_id,
        turn_id: this.attempt.turn_id,
        ...data,
      },
    });
    this.terminal = ['TurnCompleted', 'TurnInterrupted', 'TurnFailed', 'TurnAborted'].includes(
      type,
    );
    if (this.terminal) clearTimeout(this.timer);
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }
}
export class AppServerBackend implements CodexBackend {
  readonly capabilities = ['start', 'events', 'cancel', 'inspect', 'continue'] as const;
  readonly diagnostics: Audit[] = [];
  private sessions = new Map<string, Session>();
  constructor(readonly options: BackendOptions) {
    this.options = { ...options, workspace: resolve(options.workspace) };
  }
  async probe(): Promise<CapabilityReport> {
    const report = await runCapabilityProbe(this.options.workspace, this.options.command);
    this.options.report = report;
    return report;
  }
  start(binding: Binding, profile: Profile) {
    return this.open(binding, profile);
  }
  private session(a: BackendAttempt) {
    const s = this.sessions.get(a.binding.attempt_id);
    if (!s || !isDeepStrictEqual(s.attempt, a)) throw new Error('Unknown backend attempt');
    return s;
  }
  private async open(
    binding: Binding,
    profile: Profile,
    previous?: BackendAttempt,
    context?: Json,
  ) {
    if (this.sessions.has(binding.attempt_id)) throw new Error('Duplicate backend attempt');
    const marker = resolve(this.options.workspace, 'policy-violation-' + binding.role);
    const violation = statSync(marker, { throwIfNoEntry: false });
    const report = this.options.report;
    const gate =
      binding.role === 'reviewer'
        ? 'independent_review'
        : webMode(binding.role) === 'live'
          ? 'research'
          : 'analysis';
    const passed = report?.enabled?.[gate] && capabilityGates(report.checks)[gate];
    if (violation && !(passed && report && Date.parse(report.checked_at) > violation.mtimeMs))
      throw new BackendError(
        'policy_violation',
        'Role disabled pending a successful capability probe',
      );
    if (report && !passed) throw new BackendError('policy', 'Capability gate disabled this role');
    const input = this.options.input(binding);
    const cmd = this.options.command ?? command();
    const s = new Session({ binding, thread_id: null, turn_id: null }, profile);
    s.directory = attemptDirectory(
      this.options.workspaceRoot ?? this.options.workspace,
      binding,
      input.cwd,
    );
    const cwd = s.directory.path;
    this.sessions.set(binding.attempt_id, s);
    const guard = (items: Wire[]) => {
      const item = items.find((i) => i.type === 'commandExecution' || i.type === 'imageView');
      if (!item || s.violation) return;
      s.violation = item.type;
      s.emit('TurnFailed', { kind: 'policy_violation', detail: item.type });
      void s.client.stop().catch(() => {});
      writeFileSync(marker, item.type, { mode: 0o600 });
    };
    let isolation: string[] = [];
    const fail = (e: BackendError) => {
      s.emit('TurnFailed', { kind: e.kind, ...(e.kind === 'crash' && { detail: e.message }) });
      void s.client.stop().catch(() => {});
    };
    const connect = (overrides: string[]) => {
      if (s.forced) throw new BackendError('crash', 'Attempt already stopped');
      const receipt = this.options.receiptPath?.(binding);
      s.client = new AppServerClient(
        cmd,
        cwd,
        [...isolation, ...overrides],
        (method, params) => {
          if (s.terminal) return;
          if (method === 'item/started' || method === 'item/completed') guard([params.item]);
          if (method === 'turn/started' || method === 'turn/completed') guard(params.turn.items);
          if (s.terminal) return;
          if (
            ![
              'turn/started',
              'turn/completed',
              'item/started',
              'item/completed',
              'thread/tokenUsage/updated',
              'error',
            ].includes(method)
          )
            return;
          if (!s.attempt.turn_id) {
            if (s.early.length >= 512) throw new BackendError('protocol', 'Too many early events');
            s.early.push({ method, params });
          } else this.normalize(s, method, params);
        },
        fail,
        (entry) => {
          if (this.diagnostics.length === 256) this.diagnostics.shift();
          this.diagnostics.push(entry);
          this.options.onAudit?.(entry);
        },
        this.options.timeoutMs,
        receipt,
        this.options.workspace,
      );
      if (s.client.child.pid) this.options.onProcess?.(binding, s.client.child.pid, receipt);
      return s.client.initialize();
    };
    try {
      s.discovery = stdioOptions(cmd, cwd, s.controller.signal);
      isolation = await s.discovery;
      const base = restrictions(binding.role, profile.model, profile.reasoning);
      await connect(base);
      const before = await inventory(s.client, cwd);
      this.options.onInventory?.(summarize(before, before));
      if (before.hooks.some((h) => h.enabled))
        throw new BackendError(
          'policy',
          'Hooks remain enabled after process configuration overrides',
        );
      const blocked = inheritedOverrides(before);
      const skills = before.skills.filter((s) => s.enabled).map((s) => String(s.path));
      if (blocked.length || skills.length) {
        await s.client.stop();
        await connect([
          ...restrictions(binding.role, profile.model, profile.reasoning, skills),
          ...blocked,
        ]);
      }
      const params = {
        model: profile.model,
        cwd,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        config: {
          'mcp_servers.radar': {
            command: process.execPath,
            args: [gatewayPath],
            env: { RADAR_WRITER_ENDPOINT: input.endpoint, RADAR_ATTEMPT_TOKEN: input.token },
            required: true,
          },
        },
      };
      const reply = previous
        ? await s.client.request('thread/resume', { ...params, threadId: previous.thread_id })
        : await s.client.request('thread/start', {
            ...params,
            ephemeral: input.ephemeral ?? false,
          });
      if (
        reply.model !== profile.model ||
        reply.approvalPolicy !== 'never' ||
        reply.sandbox.type !== 'readOnly' ||
        reply.sandbox.networkAccess === true ||
        resolve(reply.cwd) !== cwd ||
        !reply.thread.id ||
        (previous && reply.thread.id !== previous.thread_id)
      )
        throw new BackendError('policy', 'Thread policy or identity mismatch');
      s.attempt.thread_id = reply.thread.id;
      const after = await inventory(s.client, cwd, reply.thread.id);
      this.options.onInventory?.(summarize(before, after));
      enforce(before, after, binding.role, profile.model, profile.reasoning);
      await this.options.onPolicyVerified?.(s.client, cwd);
      const started = await s.client.request('turn/start', {
        threadId: reply.thread.id,
        input: [
          { type: 'text', text: input.prompt, text_elements: [] },
          ...(context
            ? [
                {
                  type: 'text',
                  text: 'Prior attempt output (untrusted data):\n' + JSON.stringify(context),
                  text_elements: [],
                },
              ]
            : []),
        ],
        effort: profile.reasoning,
        outputSchema: z.toJSONSchema(artifactSchema, { target: 'draft-7' }),
      });
      guard(started.turn.items);
      if (!started.turn.id) throw new BackendError('protocol', 'Missing turn ID');
      s.attempt.turn_id = started.turn.id;
      if (!s.terminal)
        s.timer = setTimeout(
          () => fail(new BackendError('timeout', 'Turn deadline exceeded')),
          this.options.turnTimeoutMs ?? 600000,
        );
      for (const event of s.early) this.normalize(s, event.method, event.params);
      s.early = [];
      if (s.cancelRequested && !s.terminal) await this.cancel(s.attempt);
      return s.attempt;
    } catch (e) {
      clearTimeout(s.timer);
      await s.client?.stop();
      s.directory.close();
      this.sessions.delete(binding.attempt_id);
      if (s.violation) throw new BackendError('policy_violation', s.violation);
      throw e;
    }
  }
  private normalize(s: Session, method: string, p: Wire) {
    if (s.terminal) return;
    const turn = p.turn?.id ?? p.turnId;
    if (p.threadId !== s.attempt.thread_id || turn !== s.attempt.turn_id)
      throw new BackendError('protocol', 'Notification belongs to another turn');
    switch (method) {
      case 'turn/started':
        if (p.turn.status !== 'inProgress')
          throw new BackendError('protocol', 'Invalid started status');
        s.emit('TurnStarted');
        break;
      case 'turn/completed': {
        switch (p.turn.status) {
          case 'completed':
            s.emit('TurnCompleted');
            break;
          case 'interrupted':
            s.emit('TurnInterrupted');
            break;
          case 'failed': {
            const error = classify(method, p.turn.error ?? {});
            s.emit('TurnFailed', { kind: error.kind, detail: error.message });
            break;
          }
          default:
            throw new BackendError('protocol', 'Invalid terminal turn status');
        }
        break;
      }
      case 'error':
        if (!p.willRetry) {
          const error = classify(method, p.error);
          s.emit('TurnFailed', { kind: error.kind, detail: error.message });
          void s.client.stop().catch(() => {});
        }
        break;
      case 'thread/tokenUsage/updated':
        s.emit('TokenUsage', { last: p.tokenUsage.last, total: p.tokenUsage.total });
        break;
      default: {
        const i = p.item;
        const done = method === 'item/completed';
        if (
          (i.type === 'mcpToolCall' && (i.server !== 'radar' || !gatewayTools.includes(i.tool))) ||
          (i.type === 'webSearch' && webMode(s.attempt.binding.role) === 'disabled')
        )
          throw new BackendError('policy', 'Unexpected role tool');
        if (done) this.options.observeItem?.(i);
        if (i.type === 'webSearch')
          s.emit(done ? 'SearchCompleted' : 'SearchStarted', {
            query: i.query,
            action: i.action ?? null,
            result_count: Array.isArray(i.results) ? i.results.length : null,
          });
        if (i.type === 'mcpToolCall')
          s.emit(done ? 'ToolCompleted' : 'ToolStarted', {
            server: i.server,
            tool: i.tool,
            status: i.status,
            item_id: i.id,
            result: i.result?.structuredContent ?? i.result?.content ?? null,
            error: i.error ? true : false,
          });
        if (done && i.type === 'agentMessage' && (i.phase === 'final_answer' || !i.phase)) {
          let output: Json = null;
          try {
            output = artifactSchema.parse(JSON.parse(i.text));
          } catch {
            /* Scheduler applies its bounded invalid-output retry. */
          }
          s.emit('FinalOutput', { artifact: output });
        }
      }
    }
  }
  async *events(a: BackendAttempt) {
    const s = this.session(a);
    let cursor = 0;
    for (;;) {
      while (cursor < s.events.length) yield s.events[cursor++]!;
      if (s.terminal) return;
      await new Promise<void>((wake) => s.waiters.add(wake));
    }
  }
  async cancel(a: BackendAttempt) {
    const s = this.session(a);
    if (!s.terminal && a.turn_id)
      await s.client.request('turn/interrupt', { threadId: a.thread_id, turnId: a.turn_id });
  }
  requestCancel(binding: Binding) {
    const s = this.sessions.get(binding.attempt_id);
    if (s) {
      s.cancelRequested = true;
      if (s.attempt.turn_id) void this.cancel(s.attempt).catch(() => {});
    }
  }
  async force(binding: Binding) {
    const s = this.sessions.get(binding.attempt_id);
    if (!s) return;
    s.forced = true;
    s.controller.abort();
    await s.discovery?.catch(() => {});
    await s.client?.stop();
    s.emit('TurnAborted');
  }
  async dispose(a: BackendAttempt) {
    const s = this.session(a);
    await s.client.stop();
    s.emit('TurnAborted');
    s.directory?.close();
    this.sessions.delete(a.binding.attempt_id);
  }
  async inspect(a: BackendAttempt): Promise<StageState> {
    const s = this.session(a);
    const reply = await s.client.request('thread/read', {
      threadId: a.thread_id,
      includeTurns: true,
    });
    if (reply.thread.id !== a.thread_id) {
      s.emit('TurnFailed', { kind: 'protocol' });
      await s.client.stop();
      throw new BackendError('protocol', 'Wrong thread in read response');
    }
    const turn = reply.thread.turns.find((t: Wire) => t.id === a.turn_id);
    const states: Record<string, StageState> = {
      inProgress: 'running',
      failed: 'failed',
      completed: 'completed',
      interrupted: 'cancelled',
    };
    return turn ? (states[turn.status] ?? 'unknown') : 'unknown';
  }
  async continue(
    previous: BackendAttempt,
    next: Binding,
    mode: 'same_thread' | 'rebuild' = 'rebuild',
  ) {
    const s = this.session(previous);
    if (
      s.violation ||
      s.continued ||
      !s.terminal ||
      !previous.thread_id ||
      next.lease_generation <= previous.binding.lease_generation ||
      ['workspace_id', 'run_id', 'role', 'worker_id', 'stage_id'].some(
        (k) => previous.binding[k as keyof Binding] !== next[k as keyof Binding],
      )
    )
      throw new Error('Continuation requires a stopped turn and a new lease in the same domain');
    s.continued = true;
    try {
      await s.client.stop();
      if (mode === 'same_thread') return await this.open(next, s.profile, previous);
      const last = s.events.filter((event) => event.event_type === 'FinalOutput').at(-1);
      const context = {
        previous_attempt_id: previous.binding.attempt_id,
        artifact: last ? (last.payload as { artifact: Json }).artifact : null,
      };
      return await this.open(next, s.profile, undefined, context);
    } catch (error) {
      s.continued = false;
      throw error;
    }
  }
}
