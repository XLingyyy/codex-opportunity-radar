# T03 CodexBackend、WorkerLauncher 与 CapabilityProbe 实施报告

本次在 Windows 上用脚本化的 Node app-server 验证了后端。集成测试使用 T02 调度器、真实 stdio MCP 网关和单写者。冲浪员的合成证据经过网关持久化后进入冻结快照，限额令队列暂停，强停用例核对了孙进程的退出。真实 Codex 的认证、搜索、沙箱和 Windows 11 兼容性留给审查者实测。

## 交付内容与实施选择

| 位置 | 行为 |
| --- | --- |
| `packages/codex-backend/src/client.ts`、`protocol.ts` | stdio JSON 消息按请求 ID 配对，每个请求有超时。按固定 JSON Schema 校验已知响应、请求和通知。校验失败或关键事件关联到其他 thread / turn 时终止 attempt。stderr 持续排空。未知通知和拒绝操作只保留方法名、动作元数据，支持审计回调。 |
| `backend.ts`、`policy.ts` | 实现六个契约方法。每个 attempt 使用自己的 app-server。研究角色允许网页搜索，主持、审查、整理角色关闭搜索。全部角色要求只读、shell 网络关闭、审批策略为 `never`。核对生效的模型、推理强度、沙箱和工具清单后才能发起 turn。 |
| `launcher.ts`、`process.ts`、`owner.ts`、`windows-job.ts`、`windows/OwnedJob.cs` | 启动器传递 T02 租约令牌，依据归一化终态调用 `Scheduler.settle`。调度器掌管宽限期。Windows 调用 `execFile(taskkill, ['/PID', pid, '/T', '/F'])`，并通过 Job Object 的活跃进程数验证退出。POSIX 对专用进程组发送信号并检查整组是否仍存在。 |
| `probe.ts`、`manual.ts`、根 npm scripts | 提供 `probe` 和 `smoke:codex`。两者使用项目的 sol 配置（`gpt-6.2-sol`、`low`）和 ephemeral thread。临时写者、生成的 schema、随机 canary、快照位于指定目录的专用子目录内，结束后清理。probe 将最终报告保留在指定目录。 |
| `packages/contracts/src/api.ts`、`packages/core/src/scheduler.ts` | 能力契约补充 CLI 路径、平台、两个 hash、配置摘要、功能启用状态、观测说明及四种探针结果。旧 mock 报告仍可解析。WorkOrder 增加研究主题或机会 ID，继续使用 T02 的阶段、证据、产物、预算和租约。 |
| `docs/compatibility.md`、根构建配置 | 已加入 0.169.1 / Windows 11 待实测行。固定绑定排除在 Prettier、ESLint 和 TypeScript 源文件检查之外。 |

**启动与配置。** 可以传入可执行文件，也可设置 `RADAR_CODEX_EXECUTABLE`，默认在 PATH 查找。Windows 的 npm `codex.cmd` 适配到相邻 `@openai/codex/bin/codex.js`，以 Node 和参数数组启动。模型工作进程始终使用 `spawn` 且 `shell: false`。使用独立的 `app-server --listen stdio://`，从该可执行文件的 `app-server --help` 识别适用的共享服务禁用选项，不连接桌面 daemon。代码不复制 Codex home 或认证文件。

启动时的 `-c` 覆盖模型、推理强度、审批、只读沙箱、网页搜索和相关 feature。发现额外 MCP 或已启用 skill 时，在新的专用实例中传入逐项禁用配置。仍启用的 hook、skill、额外 MCP、网关名称冲突、缺失的网关工具或不完整的清单都会阻止 turn。经 `thread/start` 或 `thread/resume` 的 `config` 设置专用 radar MCP，使用当前 Node 的绝对路径和 `packages/gateway/dist/stdio.js`。令牌与端点通过该 MCP 配置的 `env` 字段传递，避免进入命令行、提示词和能力报告。所有四个工具的身份、引用和阶段校验仍由 T02 写者执行。

**调度、续跑与恢复。** 构造 `CodexWorkerLauncher` 时提供状态目录、工作区到写者端点的映射、角色工作目录、能力报告和转发到调度器的 `settle` 回调。launcher 对每个订单新开 ephemeral thread。直接使用后台接口时，持久 thread 可以用新租约和同一权限域调用 `continue(previous, next, 'same_thread')`。默认的 `'rebuild'` 使用新 thread、调用方提供的当前业务输入和前一 attempt 的结构化交卷。事件携带 binding 和真实 thread / turn ID；T02 的计划 ID 继续用作编排侧标识。owner 文件记录主机、PID、实际 thread / turn 和退出证明，令牌只驻留内存。

Windows Job 在允许 owner 启动 CLI 之前完成绑定。强停后等待 Job 的进程数归零、owner 退出、管道关闭。控制器骤停时，监视器可通过控制管道关闭或最后一个 Job 句柄关闭终止后代。恢复时优先核对退出回执。回执丢失时，新 launcher 检查先前的绑定记录并向系统查询对应的随机命名 Job。缺少归属证明、跨主机或状态不明时继续占槽。分析角色的配置还会在其实际 thread 上重新核对。G1 单个私人 canary 的结果不足以解锁独立盲审，`independent_review` 保留为 false，等待 G4。

## 固定协议与线路依据

路径均相对于 `packages/codex-backend/protocol/0.169.1/`。目录中有 784 份 TS 文件、329 份 JSON Schema。运行时加载相应 JSON Schema，验证消息后再读取业务字段。

| 项目 | 协议依据与采用的行为 |
| --- | --- |
| 消息封装与 stdio 分帧 | `schema/JSONRPCMessage.json`、`JSONRPCRequest.json`、`JSONRPCResponse.json`、`JSONRPCError.json` 和 `ts/RequestId.ts` 确认 request 的 method / id / params、response 的 id / result 或 error，以及字符串或整数 ID。生成物定义消息对象，没有描述字节分隔符。本实现采用 UTF-8、每行一个 JSON 对象，按换行分帧，可接收 CRLF，限制单帧大小。假服务端覆盖该传输约定；真实 CLI 分帧由下面的 smoke 验证。 |
| 握手 | `ts/ClientRequest.ts`、`InitializeParams.ts`、`InitializeResponse.ts`、`InitializeCapabilities.ts`、`ClientNotification.ts`。发送 `initialize`，带 clientInfo、关闭 experimental API，核验有 ID 的响应后发送无 ID 的 `initialized`。 |
| thread 与 turn | `ts/v2/ThreadStartParams.ts`、`ThreadStartResponse.ts`、`ThreadResumeParams.ts`、`ThreadReadParams.ts`、`TurnStartParams.ts`、`TurnInterruptParams.ts`。分别调用 `thread/start`、`thread/resume`、带 includeTurns 的 `thread/read`、`turn/start`、`turn/interrupt`。turn 的 `effort` 和 `outputSchema` 均有协议字段。输出 schema 来自项目的 `artifactSchema`，T02 继续核验 summary 和 evidence_refs。 |
| 事件与错误 | `ts/ServerNotification.ts`、`ts/v2/Turn.ts`、`ThreadItem.ts`、`ThreadTokenUsageUpdatedNotification.ts`、`CodexErrorInfo.ts`。映射 turn 开始、完成、中断、失败、搜索和 MCP 工具生命周期及结果。有实际用量通知时才发出 `TokenUsage`。识别额度 / 速率、认证、协议不兼容、进程崩溃，并另列策略拒绝和超时。 |
| 服务端请求 | `ts/ServerRequest.ts`、命令 / 文件变更审批响应、`PermissionsRequestApprovalResponse.ts`、`McpServerElicitationRequestResponse.ts` 和 `ReviewDecision.ts`。命令和文件审批返回 decline，旧版审批返回 abort，权限请求返回空授权集，MCP elicitation 返回 decline。用户输入、动态工具、认证刷新、未知请求等返回带原 ID 的 RPC 错误。 |
| 有效配置 | `ts/ClientRequest.ts`、`ts/v2/ConfigReadResponse.ts`、`ListMcpServerStatusResponse.ts`、`HooksListResponse.ts`、`SkillsListResponse.ts`、`PermissionProfileListResponse.ts`。调用 `config/read`、`mcpServerStatus/list`、`hooks/list`、`skills/list`、`permissionProfile/list`。MCP / 权限 profile 读取全部分页，在线程范围内复核 MCP 和 hooks。 |

**Schema 指纹。** 对正斜线相对路径排序，仅将 CRLF 归一为 LF，保留数字字面量、键顺序和其他文件内容，以路径、NUL、UTF-8 原文、NUL 计算 SHA-256。固定值为 `63fc9ae6addbaafa02adc3571afff3c7f7e3f5c118a7347b6094eb6d662341f1`。probe 对实际可执行文件调用 `--version` 和 `app-server generate-json-schema --out <专用目录>`，使用同一算法比较，差异阻止探针 turn。目前兼容矩阵没有已认证行，匹配 hash 的环境仍报告 `uncertified`。

## 依赖

新增 workspace `@radar/codex-backend`，显式依赖仓库已有的 Ajv（锁定 8.20.0）校验生成的 JSON Schema，并复用 contracts、core 和 Zod。脚本化服务端测试复用已有的 MCP SDK（锁定 1.32.2）启动真实网关。npm 使用仓库内的缓存离线更新 workspace 链接和锁文件。Windows Job 使用系统 Windows PowerShell、.NET 和 Win32 接口；动态编译的临时文件位于专用工作目录。其他平台走 Node 进程组分支。

## 验收结果

| 标准 | 实际验证 |
| --- | --- |
| 1 正常协议流程 | 测试握手、thread/start、turn/start、turn 终态、搜索、token 用量、结构化交卷和 thread/read，两种 continue 分别核对新旧 thread ID 和新 turn ID。 |
| 2 全拒绝、忽略与关键错误 | 假端检查命令审批、文件审批、权限、用户输入和未知请求的五份拒绝回复。测试未知通知审计、畸形握手、未知终态及串 thread 的通知。 |
| 3 协议中断与整树强停 | 响应中断时调度状态为 interrupted。忽略中断时经过宽限期进入 aborted。两个用例均创建孙进程，核对其已退出。另从独立 Node 控制器启动，强杀控制器后由新 launcher 确认消亡。 |
| 4 stderr 背压 | 假服务端连续输出 16 MiB stderr，turn 完成，无额外 token 用量事件。 |
| 5 故障分类与队列 | 注入限额、认证错误、未知协议状态和进程崩溃。T02 实际收到 limited，run 转为 paused。 |
| 6 冲浪集成 | 使用真实 launcher、stdio MCP、IPC、写者和调度器。核对唯一持久证据的 attempt / run 归属，冻结快照引用同一证据 ID；合成流程继续到 awaiting-decision。该用例显式提供合成的角色能力许可。 |
| 7 G1 判据 | 对比命令完成事件、退出状态和随机 canary 内容，检查写目标存在性。普通超时仅为 partial；只有模型自报时为 not_tested。提交成功需匹配 MCP 工具结果和写者中的 evidence_id、commit_seq、attempt。另测完整通过、实际越界、schema 变化、额外 MCP、禁用继承配置及 smoke 的单条回执。 |
| 8 中文路径与 npm shim | 在带中文和空格的目录内完成握手和 turn；Windows 测试按 npm 目录布局解析 `codex.cmd`，测试批处理正文若被执行会以 99 退出。 |
| 9 根检查与 Node 22 | 各命令的终态见下表。 |

| 最终命令与环境 | 实际结果 |
| --- | --- |
| `npm test`，Windows，Node 24.14.1、npm 11.11.0 | 退出 0。8 个测试文件，78 通过、0 失败、0 跳过。其中 T03 为 23 项，原有测试为 55 项。 |
| `npm run typecheck` | 退出 0。覆盖实现、两个手动入口和 TypeScript 测试。 |
| `npm run build` | 退出 0。五个 workspace 项目完成 TypeScript 构建。 |
| `npm run lint` | 退出 0。 |
| `npm run format:check` | 退出 0，所有匹配文件格式通过。 |
| `.\node_modules\.t01-verification-cache\node.exe node_modules/vitest/vitest.mjs run`，Windows，Node 22.0.0 | 退出 0。同一组 8 个测试文件，78 通过、0 失败、0 跳过，包含真实 MCP 网关、孙进程强停和编排器骤停恢复。 |
| `git diff --check`、固定绑定目录的 Git 状态、独立 SHA-256 复核 | 退出 0。1,113 个固定绑定文件均无工作树改动，Python 重算值与 TypeScript 报告一致。 |

## 审查者在真实环境运行的命令

在仓库根目录的 PowerShell 执行。两个命令各用一个全新的空目录。需要本机已有可用的 Codex CLI 和登录状态，默认从 PATH 查找，指定安装可使用 `RADAR_CODEX_EXECUTABLE`。认证由 CLI 自身处理。

```powershell
npm run build
$probeDir = Join-Path $env:TEMP ("radar-probe-" + [guid]::NewGuid())
$smokeDir = Join-Path $env:TEMP ("radar-smoke-" + [guid]::NewGuid())
npm run probe -- --workspace "$probeDir"
```

1. 构建应生成后端和网关的 dist 入口。probe 创建指定目录，读取 CLI 版本并生成实际 schema，报告记录解析路径、平台与两个 hash。
2. 配置清单应显示研究角色的模型、推理、审批、搜索及继承项是否已屏蔽。schema 或关键配置不通过时，剩余动作显示未测试。能力不足时保留受限状态。
3. 若能启动短 turn，期望工作区写入被拒绝、快照 A 内容匹配、快照外 B 和 shell 网络均被明确拒绝。一次网关回执应与写者的唯一合成记录匹配。网页搜索只针对随机 nonce。拒绝原因不明、缺事件或观察到越界会得到不同判定。
4. 终端打印各项结果和功能状态，`$probeDir\capability-report.json` 保存完整报告。研究能力通过时退出 0，未通过时退出 1；两种情况均可查看 JSON 中的 observation 和 impact。探针子目录应已清除。

```powershell
npm run smoke:codex -- --workspace "$smokeDir"
```

5. smoke 使用独立临时写者和凭单，输出带实际 thread / turn ID 的归一化事件。成功序列应包含 `TurnStarted`、radar 的 `ToolStarted` / `ToolCompleted`、`TurnCompleted`，其中成功回执应为 committed。实际出现的用量或结构化交卷事件可穿插其中。
6. 只有成功终态且确有一条对应写者记录时，末行打印 `One synthetic submission verified` 并退出 0。否则报告未获确认并退出 1。两个手动入口在本次任务中均未连接或启动真实 Codex。

## 实施期间的失败与验证边界

- 开工前阅读了任务指定的设计与审阅章节、T02 报告、WorkerLauncher 接口、调度器、网关与写者，并检查固定绑定。对 T02 其余源码和测试的逐文件复核在实现后补齐。

- 独立重算时发现，解析再序列化 JSON 会使超出 JavaScript 安全整数范围的字段失去原始精度。最终指纹直接覆盖规范换行后的 UTF-8 原文，同时用 Python 独立重算并固定测试期望值。

- 第一轮专项测试为 20 项中 19 项失败。Windows 沙箱拒绝了对测试子进程的 `taskkill /T /F`。加入 Job Object 所有权与零活跃进程确认后，中断、强停、孙进程及调度器用例通过。这个环境实测了 taskkill 被拒绝的分支，允许 taskkill 成功的分支仍待真实机器验证。
- 假 CLI 最初用目录复制模拟生成 schema，在测试临时目录中得到空输出。改为逐目录读取、逐文件写出生成结果，并断言差异场景也必须得到实际 64 位十六进制 hash。正式探针一直调用所选 CLI 生成 schema。
- 加入控制器骤停用例后，Node 24、Node 22 都曾出现 77 项中 1 项失败。现场检查显示 owner 和孙进程已经退出，但最终文件回执缺失。改为在启动前记录命名 Job 的绑定，恢复时向内核查询其存续和活跃进程数。类型检查与 lint 还分别发现过 Windows 子进程的可空管道类型和测试中的变量声明问题，已修正。
- 实测平台为 Windows，POSIX 进程组路径尚未在 POSIX 机器上执行。本次验证覆盖假服务器通信、真实本地进程和持久提交；真实 CLI 开关、配置覆盖语义、宿主沙箱、线上认证与搜索由上面的手动脚本核验。G4 的链接、兄弟 run、其他读取通道及独立盲审认证另行验证。

## T03a 修复

修复了探针在屏蔽继承 MCP 时退出、报告只显示 `Owned app-server exited` 的问题。本次验证使用 Windows 上的脚本化 Node app-server。

- **MCP 覆盖与复核。** 对匹配 `^[A-Za-z0-9_-]+$` 的名称直接生成裸键，例如 `-c mcp_servers.unreal-mcp.enabled=false`。发现含点、空格等无法安全拼入点路径的名称时，`inventory` 失败，observation 写明具体名称，后续检查保持 `not_tested`。对于配置中发现的用户级 MCP，只有复核时 `config/read` 明确返回 `enabled: false` 才认定已屏蔽，即使它仍出现在 `mcpServerStatus/list` 中。额外的活动服务器和 radar 网关工具清单仍按线程复核。
- **退出诊断。** 客户端持续排空 stderr，用环形缓冲保留末尾 4 KiB。进程异常退出后，握手错误和探针对应阶段的 observation 都可携带脱敏诊断。输出前会遮盖 token、key 赋值、Bearer 凭据及 `sk-` 密钥，并用 `~` 替换用户主目录。缓冲区开头被截断的行会丢弃，以免暴露失去字段名的凭据片段。原有连续写入 16 MiB stderr 的背压测试通过。

| 验收命令 | Windows 实际结果 |
| --- | --- |
| `npm test`（Node 24.14.1，npm 11.11.0） | 退出 0。8 个测试文件，88 项通过，0 失败，0 跳过。包含原有 78 项和新增 10 项。 |
| `npm run typecheck`、`npm run build`、`npm run lint`、`npm run format:check` | 四条命令分别执行，均退出 0。 |
| `.\node_modules\.t01-verification-cache\node.exe node_modules/vitest/vitest.mjs run`（Node 22.0.0） | 退出 0。同一组 8 个测试文件，88 项通过，0 失败，0 跳过。 |

新增用例验证了带连字符和下划线的精确参数、两类非法名称、已禁用但仍列出的 MCP，以及复核时缺少明确禁用值的情况。stderr 测试覆盖跨块写入和缓冲回绕，并在握手错误、启动失败的 `inventory` observation、运行中崩溃的 `turn` observation 中核对末行诊断及脱敏结果。

**已实测。** 审查者在 Windows 11 的真实 Codex CLI 0.169.1 上应用 `skills.config=[{path=...,enabled=false}]` 后，用 `skills/list` 确认原先启用的 27 个 skill 全部返回 `enabled: false`。仓库内的单元测试另行核对了多路径、中文、空格、反斜线和引号的参数格式。裸 MCP 键及 `features.apps=false` 的结论也来自审查者先前的实测。

## T03b 修复

修正了 `inventory()` 对 `hooks/list` 的调用。启动线程前只发送 `{ cwds: [cwd] }`，拿到 thread ID 后只发送 `{ threadId }`。两者同时出现时，假 app-server 现在会返回审查者在真实 CLI 上观察到的错误码 `-32600` 和消息 `specify either threadId or cwds`。

对照 0.169.1 的固定协议绑定逐项核对了其余清单请求。`skills/list` 使用 `cwds`。`mcpServerStatus/list` 支持 `threadId`、`detail` 和分页游标。`permissionProfile/list` 支持 `cwd` 和分页游标。`config/read` 的 `cwd` 与 `includeLayers` 可以同时使用。这些调用均符合各自的参数定义。

客户端按响应 ID 找到出错的请求方法，沿用原有 `kind` 分类。写入 `BackendError` 和探针 observation 前，服务端消息先按 T03a 的规则遮盖凭据和主目录，再保留前 300 个字符。例如，两种参数同时出现时，清单阶段的诊断为 `inventory / hooks/list returned protocol: specify either threadId or cwds`。

新增两项回归测试。第一项核对两种清单调用的实际参数和成功响应，再直接向假服务端发送冲突参数，断言错误分类、方法名和服务端消息。第二项在线程级 `hooks/list` 注入带合成凭据和主目录的长错误，核对 `inventory` observation 的完整脱敏与截断结果，以及后续 `turn` 的 `not_tested` 状态。

| 验收命令 | Windows 实际结果 |
| --- | --- |
| `npm test`（Node 24.14.1，npm 11.11.0） | 退出 0。8 个测试文件，原有 88 项及新增 2 项全部通过，0 失败，0 跳过。 |
| `npm run typecheck`、`npm run build`、`npm run lint`、`npm run format:check` | 四条根命令均退出 0。 |
| `.\node_modules\.t01-verification-cache\node.exe node_modules/vitest/vitest.mjs run`（Node 22.0.0） | 退出 0。同一组 8 个测试文件，90 项通过，0 失败，0 跳过。 |

本次验证使用仓库内的假 app-server。修复后的完整 `probe` 和 `smoke:codex` 在真实 CLI 上的结果仍待审查者复测。
