# T04a 修复：`command/exec` 输出上限参数与列表请求超时

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 真实环境复测结果（Windows 11，CLI 0.169.1）

第二次运行时，以下几项已经通过：`schema`、`inventory`、`turn`、`tool_surface`、`review_scope`、`submit`、`search`。

剩下两个问题：

1. **所有走 `command/exec` 的检查都失败**（`write`、`snapshot`、`private`、`temp_exposure`、`network`）。服务端返回：

   ```text
   custom outputBytesCap is not supported with windows sandbox
   ```

   审查者此前用 `command/exec` 做实测时，只传了 `command`、`cwd`、`timeoutMs` 三个参数，没有问题。

2. **偶发超时**：第一次运行时 `inventory` 失败，原因是 `Timed out waiting for mcpServerStatus/list`；第二次运行在约 53 秒内全部完成。客户端请求的默认超时是 15 秒，而 MCP 状态列表在冷启动时可能需要更长时间。

## 要求

1. **`command/exec` 参数**：不再传 `outputBytesCap`（也不要传 `disableOutputCap`）。如果需要限制输出大小，在客户端读取结果时截断。顺带检查其他可选参数，Windows 沙箱下只保留确实需要的。
2. **单项失败不要整体失败**：如果服务端拒绝某个 `command/exec` 参数，对应的检查判 `not_tested`，observation 中带上服务端的 message（现在已经是这样，保持不变）。
3. **超时**：
   - 请求超时按方法配置。列表和读取类方法（`mcpServerStatus/list`、`config/read`、`hooks/list`、`skills/list`、`permissionProfile/list`、`thread/read`）默认 60 秒，其他保持 15 秒；
   - 列表类方法超时后，**最多重试 1 次**（不改变参数）；
   - 写入或启动类方法（`thread/start`、`turn/start` 等）**不得自动重试**。
4. **假 app-server**：模拟 Windows 沙箱拒绝 `outputBytesCap` 的行为，以及第一次列表请求延迟超时、第二次成功的情况。

## 验收

1. 测试：`command/exec` 的请求中不包含 `outputBytesCap`；假服务端拒绝该参数时，对应检查判 `not_tested`，并带上服务端 message。
2. 测试：列表请求第一次超时、第二次成功时，inventory 通过；写入或启动类方法超时后不重试。
3. 原有 105 项测试全部通过；五项根命令和 `typecheck:renderer` 都通过；在 Node 22 上复跑测试。

## 约束

与 T04 相同：不启动真实的 Codex，不访问仓库以外的目录，不执行 `git commit` 或 `git push`。

## 完成后

在 `docs/tasks/T04-report.md` 末尾追加一节“T04a 修复”。
