# T03b 修复：线程级 inventory 中 `hooks/list` 的参数错误

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 现象

T03a 修复后，审查者在真实环境（Windows 11，Codex CLI 0.169.1）重新运行 `npm run probe`：

- app-server 已经能正常启动，`schema` 检查通过；
- `inventory` 失败，observation 只有 `inventory / Codex returned protocol`。

## 根因（审查者已在真实 CLI 上复现）

`policy.ts` 中的 `inventory()` 在拿到 thread ID 之后调用：

```js
client.request('hooks/list', { cwds: [cwd], threadId })
```

真实的 app-server 返回：

```json
{ "code": -32600, "message": "specify either threadId or cwds" }
```

两个参数只能二选一。

审查者用同样的覆盖参数，在真实 CLI 上逐个验证了以下请求，**都能成功**：

- `config/read { cwd, includeLayers: false }`
- `mcpServerStatus/list {}`
- `mcpServerStatus/list { threadId }`：被禁用的 MCP 返回 `runtimeStatus: "disabled"`
- `hooks/list { cwds: [cwd] }`
- `skills/list { cwds: [cwd] }`
- `permissionProfile/list {}`
- `thread/start`（带 `config['mcp_servers.radar']`）

另外确认：`skills.config=[{path=...,enabled=false}]` 在真实 CLI 上**有效**——27 个已启用的 skill，在覆盖之后全部变为 `enabled:false`。请把 T03a 报告中这一项从“待实测”改为“已实测”。

## 要求

1. **修正参数**：有 thread ID 时，`hooks/list` 只传 `{ threadId }`；没有时只传 `{ cwds: [cwd] }`。同时检查其他列表类请求，确保没有相同的“二选一”问题（依据协议绑定和上面的实测结论）。
2. **错误信息要可诊断**：`classify()` 目前丢掉了服务端返回的 `message`，报告里只剩 “Codex returned protocol”。请把出错的**方法名**和服务端 `message` 的脱敏截断（最多约 300 字符，沿用 T03a 的脱敏规则）一起放进 `BackendError` 的信息，并写进探针的 observation。错误的分类（`kind`）逻辑保持不变。
3. **假 app-server 也要实现这条规则**：同时传 `threadId` 和 `cwds` 时，返回 -32600，避免以后回归。

## 验收

1. 新增测试：同时传两个参数时报错，且错误信息中包含方法名和服务端 message；只传其中一个时成功。
2. 原有的 88 项测试仍全部通过；五项根命令全部通过；在 Node 22 上复跑测试。

## 约束

与 T03 相同：不启动真实的 Codex，不访问仓库以外的目录，不执行 `git commit` 或 `git push`。

## 完成后

在 `docs/tasks/T03-report.md` 末尾追加一节“T03b 修复”，写明改动和测试结果。
