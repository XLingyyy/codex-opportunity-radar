# T05c 支持 Codex CLI 0.172.0

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 必读

- `docs/tasks/T03-codex-backend-and-probe.md`、`docs/tasks/T03-report.md`（协议绑定与 schema 指纹的约定）
- `docs/compatibility.md`
- `packages/codex-backend/src/{protocol,probe,policy,backend,client}.ts` 及其测试
- `packages/codex-backend/protocol/0.169.1/` 与 `packages/codex-backend/protocol/0.172.0/`

## 背景

用户机器上的 Codex CLI 已自动升级到 **0.172.0**（`C:\Users\admin\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe`）。桌面应用的能力检查在第一步报 `schema / Schema hash mismatch`，三个能力开关全部关闭。这是正确的 fail closed 行为，但现在产品无法使用。

审查者已在本机用真实 CLI 生成了 0.172.0 的绑定：`packages/codex-backend/protocol/0.172.0/{ts,schema}`（`codex app-server generate-ts` 与 `generate-json-schema`）。**以这份绑定为准，不要凭记忆推测字段。** 实际 hash 为 `b058122e541b0c5c1e1ea76675b37463c56e10396efb86878c9d8550e9764be5`（用 T03 的指纹算法计算，请复算确认）。

与 0.169.1 相比（审查者的初步比对，请自行完整核对）：

- 新增 18 个 TS 文件、2 个 JSON Schema（`ModelProviderDefaultSetParams`、`ThreadSearchPartialNotification` 等），60 个文件有改动；
- MCP 相关：`McpServerStatus`、`ListMcpServerStatusParams`、`McpServerToolCallParams`、`McpServerStatusUpdatedNotification` 以及 `ThreadItem` 中的 MCP 工具调用条目新增 `environmentId`（可空，旧服务端省略）；
- `AppToolsConfig` / `ConfigReadResponse` 新增 `approvals_reviewer`；
- `ThreadItem` 没有新增条目类型，但有字段变化。

## 范围

### 1. 按版本选择绑定

- 把现在写死的 `protocol/0.169.1` 改为**已登记版本表**：版本号 → 绑定目录 → 固定 schema hash。0.169.1 与 0.172.0 同时登记。
- 探针先取 `codex --version`，在表中查找对应版本；
  - 找到：用该版本的绑定和 hash 做 schema 检查，后续 AJV 校验、事件守卫都使用这一版本的 schema；
  - 找不到：`schema` 检查判 `fail`，observation 写“CLI 版本 X 尚未登记协议绑定”，impact 写“需要为该版本生成并审查协议绑定”，其余检查不执行。**不得退回使用其他版本的绑定。**
- 正式运行（launcher / backend）使用与当前能力报告相同的版本绑定；能力报告的 `cli_version` 与实际启动的 CLI 版本不一致时，拒绝启动 attempt（等同能力停用）。
- 报告中的 `pinned_schema_hash` 写所选版本的固定值。

### 2. 逐项核对 0.172.0 的差异

对后端实际使用的每个方法、通知和条目，核对 0.172.0 的 schema 是否有变化，并在报告中列表说明“无影响 / 已适配 / 收紧”：`initialize`、`thread/start`、`thread/resume`、`turn/start`、`turn/interrupt`、`config/read`、`mcpServerStatus/list`、`permissionProfile/list`、`hooks/list`、`skills/list`、`command/exec`、各类 turn / item 通知，以及 `guardThreadItems` 白名单中的条目类型。

特别注意 MCP 的 `environmentId`：

- 继承 MCP 的隔离检查与网关检查必须把**同名但 `environmentId` 不同的多条注册**视为多个服务器。出现多于一条 `radar` 注册，或无法确认某条继承注册已被阻断时，fail closed。
- 网关工具调用条目带 `environmentId` 时，只接受与线程上 `radar` 注册一致的值（或为 null，表示线程级注册）。
- `approvals_reviewer` 字段出现时，确认它不会让审批绕过 `approvalPolicy: "never"`；如果有效配置中它不是 null 且含义不明，fail closed，并在报告中写明。

### 3. 测试与文档

- 假 app-server 能按指定版本回应 `--version` 与 schema 生成；为两个已登记版本各跑一遍现有的探针与后端集成测试（表驱动）。
- 未登记版本：`schema` 为 `fail`，不启动任何 turn。
- 能力报告版本与实际 CLI 版本不一致时拒绝启动 attempt。
- MCP：同名多注册、`environmentId` 不一致的网关条目都被拒绝。
- `docs/compatibility.md` 增加 0.172.0 / Windows 11 一行，结果写“待审查者实测”。

## 验收

1. 上述测试通过；`npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。
2. 报告中有第 2 节要求的逐项核对表。

## 约束

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不修改 `protocol/` 下审查者生成的绑定文件，不放宽任何现有检查。

## 完成后

写 `docs/tasks/T05c-report.md`，并写明审查者复测命令（`npm run build`、`npm run probe`、`npm run smoke:codex`）与预期结果：`schema` 显示 0.172.0 的 hash 并通过，`research`、`analysis`、`independent_review` 均为 true，`d2_offline` 为 `pass`。
