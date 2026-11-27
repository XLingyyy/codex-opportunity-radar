# T07 诊断与修复；应用自带固定版本的 Codex CLI

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。本任务需要联网核对 npm 包结构。诊断界面由审查者实现，本任务不改 `apps/desktop/src/renderer`。

## 背景

2026-11-27，用户机器上的 Codex 桌面版把 CLI 自动升级到 0.172.0，而当时项目只登记了 0.169.1 的协议，能力检查按设计停用了所有阶段，产品无法使用。T05c 登记了 0.172.0，但下一次自动升级还会让同样的事情发生。

用户提出在桌面端加一个“自动修复”按钮。经讨论确定（审阅 P5 的结论不变）：

- **不做**：在用户端自动生成或接受未登记的协议绑定。这等于绕过能力检查。
- **要做**：
  1. 一个“诊断与修复”面板，列出环境问题，只对安全、可确定的问题提供一键修复；
  2. 应用使用**自己管理的、固定版本的 Codex CLI**，不依赖会自动升级的系统 CLI。默认使用**最新的已登记版本**；登记新版本仍是维护者的工作（生成绑定、对比差异、审查、随应用更新发布）。

npm 上 `@openai/codex` 有 0.169.1 和 0.172.0 两个版本（审查者已用 `npm view` 确认）。包的实际结构（启动脚本加按平台拆分的可选依赖、二进制在哪个包里）需要你联网核对，以实际为准。

## 范围

### 1. 托管 CLI

- **选择顺序**：`RADAR_CODEX_EXECUTABLE`（开发者覆盖）→ 托管目录中最新的已登记版本 → 系统 PATH 上的 `codex`（仅当其版本已登记）。都不满足时，诊断给出“安装已登记版本”的修复项。能力报告的 `cli_path` 写实际使用的路径，并新增 `cli_source: 'override' | 'managed' | 'system'`。
- **安装**（只在用户点击修复时执行）：
  1. 从配置的 npm registry 读取 `@openai/codex@<版本>` 及当前平台二进制包的元数据，取 tarball 地址和 `dist.integrity`；
  2. 下载到 `userData/cli/.staging/<uuid>/`，**校验 integrity（sha512）通过之前不解压、不执行**；
  3. 解压用 Node 自带能力实现（或系统 `tar`，用参数数组调用），拒绝绝对路径、`..`、符号链接和硬链接条目；
  4. 运行 `--version`，必须等于目标版本；再生成 JSON Schema，hash 必须等于该版本登记的固定值；
  5. 全部通过后原子移动到 `userData/cli/<版本>/`，写入来源清单（版本、tarball 地址、integrity、安装时间）。任一步失败则删除暂存目录，不改动已有的托管版本。
- **registry**：默认按顺序尝试 `https://registry.npmjs.org` 和 `https://registry.npmmirror.com`，顺序可以在 `userData/settings.json` 中配置。只允许 `https:`。下载不使用系统代理环境变量（本机 7897 代理常挂）。不读取或写入用户的 `.npmrc`。
- **登录**：托管 CLI 与系统 CLI 共用默认的 `CODEX_HOME`（`~/.codex`），不需要重新登录。实现时用 app-server 的认证状态接口确认；**不读取 `auth.json` 等凭据文件的内容**。如果托管 CLI 显示未登录，在报告中写明原因。
- 旧的托管版本保留，直到用户在诊断面板中清理；正在使用的版本不能删除。

### 2. 诊断

`RadarApi` 新增：

```ts
getDiagnostics(): Promise<Diagnostic[]>;
applyFix(fix_id: string): Promise<{ ok: boolean; message: string; diagnostics: Diagnostic[] }>;

type Diagnostic = {
  id: string;
  severity: 'error' | 'warning' | 'info';
  title: string;            // 中文
  detail: string;           // 中文，不含本地绝对路径以外的敏感信息
  fix: { fix_id: string; label: string; network: boolean; description: string } | null;
};
```

第一版包含以下诊断项：

| 诊断 | 修复 |
| --- | --- |
| 找不到可用的 Codex CLI | 安装最新的已登记版本 |
| 系统 CLI 版本未登记，且没有托管 CLI | 安装最新的已登记版本 |
| 有比当前托管版本更新的已登记版本 | 安装更新的版本 |
| Codex 未登录 | 无一键修复；说明“在终端运行 `codex login` 后点击重新检查” |
| 能力报告不存在或与当前 CLI 版本不匹配 | 重新检查（等同 `runCapabilityCheck`） |
| 有可以清理的旧托管版本 | 清理旧版本 |

- `fix_id` 只能是主进程生成的固定值，`applyFix` 校验它属于当前诊断列表。
- **任何修复都不能修改权限、关闭检查或跳过协议核对。** 修复之后必须重新做能力检查，才能启用阶段。
- 同一时间只允许一个修复在执行。

### 3. 测试

- 安装流程用本地合成的 tarball 和假的 registry（本地 HTTP 服务器）测试：integrity 不符、tarball 中有 `..` 或链接条目、`--version` 不符、schema hash 不符，都会失败并清理暂存目录；成功时原子落位并写清单。
- 选择顺序的表驱动测试。
- `applyFix` 拒绝不在当前列表中的 `fix_id`；修复期间重复调用被拒绝或等待。
- 测试不访问真实网络。

## 验收

1. 上述测试通过；`npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。
2. 报告中写明 `@openai/codex` 的实际包结构和二进制位置（联网核对的结果），以及在 Windows、macOS、Linux 上的平台包名。

## 约束

除核对 npm 包元数据外不访问仓库以外的网络或目录；不启动真实的 Codex；不执行 `git commit` 或 `git push`；不安装新依赖；不改渲染层；不放宽任何现有检查。

## 完成后

写 `docs/tasks/T07-report.md`，列出渲染层需要的改动（交给审查者），以及审查者复测步骤：在真实环境中让应用安装托管 CLI，确认来源清单、登录状态和能力检查结果。
