# T05c 实施报告 · Codex CLI 0.172.0

后端已登记 0.169.1 和 0.172.0。探针根据实际可执行文件的 `--version` 选择绑定，分别核对 CLI 生成的 schema、随项目分发的 schema 与登记指纹。每个版本有独立的 AJV、响应校验器和服务端消息索引。Windows 11 上真实 CLI 的能力结果仍待审查者实测。

## 版本、指纹与启动条件

| CLI 版本 | 绑定目录（相对于 `packages/codex-backend/protocol/`） | TS / JSON 文件数 | 固定 SHA-256 |
| --- | --- | --- | --- |
| 0.169.1 | `0.169.1/` | 784 / 329 | `63fc9ae6addbaafa02adc3571afff3c7f7e3f5c118a7347b6094eb6d662341f1` |
| 0.172.0 | `0.172.0/` | 800 / 331 | `b058122e541b0c5c1e1ea76675b37463c56e10396efb86878c9d8550e9764be5` |

用 Python 独立遍历两套完整生成物，逐文件比较统一换行后的原文。按正斜线相对路径排序，将每个 JSON 的路径、NUL、仅将 CRLF 换成 LF 的 UTF-8 原文、NUL 依次送入 SHA-256。新版新增 **16 个 TS 和 2 个 JSON**，修改 22 个 TS 和 38 个 JSON，无删除。新增 JSON 是 `ModelProviderDefaultSetParams` 和 `ThreadSearchPartialNotification`。其余变化还涉及账户更新、Bedrock 登录、模型发现、项目元数据、线程列表、实时语音及遥测要求。后端用到的变化列在下表。

- 探针将登记值写入 `pinned_schema_hash`，将 CLI 实际生成物的指纹写入 `schema_hash`。未登记版本只运行版本查询，`schema` 失败，报告写明版本和所需的绑定审查。其余检查为 `not_tested`，三项能力均关闭。
- launcher 把能力报告传入 backend。每次创建 app-server，包括禁用继承项后的替换进程，都会重新查询同一可执行文件的版本。与报告不符时以 `policy` 拒绝启动。探针的研究线程和 D2 线程也必须匹配最初核对指纹的版本。新建线程另核对 `thread.cliVersion`；恢复线程时该字段记录的是创建线程的历史版本。
- MCP 清单按页读完。用于 CLI 禁用覆盖的键按服务器名称生成，清单核验按名称和注册环境分别进行。单条旧式线程级注册沿用 T03a 的配置回读规则。对带环境的注册或同名多注册，清单仍列出的每条必须明确为 `disabled`；原先有配置的名称还必须回读到 `enabled: false`。线程只能有一条 `radar` 注册，还须通过连接状态和四项工具等既有检查。

## 逐项协议核对

以下文件均取自两版生成目录中的 `schema/`、`ts/` 或其 `v2/` 子目录。比较包括嵌入响应和通知的 definitions。

| 方法或通知 | 判定 | 协议差异与后端行为 |
| --- | --- | --- |
| `initialize`、`initialized` | 无影响 | 握手参数、响应和客户端通知结构一致，继续核对响应后发送就绪通知。 |
| `thread/start` | 已适配 | 参数一致；响应中的历史 turn 引入新版 ThreadItem、展示元数据和错误枚举。用当前版本校验响应，再核对新线程版本、审批、沙箱、cwd 和模型。 |
| `thread/resume` | 已适配 | 参数一致，响应有同样的历史结构变化。在线程清单返回前遇到带环境的历史网关调用，先记录环境，再与唯一网关核对，通过后才发送新工作单。 |
| `thread/read` | 已适配 | 参数一致，响应的嵌套类型同上。检查所有历史条目，核对线程 ID 后才读取目标 turn 状态。 |
| `turn/start` | 已适配 | 输入、effort 和 outputSchema 一致。响应内的 turn 按所选版本校验，对内嵌 items 执行同一白名单。 |
| `turn/interrupt` | 无影响 | 参数、空响应和中断终态语义一致。 |
| `config/read` | 收紧 | 请求一致。响应定义中的 `AppToolConfig.approvals_reviewer` 是新增字段，对应 TS 的 `AppToolsConfig`。顶层、应用级和链接级 reviewer 已存在于旧版。有效配置出现该键时只接受 null 或 `user`；字段省略也可接受。 |
| `mcpServerStatus/list` | 收紧 | 参数新增可选环境筛选，定向查询需同时给 serverName 和 threadId。清单查询不加环境或名称筛选，以便发现全部注册。响应的 `McpServerStatus.environmentId` 可省略或为 null。重复 radar、无法证明已阻断的继承注册均阻止 turn。 |
| `permissionProfile/list` | 无影响 | 请求、分页和 profile 响应一致。 |
| `hooks/list` | 无影响 | 参数和响应一致。线程前用 cwds，线程内用 threadId，清单告警或已启用 hook 继续阻止运行。 |
| `skills/list` | 无影响 | 参数和响应一致。按 cwd 查询并复核已启用项。 |
| `command/exec` | 无影响 | 请求、退出码、stdout、stderr 响应一致。探针继续使用最小命令参数以及命令结果和 canary 判定。 |
| `thread/started`、`turn/started`、`turn/completed` | 已适配 | 外层字段一致。内部 turn、items、错误枚举随版本变化；所有携带历史的通知都经过条目守卫。turn 事件仍核对线程、turn ID 和状态。 |
| `item/started`、`item/completed` | 收紧 | 通知外层和时间字段一致。先检查条目类型和网关环境，再用所选版本校验完整消息。 |
| `thread/tokenUsage/updated` | 无影响 | 用量字段一致，仅在实际收到通知时归一化 last 和 total。 |
| `error`、失败 turn 中的 `CodexErrorInfo` | 已适配 | 新增 API key、项目、组织三级支出上限，归入 quota，沿用调度暂停。新增 `bioPolicy` 沿用普通后端失败分类。 |
| `mcpServer/startupStatus/updated` | 收紧 | 新增注册作用域 environmentId。核对线程期间和核对后收到的启动或就绪通知，如出现其他服务器或与唯一 radar 不同的环境，拒绝继续。 |
| 其他 turn / item 通知 | 无影响 | diff、plan、moderationMetadata、输出增量、推理增量、自动审批复核通知及 MCP progress 的已用协议入口无变化。它们经过所选版本的消息校验，不产生工作单或成功回执。实时语音的 item 使用独立类型，本后端未启用实时会话。 |
| 服务端请求与其余新增入口 | 已适配 | MCP elicitation 请求增加注册环境，仍拒绝；执行、补丁、权限、用户输入与未知请求沿用各自的拒绝回复。直接调用 MCP 的 `McpServerToolCallParams` 新增可选环境，后端没有发起该 RPC。新增 `modelProvider/default/set` 没有调用方，`thread/search/partial` 仅在新版进入已知通知校验。 |

审批绑定将 `user` 定义为向用户路由审批。后端同时要求有效配置 `approval_policy="never"`、线程响应 `approvalPolicy="never"` 和 `approvalsReviewer="user"`，并拒绝服务端发来的审批请求。`auto_review` 和旧名 `guardian_subagent` 可以引入另一审批者，未知非空值也无法证明安全，均在发出 turn 前失败。此项判断依据是生成绑定和本地策略，真实 CLI 上的生效配置由审查者复测。

### guardThreadItems 白名单

两版的 `ThreadItem` 都有相同的 19 个类型。守卫覆盖 item 通知、turn 响应和通知、thread 响应和通知内的全部历史条目。

| 条目 | 判定 | 核对结果 |
| --- | --- | --- |
| `userMessage` | 无影响 | 类型与使用的内容字段一致，作为被动条目接收。 |
| `agentMessage` | 已适配 | text 与 phase 一致。`moderation.display` 从 action 结构改为 version 1 的 show、hide、block 联合类型，按所选 schema 校验；交卷仍从最终消息的 text 读取。 |
| `reasoning` | 无影响 | 类型及内容结构一致，保留被动条目处理。 |
| `plan` | 无影响 | 类型及文本结构一致，保留被动条目处理。 |
| `webSearch` | 无影响 | query、action、results 一致。仅 surfer 和 D1 可用，D2 与其他离线角色收到该条目即停用。 |
| `mcpToolCall` | 收紧 | 增加 environmentId。先核对 server 与工具名，再核对非空环境是否匹配线程的唯一 radar。null 表示线程级，缺字段兼容旧记录。异环境调用不能产生归一化的网关回执。 |
| 其余 13 种及未知条目 | 无影响 | 默认拒绝，继续覆盖命令、文件、图像、动态工具、子代理等能力。 |

## 自动化验证

在 Windows、Node 24.14.1、npm 11.11.0 上运行。使用仓库已有依赖、脚本化 Node CLI、实际 stdio 网关和写者。假 CLI 按测试版本返回 `--version`、复制对应 JSON schema，并在线程及工具条目中提供相应版本的字段。

| 命令 | 实际结果 |
| --- | --- |
| `npm test` | 最终退出 0。13 个测试文件，302 项通过，0 失败，0 跳过，耗时 315.59 秒。其中后端 192 项，0.169.1 和 0.172.0 各 96 项。 |
| `npm run build` | 退出 0，后端、网关和手动入口构建成功。 |
| `npm run typecheck` | 退出 0。 |
| `npm run lint` | 首轮指出两处宽松相等判断，改用严格比较后退出 0。 |
| `npm run format:check` | 退出 0。 |
| `npm run typecheck:renderer` | 退出 0。 |
| `npm run test:renderer` | 退出 0，1 个测试文件，7 项通过。 |

表驱动用例在两个版本下各执行一遍完整探针与后端集成流程，包括续跑、拒绝审批、网关提交、D2 门控、中断和进程树恢复。专项测试还把同一份畸形 `thread/search/partial` 发给两版客户端，验证旧版记录未知通知、新版触发协议错误；用两种互不兼容的历史消息展示结构验证响应校验器的缓存确实按版本隔离。

## 审查者在 Windows 11 的复测

在仓库根目录的 PowerShell 运行下列命令。使用两个新目录，放在系统临时目录之外，使探针能区分私人 canary 与临时目录 canary。默认使用 PATH 中的 CLI；需要指定安装时，先设置 `RADAR_CODEX_EXECUTABLE` 为目标 0.172.0 可执行文件。

```powershell
npm run build
New-Item -ItemType Directory -Force (Join-Path $PWD 'workspace') | Out-Null
$probeDir = Join-Path $PWD ("workspace/t05c-probe-" + [guid]::NewGuid())
$smokeDir = Join-Path $PWD ("workspace/t05c-smoke-" + [guid]::NewGuid())
npm run probe -- --workspace "$probeDir"
npm run smoke:codex -- --workspace "$smokeDir"
```

预期构建成功。探针的 `schema` 应显示 0.172.0、上述 `b058…4be5` 完整指纹和 `pass`。在 `$probeDir\capability-report.json` 中，两个 hash 应相等，`research`、`analysis`、`independent_review` 应均为 true，`d2_offline` 应为 `pass`。smoke 应输出成功的 radar 工具回执和 `TurnCompleted`，最后打印 `One synthetic submission verified` 并以 0 退出。
