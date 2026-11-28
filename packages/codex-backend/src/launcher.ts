import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { jobIsEmpty } from './windows-job.js';
import {
  verifiedCapabilities,
  type Binding,
  type CapabilityReport,
  type FailureKind,
} from '@radar/contracts';
import {
  writeJsonAtomically,
  type Scheduler,
  type WorkerLauncher,
  type WorkOrder,
} from '@radar/core';
import { AppServerBackend, type BackendOptions } from './backend.js';
import { alive } from './process.js';
import { BackendError } from './protocol.js';

type Options = Omit<BackendOptions, 'input' | 'probeInstructions'> & {
  endpoint: (workspace: string) => string;
  cwd?: (order: WorkOrder) => string;
  report: CapabilityReport;
  settle: Scheduler['settle'];
  onError?: (binding: Binding, kind: FailureKind | Error) => void;
};
type Owner = {
  host: string;
  pid: number | null;
  stopped: boolean;
  receipt?: string;
  thread_id?: string | null;
  turn_id?: string | null;
};
type Active = {
  binding: Binding;
  backend: AppServerBackend;
  forcing: boolean;
  stopped: boolean;
  owner: Owner;
};
export class CodexWorkerLauncher implements WorkerLauncher {
  private active = new Map<string, Active>();
  private checking = new Set<string>();
  constructor(private options: Options) {
    this.options = { ...options, workspace: resolve(options.workspace) };
    mkdirSync(join(options.workspace, 'owners'), { recursive: true });
  }
  private path(b: Binding) {
    return join(
      this.options.workspace,
      'owners',
      createHash('sha256')
        .update(JSON.stringify([b.workspace_id, b.run_id, b.attempt_id]))
        .digest('hex') + '.json',
    );
  }
  private save(b: Binding, owner: Owner) {
    writeJsonAtomically(this.path(b), owner);
  }
  updateCapability(report: CapabilityReport, command?: BackendOptions['command']) {
    this.options.report = report;
    this.options.command = command;
  }
  close() {
    for (const active of this.active.values()) this.forceStopTree(active.binding);
  }
  get reviewCapability() {
    return verifiedCapabilities(this.options.report);
  }
  start(order: WorkOrder) {
    const { binding, token, ...work } = order;
    const owner: Owner = { host: hostname(), pid: null, stopped: false };
    this.save(binding, owner);
    const backend = new AppServerBackend({
      workspace: this.options.workspace,
      workspaceRoot: this.options.workspaceRoot,
      command: this.options.command,
      report: this.options.report,
      timeoutMs: this.options.timeoutMs,
      turnTimeoutMs: this.options.turnTimeoutMs,
      onAudit: this.options.onAudit,
      onInventory: this.options.onInventory,
      onPolicyVerified: this.options.onPolicyVerified,
      observeItem: this.options.observeItem,
      receiptPath: () => join(this.options.workspace, 'owners', randomUUID() + '.exit'),
      onProcess: (b, pid, receipt) => {
        owner.pid = pid;
        owner.receipt = receipt;
        this.save(b, owner);
        this.options.onProcess?.(b, pid);
      },
      input: () => ({
        cwd: this.options.cwd?.(order),
        endpoint: this.options.endpoint(binding.workspace_id),
        token,
        ephemeral: true,
        versions: {
          prompt_version: order.prompt_version,
          schema_version: order.schema_version,
          rules_version: order.rules_version,
        },
        workOrder: { binding, ...work },
      }),
    });
    const active = { binding, backend, forcing: false, stopped: false, owner };
    this.active.set(binding.attempt_id, active);
    void this.run(order, active).catch((e) => this.options.onError?.(binding, e));
  }
  private async run(order: WorkOrder, active: Active) {
    const { binding } = order;
    let outcome: 'completed' | 'limited' | 'failed' | 'interrupted' | 'policy_violation' = 'failed';
    let output: unknown;
    let failure: FailureKind | undefined;
    try {
      const a = await active.backend.start(binding, order.profile);
      active.owner.thread_id = a.thread_id;
      active.owner.turn_id = a.turn_id;
      this.save(binding, active.owner);
      try {
        for await (const event of active.backend.events(a)) {
          if (event.event_type === 'FinalOutput') {
            output = (event.payload as { artifact: unknown }).artifact;
          }
          if (event.event_type === 'TurnCompleted') outcome = 'completed';
          if (event.event_type === 'TurnInterrupted') outcome = 'interrupted';
          if (event.event_type === 'TurnFailed')
            failure = (event.payload as { kind: FailureKind }).kind;
        }
      } finally {
        await active.backend.dispose(a);
      }
    } catch (error) {
      failure ??= error instanceof BackendError ? error.kind : 'backend';
    }
    if (failure) {
      outcome =
        failure === 'policy_violation' ? failure : failure === 'quota' ? 'limited' : 'failed';
      this.options.onError?.(binding, failure);
    }
    // An exception while stopping a child is not evidence that the tree stopped.
    await active.backend.force(binding);
    this.recordExit(binding, active);
    if (!active.forcing)
      this.options.settle(binding.workspace_id, binding.attempt_id, outcome, output, failure);
  }
  private recordExit(b: Binding, a: Active) {
    a.stopped = true;
    a.owner.stopped = true;
    this.save(b, a.owner);
    this.active.delete(b.attempt_id);
  }
  requestCancel(b: Binding) {
    this.active.get(b.attempt_id)?.backend.requestCancel(b);
  }
  forceStopTree(b: Binding) {
    const a = this.active.get(b.attempt_id);
    if (!a) return this.confirmedStopped(b);
    if (!a.forcing) {
      a.forcing = true;
      void a.backend.force(b).then(
        () => this.recordExit(b, a),
        (e) => {
          a.forcing = false;
          this.options.onError?.(b, e);
        },
      );
    }
    return a.stopped;
  }
  confirmedStopped(b: Binding) {
    const ownerPath = this.path(b);
    // A stop confirmation also releases the recovery helper's workspace handles.
    if (this.active.has(b.attempt_id) || this.checking.has(ownerPath)) return false;
    try {
      const owner: Owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
      if (owner.host !== hostname()) return false;
      if (owner.stopped === true) return true;
      if (!Number.isSafeInteger(owner.pid) || owner.pid! <= 0) return false;
      if (process.platform !== 'win32') return !alive(-owner.pid!);
      const receipt = owner.receipt;
      if (
        !receipt ||
        resolve(dirname(receipt)) !== resolve(this.options.workspace, 'owners') ||
        !/^[0-9a-f-]{36}\.exit$/i.test(basename(receipt))
      )
        return false;
      if (existsSync(receipt)) return readFileSync(receipt, 'utf8') === String(owner.pid);
      if (readFileSync(receipt + '.armed', 'utf8') === String(owner.pid)) {
        this.checking.add(ownerPath);
        void jobIsEmpty(this.options.workspace, receipt)
          .then((empty) => {
            // The attempt may now have a different owner. Publish only this job's proof.
            if (empty)
              writeFileSync(receipt, String(owner.pid), { flag: 'wx', flush: true, mode: 0o600 });
          })
          .catch((e: NodeJS.ErrnoException) => {
            // Another monitor or recovering launcher can publish the same receipt first.
            if (e.code !== 'EEXIST') this.options.onError?.(b, e);
          })
          .finally(() => this.checking.delete(ownerPath));
      }
      return false;
    } catch {
      return false;
    }
  }
}
