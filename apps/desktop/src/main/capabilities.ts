import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { release, type } from 'node:os';
import { capabilitySchema, type CapabilityReport } from '@radar/contracts';
import {
  capabilityCheckNames,
  codexEnv,
  command,
  runCapabilityProbe,
  runFile,
  type Command,
} from '@radar/codex-backend';

export function saveJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export function unchecked(version = 'unknown', path?: string): CapabilityReport {
  return {
    cli_version: version,
    cli_path: path,
    checked_at: new Date().toISOString(),
    os: type() + ' ' + release(),
    sandbox_backend: 'unknown',
    certification: 'uncertified',
    enabled: { analysis: false, research: false, independent_review: false },
    checks: capabilityCheckNames.map((name) => ({ name, result: 'not_tested', impact: null })),
    inherited: [],
  };
}
async function currentCli() {
  const cmd = command();
  const { stdout } = await runFile(cmd.file, [...cmd.args, '--version'], {
    env: codexEnv(),
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 4096,
  });
  const version = /\b(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/.exec(stdout)?.[1];
  if (!version) throw new Error('无法识别 CLI 版本');
  return { cmd, version };
}
export class Capabilities {
  private pending?: Promise<CapabilityReport>;
  constructor(
    private data: string,
    private identify = currentCli,
    private probe = runCapabilityProbe,
  ) {}
  private path(cmd: Command, version: string) {
    const hash = createHash('sha256')
      .update(JSON.stringify([cmd.path, version]))
      .digest('hex');
    return join(this.data, 'capability', hash + '.json');
  }
  async cached() {
    const cli = await this.identify().catch(() => null);
    if (cli) {
      try {
        const report = capabilitySchema.parse(
          JSON.parse(readFileSync(this.path(cli.cmd, cli.version), 'utf8')),
        );
        if (report.cli_version === cli.version && report.cli_path === cli.cmd.path)
          return { cmd: cli.cmd, report };
      } catch {
        /* Missing or invalid caches never authorize a role. */
      }
    }
    return { cmd: cli?.cmd, report: unchecked(cli?.version, cli?.cmd.path) };
  }
  check() {
    return (this.pending ??= this.perform().finally(() => {
      this.pending = undefined;
    }));
  }
  private async perform() {
    const cli = await this.identify().catch(() => null);
    if (!cli) return unchecked();
    saveJson(this.path(cli.cmd, cli.version), unchecked(cli.version, cli.cmd.path));
    const parent = join(this.data, 'probes');
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const dir = join(parent, randomUUID());
    mkdirSync(dir, { mode: 0o700 });
    try {
      const report = capabilitySchema.parse(
        await this.probe(dir, cli.cmd, { socketParent: this.data }),
      );
      // A failed recheck supersedes any earlier success, including version-read failures.
      const saved =
        report.cli_version === cli.version && report.cli_path === cli.cmd.path
          ? report
          : unchecked(cli.version, cli.cmd.path);
      saveJson(this.path(cli.cmd, cli.version), saved);
      return saved;
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
