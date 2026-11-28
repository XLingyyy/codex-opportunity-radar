# T13 交付边界

## 方案与取舍

武汉演唱会长焦手机短租可以在线下单，但租客要当面取机、还机。运行固定为“只做线上交付”时，程序保留这段来源和模型的判断，在派发 D1 前结束调研。用户在机会列表看到“超出交付边界”，打开卡片可以核对具体环节和引用的证据。发现运行若只找到这类生意，直接给出零推荐。

| 产品需求 | 数据结构与程序决定 |
| --- | --- |
| 1．偏好 | 给现有市场偏好增加可选枚举 `market.delivery_mode`。工作区沿用 `MarketPreferenceSet`，创建运行时将有效市场偏好写进 `RunScheduled.run.config.market`。用户可选 `online_only` 或 `unrestricted`。沿用 T05f 的默认策略，未设置的工作区、显式空市场和缺字段的历史对象都按“不限”解释。 |
| 2．角色工作单 | 冲浪员、主持人、审查员、整理员、D1 都收到顶层程序字段 `delivery_mode`。整理员另收 `eligible_candidate_indices`，下标从零起算，对应主持人原数组。在不可信数据清单中，网页摘录归 `evidence` 下的相应字段，上游结论归 `artifacts`、`claims`、`review` 或 `card`。偏好只进入工作单 JSON。 |
| 3．结构化判断 | 发现模式由主持人给每个候选填 `delivery_assessment`。深挖主题、主持人未列候选的发现主题，以及续跑时缺少旧候选判断的情形，由整理员填写。判断包括状态、定性理由和冻结证据 ID。审查员继续独立回答原有的交付问题并执行五项合规检查。每个有结构化判断的候选只保留一份交付结论，避免整理员选中原候选后改写其状态。 |
| 4．D1 与决策 | “只做线上交付”下，`requires_offline` 得到“超出交付边界”，`unknown` 得到“交付待补证”。两种结果都跳过 D1、停止推荐、进入待决策，并拒绝批准试验。用户可暂停或放弃。选择“不限”时，交付判断及出处仍可见，是否启动 D1 和能否批准按已有流程判断。 |
| 5．发现模式 | 有线上候选时，仅其原下标可选。有待核实候选、且无已判断为线上的候选时，整理员可选一个作为补证对象。任何已判断需线下的候选在“只做线上交付”下都不可选。非空列表全部越界时，程序在揭盲后生成 `research.discovery_exclusion`，依次记录整理与 D1 的 `skipped`，进入待决策。没有主线，`research.card` 为 `null`。 |
| 6．界面与演示 | 运行配置给出偏好，正常卡片的 `delivery_boundary` 给出主线判断和每个候选的出处；零推荐结果列出所有候选及其线下环节。桌面与 mock 共用投影和批准判定。演示运行 `RUN-T13` 是可直接打开的短租案例。 |

**未知的处理。** “未见交付说明”和“必须当面还机”对应不同的用户行动。前者保留为可补证的主线，用 T09 生成请求时，首个问题核对从下单到完成交付的公开步骤。确认导入后，子运行从新快照重新判断。这样可以先查一项会决定是否能做的事实，再决定是否花时间查落地渠道。

**判断与评分的分工。** 交付边界回答的是用户能否承接这项生意，合规检查回答的是做法是否触犯既有规则。两者可同时成立，也可分别成立。保留五项 `veto_checks` 和已有评分输入，单独在程序出口挡住 D1、推荐和批准。拒绝用标题关键词判断“演唱会”或“租赁”，因为同一热点也可能有原创观演攻略、照片精修等完全线上交付的产品。将全员越界保存为运行结果，可以保留真正的零推荐，也省去为一个不存在的主线填写买家、数字和分数。

**事件与恢复。** 主持人和整理员的输出沿用 `AttemptSettled`。候选筛选在程序中计算，双方交卷后沿用 `ReviewRevealed` 揭盲；跳过和待决策沿用 `StageChanged`。这样，重开时可仅凭父运行的配置、产物和已记录的阶段继续推进。历史读取允许原产物缺少新增字段，新提交执行当前严格 schema。旧快照和事件不需要回填。[事件契约](../../packages/contracts/src/schedule.ts) · [筛选与判断](../../packages/core/src/delivery.ts) · [调度](../../packages/core/src/scheduler.ts)

## 渲染层数据与 API

设置页可通过 `getMarketPreference()` 读取工作区默认值，通过 `setMarketPreference(preference)` 保存，传 `null` 清空。在 `createRun(config)` 中省略 `market` 表示沿用默认，传入完整偏好对象表示整份覆盖。只切换本次交付方式时，保留原来的地区、币种、语言、平台和备注。传 `market: null` 表示本次清空整份市场偏好。运行详情取 `getRun(id)` 或 `getOpportunity(id).runs` 中的配置，使用契约导出的 `deliveryModeFor(run.config.market)` 读取有效值。[市场契约](../../packages/contracts/src/domain.ts) · [排定与人工决策](../../packages/core/src/workbench.ts)

```ts
type Assessment = {
  status: 'fully_online' | 'requires_offline' | 'unknown'
  reason: string
  evidence_refs: string[]
}
type Candidate = {
  title: string
  assessment: Assessment | null
  excluded: boolean
}

// run.research?.card?.delivery_boundary
type CardBoundary = {
  kind: 'inferred'
  assessment: Assessment
  selected_candidate_index: number | null
  candidates: Candidate[]
  outcome: 'allowed' | 'outside_boundary' | 'needs_evidence'
  blocked: boolean
  message: string | null
}

// run.research?.discovery_exclusion（此时 card 为 null）
type ZeroRecommendation = {
  kind: 'inferred'
  outcome: 'no_eligible_candidate'
  blocked: true
  message: string
  candidates: Candidate[]
  compliance_veto: NonNullable<OpportunityCard['compliance_veto']> | null
  compliant_variants: NonNullable<OpportunityCard['compliant_variants']>
}
```

- **卡片和列表。** `kind: 'inferred'` 用于标注“模型推断”。用 `evidence_refs` 在本次 `run.evidence` 中按 `evidence_id` 定位摘录。主线的 `selected_candidate_index` 指向主持人原数组，独立主题的值为 `null`。候选的 `excluded` 表示该候选因线下环节被排除；有线上候选时，未知候选即使保留在列表中，也不会出现在整理员的可选下标中。历史候选可以缺乏判断，历史卡片可以缺少整个 `delivery_boundary`。[读模型](../../packages/contracts/src/api.ts)
- **用户决策。** 拦截时卡片摘要以状态和具体理由开头，`recommendable` 为 `false`。零推荐优先展示 `discovery_exclusion.message` 及各项依据，此时没有机会卡或分数。未登记人工决定的机会列表显示相应状态；已有决定的列表沿用最近一次人工动作。批准按钮按最近运行检查 `discovery_exclusion`、`card.delivery_boundary?.blocked` 和原有合规条件。服务端对 `recordDecision` 执行相同限制。[投影](../../packages/core/src/role-data.ts) · [机会状态](../../packages/core/src/projection.ts)
- **后续运行。** T09 继续通过 `generateRelayRequest`、`previewRelayImport`、`confirmRelayImport` 建立补证子运行，并复制原配置。T11 继续用 `createVariantRun(parentRunId, variantIndex)` 另立深挖。零推荐时仍可从 `discovery_exclusion.compliant_variants` 取经过原否决项筛选的主持人设想。它们从空证据集开始。两条路径都沿用父运行的交付偏好，包括父运行没有市场字段时的“不限”。[补证子运行](../../packages/core/src/relay-run.ts) · [补证选题](../../packages/core/src/relay-questions.ts) · [变体入口](../../packages/core/src/workbench.ts)
- **演示入口。** 在 mock 机会列表打开 `OR-6E13`，或调用 `getRun('RUN-T13')`。该卡引用“演出前当面交机，散场后当面还机”的合成挂牌摘录，`outcome` 为 `outside_boundary`，`compliance_veto` 为 `null`。对照案例 `RUN-T11` 的剧情录屏可在线交付，但触发知识产权否决。[合成机会](../../packages/mock-api/src/trends.ts)

## 模型侧 schema 与提示词交接

表中的 `schema_version` 从本地生产入口 `rolePrompt` 计算。新判断的 `reason` 去首尾空白后为 1 至 512 个字符，`evidence_refs` 最多 32 个本阶段冻结证据 ID。判为线上或需线下时至少引用一个 ID；未知可用空数组。需要线下时写明动作，如“须到场交机并回收设备”；未知时写缺哪段信息。理由使用定性文字。金额、时长等数字继续走既有证据和数字记录校验。程序核对引用范围、必填理由与格式，页面是否真实、所引原文能否支持该推断仍需核验。[角色契约](../../packages/contracts/src/roles/index.ts) · [交卷校验](../../packages/core/src/validation.ts)

| 模型侧 schema | 指纹 | 工作单或输出约定 |
| --- | --- | --- |
| surfer | `8a414ea9c825777c` | 输出沿用现有 schema。读取 `delivery_mode`，查找商品如何交到买家手里的可定位说明，照常通过证据工具提交。 |
| host | `07bcadf7f2b3d9ad` | 每个 `candidates[]` 必填 `delivery_assessment: Assessment`。保留有依据的线下候选及其环节，供程序筛选和解释零推荐。深挖按已有约定提交空候选数组。 |
| reviewer | `217f2646fc59ee15` | 输出沿用现有 schema。只根据自身工作单的偏好和冻结证据独立回答 `questions[topic=delivery]`，继续用原五项作合规审查。 |
| editor | `9ae8aa2a54f05599` | 必填 `selected_candidate_index: 0…4 \| null` 和 `delivery_assessment: Assessment \| null`。有候选时选工作单允许的原下标；该候选已有判断时填 `delivery_assessment: null`，程序直接引用主持人判断。无候选时下标为 `null`，自行判断；遇到缺判断的历史候选也需自行判断。线上限定下，`payer.statement`、`offering.statement` 复制选中候选的文字，其中的主张引用只用该候选所关联的已登记 ID。`transaction_event.buyer_segment` 与 `offer` 可为空，填写时须和选中对象一致。 |
| researcher-d1 | `34ef1a2d353eedb8` | 输出沿用现有 schema。在获准的工作单中读取 `delivery_mode`，按原权限做公开调研。单独出现在交付判断里的引用不会扩大 D1 的证据读取范围。 |
| researcher-d2 | `09ad18571429d6a5` | 历史单位经济重算沿用既有工作单和输出 schema。 |

提示词正文由审查者维护。本次改动集中在契约和工作单。接入时，公共边界第 7 条及角色中对它的引用应按本次 `delivery_mode` 解释；主持人要把已发现的线下候选连同出处交给程序。整理员应依据已有评分规则为每个维度取证，交付边界单独决定是否进入 D1。现有工具、发布／联系／交易限制及能力门控继续适用。[工作单](../../packages/core/src/work-order.ts) · [模型 schema 生成入口](../../packages/core/src/prompts.ts)

## 实现与验收

接续时工作区有 20 个已修改文件、新增的 `packages/core/src/delivery.ts` 和 7 张未跟踪的界面参考图。保留了可选市场字段、历史读取、两份新角色输出的形状、D1 前置拦截和短租 mock。修正了候选双重判断及全员落选时仍要求整理员填评分卡的问题，补上了主线身份校验、零推荐时的合规变体入口，以及默认值改变后子运行的回归用例。界面参考图保持原状。

| 验收项 | 检查证据 |
| --- | --- |
| 偏好默认、覆盖、固定与重开 | 桌面 API 用例设置线上默认，分别按继承、显式不限和空市场新建运行，清空默认并重开，核对 API 读值和三条 `RunScheduled`。旧快照恢复后，主持人和审查员均收到 `unrestricted`。[桌面测试](../../apps/desktop/test/host.test.ts) · [调度测试](../../packages/core/test/scheduler.test.ts) |
| 五份工作单与盲审 | 两个固定协议版本的假 app-server 核对线上运行发给五个角色的实际 JSON、`untrusted_fields` 和开发者指令。调度测试让主持人先交卷，审查员仍只收到冻结证据，整理员才收到候选和可选下标。[协议测试](../../packages/codex-backend/test/backend.test.ts) · [调度测试](../../packages/core/test/scheduler.test.ts) |
| 越界、不限、待补证和允许 | 同一当面归还理由分别在两种偏好下结束于跳过 D1 或完成 D1。另测线上可交付和两种偏好下的未知；核对推荐资格、可否批准、列表状态、对应补证问题和重放。两版规则的高分对照只改变推荐资格，逐项分数、等级和正式数字相同。[调度测试](../../packages/core/test/scheduler.test.ts) · [评分及引用测试](../../packages/core/test/role-contracts.test.ts) |
| 发现与恢复 | 混合候选中，排除线下项并优先线上项。错误下标被真实交卷校验拒绝，重试只能选获准主线。全员越界时只启动冲浪员、主持人、审查员。分别在揭盲、跳过整理、跳过 D1 后恢复，均得到同一零推荐结果。另测同时出现的知识产权否决及其变体筛选。[调度测试](../../packages/core/test/scheduler.test.ts) |
| 补证与变体继承 | 桌面 API 与 mock 都在修改工作区默认后创建子运行，核对父配置、子工作单或子运行读值。覆盖旧变体父运行根本没有 `market`、新工作区默认已设为线上时仍继承“不限”。[桌面测试](../../apps/desktop/test/host.test.ts) · [mock 测试](../../packages/mock-api/test/api.test.ts) |
| 历史、摘要和权限 | 旧主持人与整理员产物按历史契约读取，重算 SHA-256 与原产物一致，当前交卷拒绝相同的缺字段输入。旧完整快照和六字段快照均核对既有哈希；归档 D2 时间线重开仍得 15 分、C 档。D1 无权读取仅在交付判断中出现的证据。缺依据、伪引用、空理由、数字及链接的新增字段有独立拒绝用例。[角色契约测试](../../packages/core/test/role-contracts.test.ts) · [重放及授权测试](../../packages/core/test/scheduler.test.ts) |

### 历史运行对照

从本次改动前的 `30e8c87` 单独构建投影，以同一份事件分别推进基线和当前投影。每消费一条都比较完整投影，并在冻结事件处核对两端生成的快照与日志摘要。对带摘要的已结算产物，另从原载荷重算 SHA-256。三份日志在核对前后的文件摘要一致。

| 只读日志 | 相同的事件前缀 | 匹配的冻结快照 | 已核对摘要的结算产物 |
| --- | ---: | ---: | ---: |
| 仓库合成 `legacy-d2-events.jsonl` | 48 | 1 | 7 |
| 11 月 27 日 D2 事故日志 | 295 | 2 | 14 |
| 11 月 28 日武汉机会补证日志 | 222 | 2 | 10 |
| 合计 | 565 | 5 | 31 |

### 验收命令

Windows、Node.js 24.14.1，使用仓库已有依赖，串行执行。协议集成使用仓库的假 app-server；主持人和整理员的新 schema 还需审查者用真实模型 API 复核。渲染层与提示词正文的接入按上表交接。

| 命令 | 最终结果 |
| --- | --- |
| `npm run check:architecture` | 通过，覆盖 6 个 workspace、95 个生产模块。 |
| `npm run build` | 通过。 |
| `npm test -- --maxWorkers=1 --minWorkers=1` | 通过，17 个文件、413/413 项，351.72 秒。含两个固定 CLI 版本的 207 项后端测试。 |
| `npm run typecheck` | 通过，含根项目与桌面 preload。 |
| `npm run lint` | 通过。 |
| `npm run format:check` | 通过。 |
| `npm run typecheck:renderer` | 通过。 |
| `npm run test:renderer` | 通过，18/18 项。 |

复核中还校正了补证请求的主题来源。卡片可将“交付待补证”放在摘要开头，生成补证请求时仍使用选中候选的名称，或者独立主题原有的研究摘要。回归用例核对了请求的调研对象和首个待查事实。[补证用例](../../packages/core/test/relay-request.test.ts)

八项命令在最终代码上均以退出码 0 结束。本次检查专用的 `workspace/t13-verification/` 已清理，事故日志保留在原位置，改动留在工作区供审查。
