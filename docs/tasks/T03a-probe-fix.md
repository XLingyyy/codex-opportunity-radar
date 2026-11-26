# T03a 修复：真实环境中探针 inventory 失败

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 现象

审查者在真实环境（Windows 11，Codex CLI 0.169.1）中运行 `npm run probe`：

- `schema` 通过，hash 与固定绑定一致；
- `inventory` 失败，observation 为 `inventory / Owned app-server exited`；
- 后续检查全部是 `not_tested`。

这个“失败即停”的行为本身是正确的，问题出在下面两点。

## 根因（审查者已在真实 CLI 上复现）

### 1. 禁用继承 MCP 的 `-c` 覆盖写法错误

`policy.ts` 生成的覆盖是 `mcp_servers."unreal-mcp".enabled=false`（键名经过 `JSON.stringify` 加了引号）。Codex 0.169.1 的 `-c` 点路径**不支持 TOML 带引号的键名**，它把 `"unreal-mcp"` 连同引号当成一个新的服务器名，生成了一个缺少 transport 的条目，于是 app-server 启动即退出：

```text
Error: invalid transport
in `mcp_servers."unreal-mcp"`
```

**已验证可行的写法**：键名不带引号，例如 `-c mcp_servers.unreal-mcp.enabled=false`。审查者用这种写法实测，`config/read` 返回的三个用户级 MCP（`unreal-mcp`、`openaiDeveloperDocs`、`cua_repl`）都是 `enabled:false`，没有启动报错。

同时验证了：加上 `features.apps=false` 后，内置的 `codex_apps` / `codex_app` 不再出现在 `mcpServerStatus/list` 中；注意，被禁用的用户级 MCP **仍然会出现在** `mcpServerStatus/list` 中，所以判定是否已屏蔽要以 `config/read` 中的 `enabled:false` 为准。

**要求**：

- 键名匹配 `^[A-Za-z0-9_-]+$` 时，使用不带引号的点路径。
- 不匹配时（例如含点、空格），**fail closed**：标记 inventory 失败，说明哪个名字无法安全屏蔽。不要尝试其他未经验证的写法。
- `skills.config=[{path=...,enabled=false}]` 这一路径没有在真实环境中验证过。它的写法要有单元测试；报告中标注“待实测”。

### 2. app-server 的 stderr 被丢弃，失败时无法诊断

`client.ts` 对 stderr 调用了 `resume()`，内容全部被丢掉，所以报告里只有 “Owned app-server exited”。

**要求**：在内存中保留 stderr 的最后约 4 KiB（环形缓冲，持续排空，不能因此阻塞），进程异常退出时，把末尾内容附加到错误信息和探针的 observation 里。附加之前先做脱敏：去掉形如 token、key、Bearer 的片段，并把用户主目录路径替换为 `~`。

## 验收

1. 单元测试：MCP 名称含 `-`、`_` 时生成不带引号的覆盖；含 `.` 或空格时 inventory 失败，并给出明确原因。
2. 单元测试：假 app-server 在启动时向 stderr 写入错误后退出，错误信息中带有脱敏后的 stderr 末尾。
3. 原有 78 项测试仍全部通过；五项根命令全部通过；在 Node 22 上复跑测试。

## 约束

与 T03 相同：不启动真实的 Codex，不访问仓库以外的目录，不执行 `git commit` 或 `git push`。

## 完成后

在 `docs/tasks/T03-report.md` 末尾追加一节“T03a 修复”，写明改动、测试结果，以及仍然待实测的事项。
