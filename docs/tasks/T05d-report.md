# T05d 首次运行修复报告

发现模式下，主持人交卷通过校验后即可从 `Run.research` 读取主张、冲突和定向查缺。盲审连续两次交卷无效时，已登记的主持人结果和冻结快照仍然可读。桌面 API 已提供 `retryStage(run_id)`。使用旧版失败事件的回归测试已验证，重新交卷后可以继续揭盲、整理、落地调查，最终到达 `awaiting-decision`。

## 逐项验收

| 项 | 实现和验证结果 |
| --- | --- |
| 1　审查员判断 | 每个问题必须提供 `assumptions`，上限 32 条，每条沿用 `Note` 的长度限制。测试覆盖有假设的推断通过、缺字段或空数组的推断失败，以及有两个不同域名且无反对证据的交叉支持通过。域名不足或有反对证据时分别报错。整理员工作单保留假设，揭盲后的对照行通过 `reviewer_assumptions` 提供对应依据。旧版已登记的审查员结果在读取时补空数组。见[角色契约测试](../../packages/core/test/role-contracts.test.ts)和[调度测试](../../packages/core/test/scheduler.test.ts)。 |
| 2　具体且有上限的校验反馈 | schema 失败时按字段和数组下标收集 schema 问题。取得合法结构后，一次检查引用、角色规则、数字和链接。每组 `detail` 按行列出问题，一次最多 20 条。测试在同一交卷中触发四组错误，检查 `questions[topic=demand]: inferred requires assumptions` 等明细，并用 30 条主张验证上限。特殊标记出现在自由文本、无效引用和未知字段名中，均未进入诊断。见[校验器](../../packages/core/src/validation.ts)和[角色契约测试](../../packages/core/test/role-contracts.test.ts)。 |
| 3　重试工作单 | 调度器按运行、阶段、工作员、变体和轮次定位前次失败的校验事件，将 attempt ID 和逐行失败项写入 `previous_validation`。测试逐项比对原事件和重试工作单，并核对 `untrusted_fields`。旧运行恢复时，工作单保留当时记录的诊断粒度。见[调度测试](../../packages/core/test/scheduler.test.ts)。 |
| 4　圆桌提前投影 | 主持人结案时发布主张和冲突。回归逐步核对盲审待提交、失败、用户重试、已提交但尚未揭盲、已揭盲五种状态。待提交和失败时 `review = null`，整理员交卷前 `card = null`。已提交但尚未揭盲时 `revealed = false`，对照数组为空。旧研究视图缺少 `review_status` 时按 `submitted` 读取。见[研究投影](../../packages/core/src/role-data.ts)和[研究视图契约](../../packages/contracts/src/api.ts)。 |
| 5　失败阶段重试 | 桌面主进程、IPC 和 preload 已接通。仅在运行和阶段均失败，且同一任务已经用完自动校验重试时接受请求。每次追加 `StageRetryRequested`，重新获得首次交卷和一次 invalid 重试。每阶段可由用户重试三次，第四次报“该阶段已重试多次，请检查失败原因”。测试覆盖运行中、无失败阶段、普通执行失败、跨重启计数、请求落盘后尚未启动便重开，以及 D2 失败后单独恢复 D2。见[调度器](../../packages/core/src/scheduler.ts)、[重放逻辑](../../packages/core/src/schedule-view.ts)和[调度测试](../../packages/core/test/scheduler.test.ts)。 |
| 6　开放发现 | 发现模式接受省略、空字符串和纯空白主题，工作单使用 `{ topic: null }`。桌面和 mock-api 共用机会登记函数，标题取登记时刻的北京时间日期，格式为“开放发现 · YYYY-MM-DD”。测试核对北京时间午夜前后一秒、有主题的旧配置、深挖模式的机会 ID 和实际冲浪工作单。见[配置测试](../../packages/contracts/test/domain.test.ts)、[mock-api 测试](../../packages/mock-api/test/api.test.ts)和[机会登记](../../packages/core/src/workbench.ts)。 |
| 7　首次运行事件形状 | `recovers the first-run discovery timeline after two invalid blind reviews` 使用合成的“随机”主题、两名冲浪员、49 个来源、5 个渠道、12 条买方证据、14 条反证。第一轮冻结快照，主持人成功，盲审两次 invalid。另一份仓库内测试工作区用旧版 `Incomplete review judgments` 事件重开。测试将时钟推进一天后调用重试，核实盲审工作单的主持人输入为空、快照 ID 一致，合法推断交卷后抵达待决策。最终重开同一目录，完整运行投影相等，原事件前缀逐条相等，冻结事件和主持人启动各一次。见[回归夹具及断言](../../packages/core/test/scheduler.test.ts)。 |
| 8　验收命令 | 命令结果见下表。渲染层类型检查有 10 处诊断，按任务分工由审查者处理。 |

## 命令结果

| 命令 | 最终结果 |
| --- | --- |
| `npm test` | 通过，前置构建通过，13 个文件，309/309，退出码 0 |
| `npm run typecheck` | 通过，退出码 0 |
| `npm run lint` | 通过，退出码 0 |
| `npm run format:check` | 通过，退出码 0 |
| `npm run typecheck:renderer` | 失败，npm 退出码 1，TypeScript 子命令退出码 2。4 个文件共 10 处诊断 |
| `npm run test:renderer` | 通过，1 个文件，7/7，退出码 0 |

首次运行根测试时，301/302 通过，唯一失败的是仍要求发现模式的空主题失败的旧配置断言。该断言已按新契约更新，并补测深挖缺少机会 ID 仍然失败。首次运行新增的重放夹具时，测试辅助函数重开了原始失败目录，现已改为重开实际恢复的工作区。角色契约与调度测试单独复测共 62/62 通过。

## 渲染层交接

| 类型检查位置 | 审查者需要的改动 |
| --- | --- |
| `OpportunityView.tsx:283`（TS18047） | 读取盲审模式前处理空 `review`。在失败阶段的操作区接入 `retryStage(run_id)`，按返回的 Run 刷新，展示 API 返回的拒绝原因。 |
| `tabs/Roundtable.tsx:129, 134, 140, 141, 144, 148`（TS18047） | 圆桌先展示主持人结果。盲审面板按 `review_status` 展示待提交、失败或已提交。拿到 `review` 后读取模式和时间，揭盲后再展示对照及审查员假设。 |
| `tabs/Card.tsx:7`（TS2339）、`:22`（TS7006） | 从非空 card 类型取得 `numbers` 元素类型，使假设列表回调恢复类型推断。整理员交卷前显示等待状态。 |
| `tabs/Simple.tsx:7`（TS18047） | 读取 `launch_plan` 时处理空 card，沿用待落地调查视图。 |

[新建运行对话框](../../apps/desktop/src/renderer/NewRunDialog.tsx)的主题提示可以标明“选填，留空开放探索”。表单的参数错误分支仍有“请填写调研主题”文案，其他参数无效且主题留空时会误报。阶段校验明细可从 `OutputValidated.checks` 的失败项按行展示。

## 运行口径

重试次数按阶段累计，自动校验重试按工作员、变体和轮次计数。重开已失败阶段时，沿用原有时间额度的余额，扣除已使用的运行和活动时间；终态等待用户操作的空闲时间不占用剩余额度。本次复测使用仓库内合成事件、假 worker 和假 stdio app-server。未运行真实 Codex、安装依赖、修改渲染层或执行 Git 提交、推送。
