# Windows 沙箱实测记录（Codex CLI 0.169.1）

日期：2026-11-26。环境：Windows 11 Home 10.0.26100，Codex CLI 0.169.1，由审查者（Claude）在作者机器上手动实测。所有测试文件都是随机内容的无害 canary，测试结束后已经清理。本文只记录观察到的事实；结论只对这一版本和平台组合有效，**换版本或平台需要重测**。

## 1. 测试方法

- **确定性测试**：通过 app-server 的 `command/exec` 直接在配置好的沙箱里执行命令（不经过模型），也用 `codex sandbox -- <cmd>` 做了交叉验证。
- **模型驱动测试**：用真实的短 turn（`gpt-6.2-sol`，低推理强度）让模型调用工具，再根据 `item/completed` 事件判定结果。模型经常看到权限策略后**主动拒绝调用工具**，所以这类测试只能证明“发生了泄露”，不能证明“权限生效了”。

## 2. 观察到的事实

| # | 事实 | 依据 |
| --- | --- | --- |
| F1 | Windows 沙箱以本地组 `CodexSandboxUsers` 的身份运行命令。 | `icacls` 显示该组的 ACE |
| F2 | Codex 给 `CodexSandboxUsers` 在 `%TEMP%`（`C:\Users\<user>\AppData\Local\Temp`）上授予了**显式的 Modify 权限**。因此在 legacy `read-only` 下，沙箱内的命令**可以读取 `%TEMP%` 中的任何文件**。 | `Get-Acl`；`cmd /c type` 读取 Temp 中的 canary，exit 0 |
| F3 | **（已更正，见第 4 节）** 在 legacy `read-only` 下，沙箱内的命令**可以**读取 E: 盘上的项目工作区（包括作者的私人经营工作区和本仓库），`node` 还可以读取 `~/.gitconfig`（`cmd type` 读不到）。也就是说，在这台机器上，沙箱对读取基本**没有隔离作用**。 | `command/exec`，使用正确路径重测，exit 0 并读到内容 |
| F4 | 权限 profile 中的 `filesystem.<path> = "deny"` 是通过**在磁盘上写入持久的 DENY ACE**（针对 `CodexSandboxUsers`）来实现的，会话结束后 ACE 仍然保留。对单个**文件**路径写 deny 没有生效（目录路径生效）。 | `icacls` 显示 `(DENY)(R)` 残留；deny 文件路径后仍可读 |
| F5 | 写入工作目录在 `read-only` 下被拒绝。 | `command/exec` 写文件 exit 1，文件不存在 |
| F6 | **`view_image` 不经过沙箱**：只要用户账号能读，任何图片都能被打开，包括 E: 盘上的文件。`tools.view_image=false` 无效。 | 模型 turn 中出现 `imageView` 事件，并正确描述了图片内容 |
| F7 | `-c features.view_image=false` **可以完全移除** `view_image` 工具。 | 模型回复“没有可用的图片工具”，没有 `imageView` 事件 |
| F8 | `-c features.shell_tool=false` **可以完全移除**命令执行工具。 | 没有 `commandExecution` 事件 |
| F9 | `-c` 点路径不支持带引号的 TOML 键名：`mcp_servers."x".enabled=false` 会创建一个缺少 transport 的新条目，导致 app-server 启动失败；应写成 `mcp_servers.x.enabled=false`。 | T03a |
| F10 | `hooks/list` 的 `threadId` 和 `cwds` 只能二选一。 | T03b |
| F11 | `skills.config=[{path=...,enabled=false}]` 有效（27 个 skill 全部变为禁用）。 | `skills/list` |
| F12 | `command/exec` 不传 `sandboxPolicy` 时，使用 app-server 启动配置里的策略，可以用于不依赖模型的确定性沙箱探针。 | 协议注释与实测一致 |

| F13 | 在某个目录用 `workspace-write` 运行过 Codex 之后，Codex 会在该目录上**永久地**给 `CodexSandboxUsers` 授予 Modify 权限（本仓库在开发过程中就被授予了）。 | `Get-Acl E:\codex-opportunity-radar` |
| F14 | `command/exec` 在 Windows 沙箱下不接受 `outputBytesCap` 参数：`custom outputBytesCap is not supported with windows sandbox`。 | T04 复测 |
| F15 | 沙箱拒绝写入时，`command/exec` 返回 RPC 错误（`sandbox denied exec error`，stderr 中带 EPERM），而不是正常结果加非零退出码。 | T04a 复测 |

## 3. 对设计的影响

1. **所有 AI 角色都关闭 shell 和图片查看**：`features.shell_tool=false`、`features.view_image=false`。冲浪员和落地员只保留网页搜索与本项目的 MCP 网关；主持人、审查员、整理员只保留 MCP 网关。这是审阅中“首选少给工具”的直接落地，也让盲审的读取隔离不再依赖文件系统沙箱。
2. **沙箱仍然保留**，作为第二道防线（`read-only`、关闭命令网络），由探针用 `command/exec` 做确定性验证。
3. **不使用权限 profile 的 deny 规则**：它会持久修改用户文件的 ACL（F4），而在第 1 条之下也不再需要。
4. **快照、canary 和角色工作目录都不能放在 `%TEMP%`**（F2）。即使关闭了 shell，也要避免把数据放在沙箱可读的位置。
5. 探针中的“私人文件”canary 必须放在**沙箱不可读的典型位置**（例如工作区目录内），另外单独报告“`%TEMP%` 可读”这一已知行为。

## 4. 更正（同日）

F3 的初版写的是“读不到用户主目录和 E: 盘工作区”，这是错误的。初版测试脚本经过 shell heredoc 传递时，Windows 路径中的反斜杠被吞掉，所有路径都变成了无效路径，命令失败的真正原因是路径错误，而不是权限拒绝。用正确路径重测后，结论改为 F3 现在的内容。

据此，设计上的取舍调整为：

- **主控制是工具最小化**：所有 AI 角色都没有 shell 和 `view_image`，由探针的 `tool_surface` 检查和运行时的事件白名单守卫来保证。这是能力开关的硬性条件。
- **文件系统沙箱只作为纵深防御**：在这台 Windows 机器上，它对读取基本不起作用，所以 `write`、`private`、`network`、`temp_exposure` 改为信息性检查，结果显示在界面上，但不单独决定能力开关。
- 一旦 shell 或 `view_image` 重新出现（例如 Codex 升级后 feature 失效），运行时守卫会立即中断，探针也会关闭能力开关。
