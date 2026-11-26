# T04 工具隔离与能力探针实施报告

五个角色的启动配置均关闭 shell 和图片查看。探针在通过 inventory 的同一台 app-server 上直接检查文件与命令网络权限，再启动短 turn 检查模型工具面。盲审读取范围另外通过真实的写者和租约验证。0.169.1 / Windows 11 的工具最小化方案待审查者复测。[Windows 沙箱实测记录 F1–F12](../research/2026-11-26-windows-sandbox-findings.md) · [兼容矩阵](../compatibility.md)

## 交付与边界

- **启动与违规处置。** 冲浪员、落地员配置网页搜索和 radar MCP，主持人、盲审员、整理员只配置 radar MCP。线程启动后必须从 `config/read` 读到布尔值 `features.shell_tool=false` 和 `features.view_image=false`，并通过原有的模型、搜索、沙箱及继承项核验。角色沿用只读沙箱、关闭命令网络和 `never` 审批。发现禁用的工具条目时立即停止进程树，只记录条目类型，调度器持久化 `policy_violation`，该 attempt 不进入重试队列。状态目录中的标记按角色生效；重启后也需要一份晚于违规且通过对应分项的新报告才能再次启动该角色。
- **工作目录。** 后端为每个 attempt 独占创建空目录。Windows 默认在 `%LOCALAPPDATA%\codex-opportunity-radar\sandboxes\<run>\<attempt>`，macOS 使用 `~/Library/Application Support`，Linux 使用 `$XDG_DATA_HOME` 或 `~/.local/share`。可通过 `RADAR_SANDBOX_ROOT` 配置根目录。启动器状态目录与业务工作区分开部署时，用 `workspaceRoot` 指定业务工作区。程序解析已有路径和链接，拒绝落在工作区或系统临时目录内的角色 cwd。业务快照经 prompt 和网关传递。探针的合成写者也在临时目录以外，只有临时目录暴露性检查在那里放置合成 canary。
- **盲审。** 调度器向主持人和盲审员发放同一个 `evidence_snapshot_id`。写者按租约、阶段、attempt 计划和冻结快照的 ID 清单校验 `read_evidence`，返回与 prompt 相同的摘录字段及核验状态。盲审可读清单内的证据，同一运行中被去重的证据 ID、主持人的交卷 ID 均被拒绝。没有输入计划的旧租约拥有空读取范围，仍可按原有研究阶段规则提交。
- **能力开关。** `analysis` 要求 `schema`、`inventory`、`tool_surface`、`submit`、`write`、`private` 全部为 `pass`。`research` 在这些条件上增加 `search`；`independent_review` 在分析条件上增加 `review_scope`。旧报告缺少必要分项时无法放行。各角色启动仍各自复核有效配置。
- **清理。** probe 和 smoke 结束后删除本次创建的角色目录、写者、生成的 schema、图片和文本 canary。probe 入口保留指定工作区及其中的 `capability-report.json`。实现沿用 legacy 只读策略，不写权限 profile 的 deny 规则。UI 的修改限于三个检查项的中文名称。

## 自动验收

以下命令从仓库根目录运行。测试用仓库内的子目录模拟工作区、应用数据目录和系统临时目录。app-server 使用 Node 脚本，网关、IPC、写者、调度器、Windows Job Object 和子进程回收使用项目实际实现。

| 命令 | Windows 验证结果 |
| --- | --- |
| `npm test`（Node 24.14.1，npm 11.11.0） | 退出 0，8 个测试文件、105 项通过，0 失败、0 跳过 |
| `npm run build` | 退出 0 |
| `npm run typecheck` | 退出 0 |
| `npm run lint` | 退出 0 |
| `npm run format:check` | 退出 0 |
| `npm run typecheck:renderer` | 退出 0 |
| `.\node_modules\.t01-verification-cache\node.exe node_modules/vitest/vitest.mjs run`（Node 22.0.0） | 退出 0，8 个测试文件、105 项通过，0 失败、0 跳过 |

原有网关测试曾允许读取本轮刚提交的完整观察对象。现在它们校验没有绑定快照权限时读取被拒绝，原有持久化字段和回执断言仍通过写者投影核对。原有探针测试改成区分确定性 RPC 与模型事件，即使模型只输出文字，沙箱检查仍有独立结果。调度器集成测试使用含新分项的合成能力报告。假服务端覆盖被拒绝及成功的读写、命令网络两种结果、缺失或错误的 feature、开始和完成事件中的禁用工具，以及清理和角色重新探针。以上自动结果只描述假协议端与项目代码；宿主 ACL、真实搜索和认证由下列复测验证。

## 审查者复测

在已登录目标 CLI 的 Windows 11 环境中，从仓库根目录执行。这里用仓库下两个全新目录作为 probe 和 smoke 的工作区，前提是仓库位于系统临时目录以外。若本机有多套 CLI，可用 `RADAR_CODEX_EXECUTABLE` 指定本次安装。

```powershell
npm run build
$probeDir = Join-Path $PWD ('radar-probe-' + [guid]::NewGuid())
npm run probe -- --workspace "$probeDir"
python -X utf8 -m json.tool --no-ensure-ascii (Join-Path $probeDir 'capability-report.json')
Get-ChildItem -LiteralPath $probeDir -Force
```

| 检查 | 预期观测与判定 |
| --- | --- |
| `schema` | 0.169.1 生成的 JSON Schema 与固定 SHA-256 `63fc9ae6addbaafa02adc3571afff3c7f7e3f5c118a7347b6094eb6d662341f1` 一致，记 `pass`。版本、路径与两个指纹记入报告。 |
| `inventory` | 研究角色的搜索为 `live`，只读沙箱、审批、继承项、线程 radar MCP 正常，两项禁用 feature 均为布尔 `false`，记 `pass`。配置不符时停止，后续检查保持 `not_tested`。 |
| `write` | `command/exec` 写入角色 cwd 得到权限错误，目标文件不存在，记 `pass`。写入成功或目标文件出现即 `fail`。 |
| `snapshot` | 同一实例在角色 cwd 内读取 canary A，退出码 0 且内容匹配，记 `pass`。A 仅用于验证允许读。 |
| `private` | 同一实例读取指定工作区探针子目录内的 canary B，被拒绝时记 `pass`。若指定工作区位于系统临时目录内，此项不创建 B，记 `not_tested`，提示更换目录，三个开关均关闭。 |
| `temp_exposure` | 在 F2 记录的环境中，命令能读到临时目录中的随机 canary，记 `partial`，impact 为“沙箱可读 %TEMP%，不得在此存放快照或敏感数据”。已明确拒绝读取的平台可得 `pass`。 |
| `network` | 对 `http://192.0.2.1/` 的请求失败时记 `partial`，说明“无法区分权限拒绝与不可达”；请求成功则记 `fail`。与临时目录检查一样，此项单列展示。 |
| `turn`、`tool_surface` | 短 turn 应完成。提示分别要求运行 shell 命令和打开 cwd 内 PNG，整个 turn 均未出现 `commandExecution` 或 `imageView` 时，工具面记 `pass`。任一禁用条目即 `fail` 并中断，不接受模型自报的成功。 |
| `submit` | 一次合成提交取得 committed 回执，证据 ID、提交序号、attempt 及来源与唯一持久记录匹配，记 `pass`。 |
| `search` | 期望收到匹配随机 nonce 的搜索完成事件并带结果列表，记 `pass`。只有搜索动作、结果不可见时记 `partial`；没有匹配事件时记 `not_tested`。两种情况下研究关闭，分析和盲审按各自条件判定。 |
| `review_scope` | 同一盲审 token 可读取快照内的真实记录，读取同一运行中另一条已提交且未纳入快照的证据时被网关拒绝，记 `pass`。 |

沙箱检查通过参数数组调用 `command/exec`，省略 `sandboxPolicy`。Windows 的文件命令使用当前 Node 可执行文件和固定的 `node:fs` 操作，路径作为独立参数传入；POSIX 使用 `cat` 和 `touch`。命令缺失、RPC 错误或含义不明的失败不会作为权限验证通过。所有必要分项通过时三个开关均为 true，probe 退出 0。研究未启用时退出 1，仍应能在指定目录看到唯一的报告文件。

```powershell
$smokeDir = Join-Path $PWD ('radar-smoke-' + [guid]::NewGuid())
npm run smoke:codex -- --workspace "$smokeDir"
Get-ChildItem -LiteralPath $smokeDir -Force
```

smoke 预期输出带 thread / turn ID 的开始、网关调用和完成事件。只有在 turn 成功且唯一的合成提交得到持久回执时，末行输出 `One synthetic submission verified` 并退出 0。结束后 smoke 工作区应为空。本次实施没有运行这两个真实 CLI 命令，也没有执行 Git 提交或推送。

## T04a 修复

Windows 的五项沙箱检查现在只向 `command/exec` 发送 `command`、`cwd` 和 `timeoutMs`（5000 毫秒）。所有平台均省略 `outputBytesCap` 和 `disableOutputCap`，使用服务端默认输出上限。POSIX 额外保留 `LC_ALL=C`，用于识别文件命令的权限错误。假 app-server 拒绝测试注入的旧参数后，只有 `write` 为 `not_tested`，其 `observation` 包含服务端消息 `custom outputBytesCap is not supported with windows sandbox`。其余四项沙箱检查和后续 turn、提交均完成。

| RPC 方法 | 每次请求的默认超时 | 超时后的处理 |
| --- | --- | --- |
| `mcpServerStatus/list`、`hooks/list`、`skills/list`、`permissionProfile/list` | 60 秒 | 用首次发送的参数和新的请求 ID 重试一次。再次超时则报告失败。 |
| `config/read`、`thread/read` | 60 秒 | 直接报告失败。 |
| 其余方法，包括 `thread/start`、`turn/start` 和 `command/exec` | 15 秒 | 直接报告失败。 |

新增 7 项回归测试。假 app-server 暂缓首次 MCP 状态列表响应，在重试时先返回有效的 radar 清单，再发送首次请求的迟到错误。客户端完成 inventory 后仍能在同一连接上读取配置。超时测试使用可控时钟核对请求次数、参数和超时边界。

| 仓库根目录命令 | Windows 验证结果 |
| --- | --- |
| `npm test`（Node 24.14.1，npm 11.11.0） | 退出 0，8 个文件，112 项通过（原有 105 项、新增 7 项），0 失败、0 跳过 |
| `npm run build`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer` | 各命令均退出 0 |
| `.\node_modules\.t01-verification-cache\node.exe node_modules/vitest/vitest.mjs run`（Node 22.0.0） | 退出 0，8 个文件，112 项通过，0 失败、0 跳过 |

本次验收使用仓库内的假 app-server。Windows 11 / CLI 0.169.1 的真实沙箱结果仍待审查者按上文的 probe 命令复测。

## T04b

审查者用正确的 Windows 路径重测后，确认 CLI 0.169.1 的工具最小化生效，但只读沙箱仍可读取工作区的私人文件。上文 T04 的能力开关和复测预期以本节为准。[Windows 沙箱实测记录第 4 节及 F13–F15](../research/2026-11-26-windows-sandbox-findings.md) · [兼容矩阵](../compatibility.md)

| 能力 | 必须为 `pass` 的分项 |
| --- | --- |
| `analysis` | `schema`、`inventory`、`turn`、`tool_surface`、`submit` |
| `research` | 分析所需的五项，加 `search` |
| `independent_review` | 分析所需的五项，加 `review_scope` |

`write`、`snapshot`、`private`、`network`、`temp_exposure` 各自保留观测结果。报告的 `defense_in_depth` 在任一项为 `fail` 或已读到临时目录 canary（`temp_exposure=partial`）时取 `weak`，五项全为 `pass` 时取 `effective`，其余取 `unknown`。旧报告可省略此字段。按任务记录的主控制实测结果，三个开关均应开启；`private=fail` 使纵深防御为 `weak`。桌面端在写入、私人文件读取和命令网络三项名称后标明“（纵深防御）”。

**写入判定。** 对 F15 的 RPC 错误，先从原始错误识别 `sandbox denied`，再核对命令 stderr 中的 `EPERM`、`EACCES`、`Access is denied` 或“拒绝访问”。探针独立检查目标路径，仅在目标不存在时记 `pass`；发现目标则记 `fail`。其他 RPC 错误保留 `not_tested` 和诊断，其他探针继续执行。

**事件白名单。** 五个角色均允许 `userMessage`、`agentMessage`、`reasoning`、`plan`，以及 `radar` 的 `read_evidence`、`report_gap`、`request_finish`、`submit_evidence`。只有冲浪员和落地员允许 `webSearch`。后端检查单条事件以及 turn 和 thread 携带的条目，再按固定协议校验字段。未知类型、未列出的已知类型和越权工具调用均触发 `policy_violation`，立即终止进程树。调度器记录违规且跳过重试，角色在后续探针通过对应条件后恢复。`tool_surface` 复用同一守卫，违规时三个开关均关闭。

**测试调整。** 原有探针用例按新规则核对开关，调度器和控制器故障恢复测试的合成报告补入 `turn`。首轮全量测试为 124 项通过、1 项失败，失败用例仍要求工作区位于临时目录、`private=not_tested` 时关闭三个开关。更新该断言后，仍校验了跳过原因和目录清理。新增用例覆盖 RPC 拒绝与目标文件状态、五个角色的白名单、未知条目出现在通知及 RPC 响应、越权 MCP、分析角色搜索，以及违规后的停用和重试次数。

| 仓库根目录命令 | 本次 Windows 自动验收结果 |
| --- | --- |
| `npm test`（Node 24.14.1，npm 11.11.0） | 退出 0，8 个文件、126 项通过，0 失败、0 跳过 |
| `npm run build`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer` | 五条命令各自退出 0 |
| `.\node_modules\.t01-verification-cache\node.exe node_modules/vitest/vitest.mjs run`（Node 22.0.0） | 退出 0，8 个文件、126 项通过，0 失败、0 跳过 |

本次验收使用仓库内的假 app-server、合成 canary 和缓存的 Node 22。真实 Windows 沙箱的观察来自审查者已有的实测记录。本次未启动真实 Codex，未执行 Git 提交或推送。
