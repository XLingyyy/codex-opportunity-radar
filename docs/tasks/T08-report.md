# T08 经营参数与 D2 单独重算报告

## 方案与取舍

按机会保存一套可编辑的试验参数。每次保存追加完整快照，每次 D2 启动时绑定一个版本。用户可以选中同一机会中的一次运行，用当前参数和那次运行已经完成的 D1、机会卡、证据范围及规则重新整理单位经济。决策和运行阶段沿用原记录。

| 设计决定 | 依据与取舍 |
| --- | --- |
| 每个机会独立保存 | 一份报价、一次交付的人工和一个观察期的可触达量属于具体服务。工作区默认值容易被误用到另一个机会。显式记录零，省略尚未取得的输入。 |
| 每项一个整数，区分 `estimate` 和 `measured` | 用户可以先填试验假设，再用实测数据保存新版本。区间录入还需要定义上下界是否对应同一服务范围。本版保留版本间的试验差异，公共证据已有的多候选情景上下界仍可计算。 |
| 全量替换、按版本检查并发 | 完整快照同时表达修改和删除，也能恢复报价适用范围。保存和重算都要求提交调用方读到的版本，避免两个窗口静默覆盖，或使用用户尚未看过的参数。 |
| 终态运行上单独发起一个 D2 attempt | 失败阶段重试有独立的状态、次数和预算语义。复用它会混淆“修复失败”和“用另一组参数试算”。另建整条 run 又会重复上游工作。新入口使用原调度器、同一 run 和新的租约，只启动一次 D2。 |
| 中间结果由程序传递 | 18 行输入中有 5 行引用前置公式。原逻辑把每行当作独立输入，用户即使补齐原始数据，模型仍会遇到无法合法引用的净贡献或总工时。对有经营参数的 D2，程序把前两个公式的结果传给后三个公式。允许模型自报中间结果会绕过来源校验。 |

## 实现与约束

1. **工作区与角色隔离。** `OperatingParametersSaved` 写入机会的事件流，事件 ID 即版本。报价范围、交付物、参数值和依据类别属于快照。程序仅在该机会的 D2 工作单中提供 `operating_scope`，并将整个字段列入 `untrusted_fields`，其中包括计价单位和交付物两项自由文本。其他角色的工作单不读取这份快照；重算也不会把旧 D2 产物重新装入工作单。桌面主进程继续排除仓库、应用和临时目录作为工作区。参数持久化沿用工作区事件存储，正式程序不会为工作单落盘另存副本。桌面日志只接收事件类型、ID 或错误类别。含参数的 D2 使用临时会话（`ephemeral`），工作单通过 stdio 发送，策略标记及诊断使用程序生成的文本。[调度器](../../packages/core/src/scheduler.ts) · [桌面主进程](../../apps/desktop/src/main/host.ts) · [后端](../../packages/codex-backend/src/backend.ts)
2. **引用与自由文本。** D2 通过 `param_id` 引用用户参数，每个 ID 与对应的原始公式输入同名。每个 `user_param` 候选必须同时匹配已绑定快照中的输入名、引用、数值和单位。参数以公式单位录入，`conversion` 必须为 `null`。公开证据继续使用原有换算白名单。含参数的 D2 先通过原有自由文本数字和链接校验，正式产物的 `notes` 固定为空，`missing_user_inputs` 由程序生成。这样也能处理数字以外的复述，例如交付物名称。结构化候选保留契约要求的 `value`，指标的假设说明对私人输入只记录输入名及其引用。[D2 校验](../../packages/core/src/validation.ts)
3. **数字分类与缺口。** 用户自报的“实测”和“估计”均保存在原参数版本中；两者都不会自动生成机会卡的观测价格或提升证据等级。五个公式的有效输出均为 `scenario`。有多个候选时按情景端点计算。缺项、零除数、不成立的回收条件或超出安全整数范围的结果会生成 `unavailable`、空数值和具体缺口。下游能追溯到缺少的原始输入。机会卡的人工收益分档使用程序得到的情景下界。[指标引擎](../../packages/core/src/metrics.ts) · [卡片投影](../../packages/core/src/role-data.ts)
4. **重放与历史。** `AttemptStarted.parameter_version` 固定本次使用的快照，`economics_recalculation: true` 标识单独重算。保存新版本不会改变运行中 attempt 的校验依据。成功交卷作为新的 `AttemptSettled` 追加，卡片采用最近一次通过校验的 D2；失败只进入历史。旧 attempt 缺少版本时按空参数重放，沿用原来的指标解释。历史以开始顺序倒序返回，可以从任意历史项取回当时的参数。[事件与投影](../../packages/core/src/projection.ts)
5. **主进程校验。** 固定 IPC 通道同时校验发送页面、参数元组和返回值。机会 ID、版本、参数键、单位、整数范围、依据枚举、重复键、数组长度、作用域字段和文本长度均有约束。非法输入返回固定错误，无需回显用户内容。[参数契约](../../packages/contracts/src/operating-parameters.ts) · [主进程 IPC](../../apps/desktop/src/main/ipc.ts) · [preload](../../apps/desktop/src/preload/index.cts)
6. **调度和权限。** 允许在 `awaiting-decision` 或已登记决策的 `completed` 运行上重算，前提是该运行的 D1 已完成。已取消、失败、仍在执行、跳过公开调研的运行不能通过这个入口重算。允许选择同一机会较早的一次合格运行。全局槽位满、额度暂停、调度器正在关闭或本 run 有未结案 attempt 时返回忙。单独重算沿用原运行的时间上限，从新 attempt 开始计时。取消、超时或崩溃恢复均遵守租约和停止确认。对终态运行的网关读取只允许正在重算的 D2 以自己的租约执行原有 `read_evidence`，范围仍为机会卡与 D1 所引证据。D2 后端继续要求 `analysis`、`d2_offline` 通过及有效配置 `web_search = "disabled"`；工作单在配置核对完成后发送。[网关](../../packages/core/src/submission.ts) · [后端门控](../../packages/codex-backend/src/backend.ts)
7. **决策。** 重算成功、失败、取消均不登记或撤销决策，也不重新开启决策阶段。某次运行的卡片和结果历史可更新，机会的批准、暂停或放弃仍以原来的 `DecisionRecorded` 为准。重算失败后仍可查看上一次有效结果，用户可显式再发起一次。

## 渲染层接口

以下方法由 `window.radar` 和 `createMockApi()` 提供。[RadarApi](../../packages/contracts/src/api.ts) · [mock 实现](../../packages/mock-api/src/index.ts)

```ts
getOperatingParameters(opportunityId: string, version?: string | null): Promise<ParameterSnapshot>
saveOperatingParameters(opportunityId: string, snapshot: ParameterSnapshot): Promise<ParameterSnapshot>
recalculateEconomics(runId: string, version: string | null): Promise<{ attempt_id: string }>
getEconomicsHistory(runId: string): Promise<EconomicsHistoryEntry[]>
```

- **读取与保存。** 省略版本读取当前值，显式传 `null` 读取初始空快照，传 UUID 读取该机会的指定版本。初始返回 `{ version: null, params: [], scope: null }`。提交完整快照，`version` 填编辑开始时读到的版本；返回值含新 UUID。删除项时从数组移除，清空时提交空数组和空范围。并发冲突返回“经营参数已更新，请重新读取”。其他机会的版本不能用于读取当前机会。
- **参数形状。** `params` 每项为 `{ param_id, unit, value, basis }`。值为非负安全整数，`basis` 为 `estimate | measured`，每个键最多出现一次。界面可把两种依据显示为“用户估计”和“用户实测”。`scope` 为 `null` 或 `{ pricing_unit, deliverable, observation_days }`，对象内三个键均须提供，值均可为 `null`。`pricing_unit` 表示报价对应的计价单位，例如“每单”或“每张海报”。计价单位和交付物都按去除首尾空白后的文本校验，长度为 1 至 512；观察天数须为正安全整数。
- **重算与刷新。** 传入所选 run ID 以及保存返回的版本。回执表示已创建 attempt，工作完成以该 attempt 的历史项为准。可以沿用 `subscribeRun(runId, listener)` 接收事件，再读取历史和 `getRun(runId).research.card.launch`（逐层判空）。界面刷新时也能直接查询历史。最新有效指标位于 `launch.metrics`；后续重算失败时不要清空已有指标。历史不是跨所有 run 自动合并的列表，可从 `getOpportunity` 的 `runs` 选择。
- **历史形状。** 每项为 `{ attempt_id, version, started_at, finished_at, outcome, failure_kind, output, metrics }`。未完成时 `finished_at` 为空。尚无有效交卷的记录返回 `output: null, metrics: []`。没有 D2 attempt 的运行返回 `[]`。成功交卷的 `outcome` 是 `completed`，其 `output.status` 仍可能是 `insufficient_inputs`；每项指标单独显示分类和缺口。`failure_kind` 为后端错误类别、`invalid_output` 或 `null`，可区分能力门控、策略违规和交卷无效。
- **错误。** 桌面 preload 将失败返回为 rejected Promise。错误包括“参数无效”“尚未打开工作区”“找不到机会”“找不到该机会的参数版本”“找不到运行”、版本冲突、状态不合格和队列正忙。非受信页面返回“页面无权访问”。启动后的模型、额度、权限或校验失败从历史读取。mock 使用内存和合成资料，即时完成模拟交卷；可用演示机会为待决策运行 `RUN-0409`。

| 表单内容 | `param_id` | `unit` |
| --- | --- | --- |
| 试验报价、退款、平台实际扣费、材料与工具直接成本 | `price_fen`、`refund_fen`、`platform_fee_fen`、`direct_cost_fen` | `fen` |
| 单笔获客、沟通、制作交付、返工、售后工时 | `acquisition_min`、`communication_min`、`production_min`、`rework_min`、`aftercare_min` | `minutes` |
| 同期去重可触达需求量 | `reachable_demand` | `orders` |
| 同期可用于该服务的总工时 | `available_minutes` | `minutes` |

## 验收与回归

| 任务书验收项 | 实际核对 |
| --- | --- |
| 1．方案和约束 | 上述取舍、隔离、计算、版本、权限、错误和决策规则分别落实在契约、主进程、调度器与投影。 |
| 2．事故形状 | 检查了仓库内事故副本的事件和 D2 attempt 形状。独立合成用例使用 18 行、2 项固定成本、11 项可录入的原始输入及依赖行，不需要事故文件，也不复制其主题、摘录或身份。原有测试继续从事故文件的副本走恢复路径。[合成参数](../../fixtures/d2-operating-parameters.json) · [调度回归](../../packages/core/test/scheduler.test.ts) |
| 2．无参数、部分、完整 | 空参时为 `insufficient_inputs`。只给报价和三项扣减时，单笔净贡献为 48,000 分，其他四项保留缺口。补齐合成参数后依次得到净贡献 48,000 分、总人工 60 分钟、小时收益 48,000 分/小时、准备成本回收 1 单、可触达且可交付 10 单，五项均为 `scenario`。再把报价提高 1,000 分，两项收益均变为 49,000，其他三项不变。[mock 回归](../../packages/mock-api/test/api.test.ts) |
| 2．校验、隔离与重放 | 拒绝未知引用、错值、错行和伪换算。测试在已保存参数的机会启动新运行，逐个检查非 D2 工单不含参数、报价或交付物。单独重算只启动 D2，能读取原证据，拒绝参数事件 ID 和写工具。覆盖运行中编辑、晚于原截止时间重算、超时撤权、失败历史、决策不变、事件前缀相同、重启后历史相同，以及删去新版 attempt 可选字段后的旧格式重放。 |
| 3．IPC、preload 和 mock | 覆盖参数类型、范围、额外字段、重复键、返回值校验和 preload 固定通道。桌面宿主测试检查同版本竞争写入、重启后读取、返回对象隔离及日志只含事件类型和 ID。mock 串联初始、补全、清空、历史版本及已批准后的重算。[IPC 测试](../../apps/desktop/test/ipc.test.ts) · [宿主测试](../../apps/desktop/test/host.test.ts) |
| 4．模型侧 schema | 六个角色的模型侧输出 schema 均未修改。变更集中在 D2 的输入工作单、业务事件和桌面 API。 |
| 5．工程检查 | 六项命令的最终结果见下表。 |

## 给审查者的 D2 提示词建议

- §4 将“第一版还没有录入入口”改成“用户可按机会提供经营参数。先核对 `operating_scope` 是否适用于本次服务，按 `param_id` 引用；`estimate` 是用户估计，`measured` 是用户自报实测。”提示模型在结构化候选中照录数值、单位及 `conversion: null`。
- §5、§7 建议说明，当工作单提供 `economics_input_guide.program_computed_inputs` 时，对列出的中间输入保留原行并填 `missing`，由程序使用前置公式结果。缺口说明应聚焦尚缺的原始数据。报价、工时和交付物等私人信息一律不要写进自由文本。
- 渲染层读取历史项的版本即可显示当时的试验范围和参数依据。展示派生结果时采用 `metrics`，不用模型输入行的 `missing` 占位符判定下游指标缺失。界面及提示词正文由审查者维护。

## 最终验证

| 命令 | 最终结果 |
| --- | --- |
| `npm test` | 13 个文件，338/338 通过，退出码 0（328.46 秒） |
| `npm run typecheck` | 通过，退出码 0 |
| `npm run lint` | 通过，退出码 0 |
| `npm run format:check` | 通过，退出码 0 |
| `npm run typecheck:renderer` | 通过，退出码 0 |
| `npm run test:renderer` | 1 个文件，11/11 通过，退出码 0 |

测试使用内存 launcher 和仓库自带的脚本化假 CLI，命令使用已安装依赖。实际模型对候选和计价范围的选择、真实客户端运行行为均未实测。未启动真实 Codex，未安装依赖，未执行 git commit 或 push。

## T08a 修订

经营参数现按报价的计价单位描述适用范围。海报可以填“每张海报”，批量服务可以填“每批”。`OperatingParametersSaved`、桌面 IPC 和 mock API 共用同一份范围契约，具体字段和空值规则见上方“渲染层接口”。

| 涉及文件 | 修订与验证 |
| --- | --- |
| `packages/contracts/src/operating-parameters.ts`、`fixtures/d2-operating-parameters.json` | 已有改动将两个表格专用字段替换为 `pricing_unit`。计价单位与交付物共用文本校验，合成夹具以“每批合成样本”为例。 |
| `apps/desktop/test/ipc.test.ts`、`packages/mock-api/test/api.test.ts` | 已有 IPC 用例拒绝纯空白、513 字符、非文本和额外字段（含旧键），并接受去空白后恰好 512 字符的输入。本次补测缺少计价单位键时 IPC 返回“参数无效”，以及直接调用 mock 保存时裁剪首尾空白、按版本读回相同范围。 |
| `packages/core/test/scheduler.test.ts`、`apps/desktop/test/host.test.ts`、`packages/codex-backend/test/backend.test.ts` | 已有回归验证计价单位随快照进入 D2 的 `operating_scope`，整个范围列入 `untrusted_fields`。其他角色工作单不含计价单位，宿主只记录事件类型和 ID。只填写范围时，D2 仍使用临时会话，策略失败诊断不含计价单位原文。 |

在仓库源码、测试和夹具中搜索 `worksheets`、`total_rows`，两者均为零处匹配。IPC 测试在运行时构造旧键并实际提交，验证严格对象校验会拒绝它。

本轮使用已安装的依赖和仓库自带的假 CLI，六项检查依次运行，Vitest 使用单个 worker。

| 命令 | 本轮结果 | 退出码 |
| --- | --- | --- |
| `npm test` | 13 个文件，340/340 通过，耗时 325.40 秒 | 0 |
| `npm run typecheck` | 通过 | 0 |
| `npm run lint` | 通过 | 0 |
| `npm run format:check` | 失败。Prettier 仅报告 `apps/desktop/src/renderer/tabs/Economics.tsx` 有格式问题，该文件由审查者维护。 | 1 |
| `npm run typecheck:renderer` | 通过 | 0 |
| `npm run test:renderer` | 1 个文件，14/14 通过 | 0 |
