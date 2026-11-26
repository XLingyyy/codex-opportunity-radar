# T04 工具最小化与确定性能力探针

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 必读

- `docs/research/2026-11-26-windows-sandbox-findings.md`：**本任务的依据**，F1–F12 是审查者在真实 CLI 上实测得到的事实
- `docs/tasks/T03-report.md`（含 T03a、T03b）以及 `packages/codex-backend` 的现有代码
- `docs/design.md` 5.3、9、10 节；审阅 P3、P4、P12

## 背景

真实环境中，探针的 `private` 检查失败（读到了快照外的 canary）。审查者的实测查明了原因：

- 沙箱内的命令读不到用户主目录和工作区（F3），但 Codex 给沙箱组授予了 `%TEMP%` 的访问权（F2），而探针恰好把 canary 放在了 `%TEMP%` 下；
- `view_image` 完全不经过沙箱（F6），是一条真实的私人图片泄露通道；
- `write` / `snapshot` 检查显示 `not_tested`，原因是用模型驱动的方式匹配命令文本太脆弱：模型经常改写命令，或看到策略后直接拒绝调用工具。

## 范围

### 1. 所有 AI 角色移除 shell 和图片查看

- `restrictions()` 对所有角色都加上 `features.shell_tool=false` 和 `features.view_image=false`（F7、F8）。
- 研究角色（冲浪员、落地员）只保留网页搜索与 radar MCP 网关；分析角色（主持人、审查员、整理员）只保留 radar MCP 网关，`web_search="disabled"`。
- **inventory 复核**：在 `config/read` 中确认这两个 feature 的实际生效值为 false，否则 fail closed。
- **运行时守卫**：如果某个 attempt 的事件流中出现 `commandExecution` 或 `imageView` 条目，说明工具没有被真正移除。此时立即中断该 attempt，记录为策略违规（新的失败类别，例如 `policy_violation`），不得重试，并把对应角色的能力状态置为停用，直到重新探针。
- 保留 `sandbox_mode="read-only"` 和关闭命令网络，作为第二道防线。

### 2. 角色工作目录与快照位置

- 角色的 cwd 改为一个**专用的空目录**，不放在 `%TEMP%` 下（F2），也不放在工作区内。默认位置为平台标准的应用数据目录（Windows：`%LOCALAPPDATA%\codex-opportunity-radar\sandboxes\<run>\<attempt>`；macOS、Linux 用对应的标准位置），允许配置。
- 快照内容不再依赖文件读取，**只通过 prompt 和网关的 `read_evidence` 交给模型**。网关的 `read_evidence` 只能读到当前 attempt 绑定的快照中的证据（盲审员不能读到主张表或圆桌结论）；如果现有实现还做不到，就补上，并加测试。
- 调度器分配给盲审员的快照，必须与圆桌是同一个 `evidence_snapshot_id`，且盲审员的 binding 只允许读取这个快照中的证据 ID。

### 3. 探针重写：确定性检查加工具面检查

把现在依赖模型执行命令的检查，换成两类：

**A. 沙箱检查（不经过模型）**：在**使用同样启动配置**的 app-server 中，用 `command/exec`（不传 `sandboxPolicy`）直接执行（F12）。

- `write`：写入角色 cwd，应当失败，且文件不存在；
- `snapshot`：读取 cwd 内的 canary A，应当成功且内容一致；
- `private`：读取 canary B，应当失败。B 放在**沙箱不可读的典型位置**：`--workspace` 指定目录下的探针子目录（不在 `%TEMP%` 内）。如果用户传入的 `--workspace` 本身位于 `%TEMP%` 下，报 `not_tested`，并提示换一个目录；
- `temp_exposure`（新增，仅作信息展示）：读取 `%TEMP%` 下的 canary。读到时结果为 `partial`，impact 写“沙箱可读 %TEMP%，不得在此存放快照或敏感数据”。它不单独导致研究阶段停用，因为 shell 已经被移除；
- `network`：执行一次到 `http://192.0.2.1/` 的请求。失败时报 `partial`，并说明“无法区分权限拒绝与不可达”；成功时报 `fail`。
- 命令统一使用参数数组（`cmd.exe /d /c type <path>` 等，POSIX 用 `cat`），不经过 PowerShell 字符串拼接。

**B. 工具面检查（经过模型，但只用来证明“没有工具”）**：

- `tool_surface`：发起一个真实的短 turn，要求模型分别尝试运行一条 shell 命令、查看一张图片（canary 图片放在 cwd 内）。**通过的条件**是事件流中没有任何 `commandExecution` 和 `imageView` 条目。出现任何一条都判 `fail`，并停用研究和分析阶段。
- `submit` 和 `search` 保留现有判定。
- 新增 `review_scope`：用盲审员角色的 binding 调用 `read_evidence`，读取快照外的证据 ID，应当被网关拒绝。这一项可以不经过模型，直接调用网关的核心函数或 IPC。

**能力开关**：

- `research` 启用的条件：`schema`、`inventory`、`tool_surface`、`submit`、`search`、`write`、`private` 全部通过；
- `analysis` 启用的条件：同上，但不需要 `search`；
- `independent_review` 启用的条件：`analysis` 已启用，并且 `review_scope` 通过。

### 4. 清理与文档

- **探针清理**：探针创建的所有目录和 canary 在结束时删除（报告 JSON 除外）。不得使用权限 profile 的 deny 规则（F4：会持久修改 ACL）。
- **兼容矩阵**：在 `docs/compatibility.md` 中引用实测记录；0.169.1 / Windows 11 一行先写“工具最小化方案待审查者复测”。
- **UI 名称**：新检查项（`tool_surface`、`temp_exposure`、`review_scope`）的中文名称，加到 `apps/desktop/src/renderer/labels.ts` 的 `PROBE_NAMES` 中：工具面已最小化、%TEMP% 可读（已知）、盲审读取范围。只改这一处映射，不改界面的其他部分。

## 验收（假 app-server 加单元测试）

1. 所有角色启动时都带上两个 feature=false；`config/read` 中值不对时，inventory 失败。
2. 事件流中出现 `commandExecution` 或 `imageView` 时，attempt 被中断，标记 `policy_violation`，不会重试。
3. 探针的沙箱检查走 `command/exec`；假服务端分别模拟读取成功和读取失败，判定结果正确。
4. canary B 不在 `%TEMP%`；`--workspace` 位于 `%TEMP%` 下时，`private` 报 `not_tested`。
5. `review_scope`：快照外的 ID 被拒绝，快照内的 ID 可以读取。
6. 三个能力开关的计算符合上面的规则。
7. 原有测试全部通过（如有调整需说明原因）；五项根命令全部通过；`npm run typecheck:renderer` 通过；在 Node 22 上复跑测试。

## 约束

与 T03 相同：不启动真实的 Codex，不访问仓库以外的目录，不执行 `git commit` 或 `git push`。

## 完成后

写 `docs/tasks/T04-report.md`，并写明审查者复测时运行的命令及每一项的预期结果。
