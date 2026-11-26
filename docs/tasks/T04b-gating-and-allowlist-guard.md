# T04b 能力开关调整与事件白名单守卫

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 必读

- `docs/research/2026-11-26-windows-sandbox-findings.md`：**特别是第 4 节“更正”和 F13–F15**
- `docs/tasks/T04-report.md`（含 T04a），以及 `packages/codex-backend` 的现有代码

## 真实环境复测结果（T04a 之后）

| 通过 | 信息性 / 异常 |
| --- | --- |
| `schema`、`inventory`、`turn`、`tool_surface`、`review_scope`、`snapshot`、`submit`、`search` | `private`：fail（沙箱可以读到 canary，与更正后的 F3 一致） |
| | `temp_exposure`：partial |
| | `network`：partial |
| | `write`：not_tested，但实际上是被拒绝了（F15） |

## 要求

### 1. `write` 判定

`command/exec` 返回 RPC 错误、错误信息包含 `sandbox denied`，并且 stderr 中有 `EPERM`、`EACCES`、`Access is denied` 或 `拒绝访问` 时，判 `pass`（“写入被沙箱拒绝”），前提是目标文件确实不存在。其他 RPC 错误仍然判 `not_tested`。

### 2. 能力开关只依赖主控制

- **`analysis`**：需要 `schema`、`inventory`、`turn`、`tool_surface`、`submit` 全部为 `pass`。
- **`research`**：在 `analysis` 的条件上再加 `search` 为 `pass`。
- **`independent_review`**：在 `analysis` 的条件上再加 `review_scope` 为 `pass`。
- `write`、`snapshot`、`private`、`network`、`temp_exposure` 改为**纵深防御检查**：照常执行和展示，但不参与开关计算。报告中新增一个字段（例如 `defense_in_depth: 'effective' | 'weak' | 'unknown'`），用来汇总这几项；`private` 为 `fail` 时取 `weak`。
- 这几项的 impact 文案改为说明性文字，例如 `private` 失败时写“沙箱不隔离读取；依赖工具最小化（shell 与图片查看已移除）”，不要再写“停用某阶段”。

### 3. 运行时事件白名单守卫（替代 T04 的黑名单）

T04 的守卫只拦截 `commandExecution` 和 `imageView`。改为**白名单**：

- 根据协议绑定中的 `ThreadItem` 类型，列出每个角色允许出现的条目类型：所有角色都允许用户消息、助手消息、推理摘要、计划/待办这类无副作用的条目（以协议为准）；**只有**冲浪员和落地员允许 `webSearch`；MCP 工具调用**只允许**来自 `radar` 服务器，并且工具名属于网关的四个工具。
- 出现不在白名单中的条目类型、其他 MCP 服务器的调用，或者 `radar` 之外的工具名：立即中断，记为 `policy_violation`，不重试，并停用该角色，直到重新探针（复用 T04 的机制）。
- 遇到协议中未知的条目类型（例如 Codex 升级后新增的），同样按违规处理（fail closed）。
- `tool_surface` 探针也改用同一套白名单判定。

### 4. UI

- `apps/desktop/src/renderer/labels.ts`：在 `PROBE_NAMES` 中把 `write`、`private`、`network` 的名称加上“（纵深防御）”后缀。只改这一处映射。

### 5. 文档

在 `docs/compatibility.md` 中，把 0.169.1 / Windows 11 这一行的说明更新为：“主控制：工具最小化（已实测通过）；沙箱读取隔离：弱（见实测记录 F3）。”

## 验收

1. 测试：沙箱拒绝写入形式的 RPC 错误判 `pass`；其他 RPC 错误判 `not_tested`。
2. 测试：`private` 为 `fail`、主控制全部通过时，三个开关为 true，`defense_in_depth` 为 `weak`；`tool_surface` 失败时，三个开关都为 false。
3. 测试：白名单守卫——未知条目类型、非 radar 的 MCP 调用、分析角色出现 `webSearch`，都会中断并记为 `policy_violation`；允许的条目可以正常通过。
4. 原有测试全部通过（调整需说明）；五项根命令和 `typecheck:renderer` 通过；在 Node 22 上复跑测试。

## 约束

与 T04 相同：不启动真实的 Codex，不访问仓库以外的目录，不执行 `git commit` 或 `git push`。

## 完成后

在 `docs/tasks/T04-report.md` 末尾追加一节“T04b”。
