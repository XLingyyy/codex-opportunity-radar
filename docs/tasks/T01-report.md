# T01 后端基础实施报告

T01 的 10 项验收标准已在 Windows 上通过。最终版本在 Node 24.14.1 和 Node 22.0.0 上分别运行了同一套 38 个测试，两次均全部通过。测试使用合成资料、本地文件和 stdio 子进程。真实 Codex 会话、桌面界面和公开采集器均留在各自后续任务。

## 交付内容

| 位置 | 实际交付 |
| --- | --- |
| 根目录 | npm workspaces、依赖锁、TypeScript strict / ESM、构建项目引用，以及 build、typecheck、test 入口。测试先构建四个包，子进程直接使用交付的 JavaScript 入口。 |
| `packages/contracts` | 事件 envelope、manifest、身份与租约、阶段与冲浪结束状态、L0–L4 分项核验、来源观察、主张、四类数字记录、证据 ACK 的运行时 schema 和类型。定义了 RadarApi、CodexBackend、CapabilityProbe。 |
| `packages/core` | 提供 append、readFrom、replay 和 getByIdempotencyKey。JSONL 在单写者锁内追加，每条记录经文件同步后才确认，manifest 通过临时文件替换。重放可重建机会列表、run 与阶段、证据、租约、缺口、人工待办与决策。 |
| `packages/gateway` | 四个工具共用可独立测试的调用函数，stdio 入口只处理 MCP 传输和绑定。校验输入边界、归属、现行租约、阶段、证据引用、URL、幂等和速率。完成申请仅追加事件。 |
| `packages/mock-api`、`fixtures` | 内存 RadarApi、标记为 synthetic 的工作台数据和独立的投影预期值。数据覆盖 01–07，包括五个机会、冲浪员分工与缺口、冻结快照、主张与冲突、盲审对照、带未知值的机会卡、完整运行配置、能力报告和四个人工待办。补料示例含合成缩略图和人工确认标识。 |

**前端入口。** 从 `@radar/mock-api` 导入 `createMockApi()`。导出的 `workbenchRunId` 对应整理中的 RUN-0412，`playbackRunId` 对应正在冲浪的 RUN-0411。订阅后者会依次看到覆盖进度、待核验证据、冲浪交卷和圆桌启动。多个订阅者共享进度，最后一个取消订阅时停止计时，再订阅可以续播。只读查询返回独立的数据副本。

**编排器入口。** 先向同一工作区登记机会（深挖时）、`RunCreated`、当前阶段和 `LeaseGranted`，释放写锁后启动 `node packages/gateway/dist/stdio.js`。启动环境中的 `RADAR_WORKSPACE_DIR` 指向工作区，`RADAR_BINDING` 是包含 workspace_id、run_id、stage_id、role、worker_id、attempt_id、lease_generation 的 JSON。worker_id 表示稳定的工作槽，重试时更新 attempt_id 和租约代次。每次工具调用都会重新读取已提交的阶段与租约。当前工具开放给冲浪阶段的冲浪员和落地调查阶段的落地员。

## 实施选择与范围

- 业务事件以 JSONL 为准，manifest 记录格式和进度。manifest 落后时由完整日志补齐，领先、版本不兼容或完整记录损坏时拒绝打开。最后一条缺换行的记录会先原样写入并同步到 `quarantine-<UUID>.bin`，然后才截断原日志。
- 锁冲突直接报错。检测到同机持锁 PID 已不存在时报告陈旧锁。恢复步骤是停止该工作区所有写入者、确认无人持锁、将 `writer.lock` 移到旁边留档，然后重新打开工作区。此选择避免并发恢复时误删新锁。每次 stdio 工具调用持锁至事务结束，便于编排器在两次调用间续租或取消运行。
- 证据提交事件的 UUID 同时用作 evidence_id 和 submission_id。其 seq 和 recorded_at 分别提供 commit_seq 和 committed_at。committed_at 为程序在写入时分配的逻辑提交时间，回执另行等待文件同步成功。模型声称的观察时间保存在 claimed_observed_at；尚未采集时，程序 observed_at 保持 null。
- 四个包以外没有增加产品模块。依赖用途随本报告交付，供审查和后续 PR 引用。本次没有 commit 或 push。

## 新增依赖

| 直接依赖 | 锁定版本 | 用途 |
| --- | --- | --- |
| zod | 4.6.7 | 契约与工具参数运行时校验，生成 MCP 输入 JSON Schema。 |
| @modelcontextprotocol/sdk | 1.32.2 | 官方 MCP server、stdio transport 和用于协议集成测试的 client。 |
| typescript | 5.9.3 | 严格类型检查、ESM 与声明文件构建。 |
| @types/node | 22.20.7 | 以 Node 22 类型检查文件、进程和 stdio 接口。 |
| vitest | 3.2.7 | 单元与集成测试，使用假计时器验证演播和取消订阅。 |

工作区包通过 `@radar/contracts`、`@radar/core` 复用实现。Vitest 的传递依赖 Vite 限定在 6.x，锁定 6.4.6，以保持 Node 22.0.0 可运行。Node 22.0.0 Windows 二进制只在仓库内临时用于兼容性复验，不列为项目依赖。复验用的二进制及 npm 缓存保存在 Git 已忽略的 `node_modules/.t01-verification-cache/`，不进入交付文件。依赖安装使用 npm 公共注册表，缓存、临时目录和 npm 用户配置路径均定向到仓库内。

## 验收结果

| 标准 | 已执行的检查 | 结果 |
| --- | --- | --- |
| 1 | 连交两条证据，核对 ACK 形状与连续 seq，关库重开后读取两条记录 | 通过 |
| 2 | 同键相同内容及字段换序均返回原回执，更换内容或工具报幂等冲突 | 通过 |
| 3 | 拒绝请求参数夹带归属、服务端时间或核验字段；换代后拒绝旧绑定，stdio 已连接客户端同样生效 | 通过 |
| 4 | 拒绝单字段超长、UTF-8 字节总量超限、含凭据或签名的 URL、私网与回环地址以及非法协议 | 通过 |
| 5 | 子进程完成持久提交后仅通知测试进程已到达同步点，业务 ACK 未交付即强制终止。离线处理残锁后重试，证据 ID 与 seq 对应原记录，证据总数为 1 | 通过 |
| 6 | 含半个 UTF-8 字符的尾段逐字节隔离，有效记录可重放，后续追加序号连续 | 通过 |
| 7 | 活跃写入者排他，陈旧锁拒绝自动接管，按报告步骤离线移走后可写 | 通过 |
| 8 | 合成事件写入 JSONL 后重新打开，与独立 fixture 对照机会顺序、最近 run、各阶段、覆盖、核验计数、数字类型和待办状态 | 通过 |
| 9 | RadarApi 的全部 10 个方法有冒烟测试，另测多订阅、取消、恢复、数据副本和材料确认 | 通过 |
| 10 | 根目录三个验收命令 | 通过 |

| 最终命令 / 环境 | 结果 |
| --- | --- |
| `npm test`，Windows Node 24.14.1、npm 11.11.0 | 退出 0，5 个测试文件，38 通过、0 失败、0 跳过。contracts 3、core 6、gateway 24（其中 stdio 与进程中断 2）、mock-api 5。 |
| `npm run typecheck` | 退出 0，包括实现与测试。 |
| `npm run build` | 清理 TypeScript 构建输出后全量构建，退出 0。 |
| `node node_modules/vitest/vitest.mjs run`，Windows Node 22.0.0 | 退出 0，同一组 38 个测试全部通过，包含实际 stdio 握手、工具列表、提交和按 ID 回读。 |
| 浏览器打包冒烟 | 用已安装的 esbuild 以 browser 平台从包入口打包 createMockApi，成功生成一个内存 bundle；未启动 Electron。 |

**实施期间的失败。** 首轮类型检查和构建发现网关提交对象不能直接断言为 JSON，已改为运行时解析。首次完整测试为 33/35 通过。Windows 的追加句柄执行 ftruncate 返回 EPERM，已在同一把锁内改用可截断的句柄并同步。另一个失败是进程中断测试误把 IPC 消息的可选第二参数也纳入断言，已改为检查同步点值。集成测试对 SDK 返回值、补入 ACK 契约后对回执联合类型的窄化也曾导致 typecheck 失败，现按契约解析回执。一次附加浏览器打包命令在 PowerShell 中因引号转义失败，改从标准输入执行后通过。上表为修正后的最终结果。

## 已知边界与审查事项

- 本次验证了 Windows 上的真实进程中断和重启。整机断电、POSIX 文件系统和网络盘尚未实测。Node 在 Windows 上缺少可移植的目录 fsync，文件同步与 manifest 恢复均已覆盖。审查者可据 G2 结果决定是否保留 JSONL 为下一阶段的主存储。
- 当前以整份日志重放获得网关授权状态，适合本任务的基础实现。高并发时锁冲突会显式报错，可用原幂等键重试。并发排队、常驻单写者和大日志索引由后续编排器结合负载决定。
- 本版参数为每次工具输入最多 16 KiB，每个角色的单个工作槽每 60 秒最多 30 次新提交；重试原回执不另计数。限流按已保存时间戳计算，受系统时钟调整影响。这些阈值和锁冲突重试策略供编排器接入时复核。
- URL 校验在本地检查协议、凭据、主机名与 IP 字面量。域名解析后的地址、重定向和实际访问结果属于后续采集器。能力检查和核验结果均为合成示例，本次只验证本地 G2 提交通道。
