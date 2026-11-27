# T11 热点发现、买家动机与合规前置

## 方案与取舍

一次运行固定一次搜索窗口。一条动机绑定一段买家原话。一个合规变体开启一份独立的调查。以新游戏剧情为例，平台显示有人付款，可以支持调查原录屏的需求。权利人禁止转售时，机会卡同时保留付款依据和否决理由。用户选择原创路线攻略后，新运行从空证据集开始。

1. **运行与搜索。** 在 `RunScheduled.run.config.discovery_lens` 保存用户选定的发现视角，默认 `combined`。在 `run.trend_window` 保存北京时间起止日期、时区和天数。选取含启动日的最近 14 个自然日，兼顾新发布当天的信号和随后出现的付费询问。计算依据是本次 `started_at`，跨月、跨年和重试共用已存边界。需求视角保持原有 35 个渠道与查询角色组合；综合视角增加五个渠道的 `recent_trend`，共 40 格；热点视角优先近期触发、明确买方、竞争、免费替代和反证，共 25 格。分配逻辑也生成界面的切片说明。[运行初始化](../../packages/contracts/src/run.ts) · [切片](../../packages/contracts/src/slices.ts)
2. **取证与解释。** 冲浪员分别提交触发事件、买家话语、平台计数和权利人等材料。主持人和审查员从同一个冻结快照独立提取动机。整理员选择触发证据、判断窗口状态并可补充变体。程序把两方各自通过校验的动机投影到卡片，保留候选名称、原话、证据 ID、状态和假设。这样省去了整理员重抄引语，也保留了双方判断不同的情形。[角色契约](../../packages/contracts/src/roles/index.ts) · [交卷校验](../../packages/core/src/validation.ts) · [卡片投影](../../packages/core/src/role-data.ts)
3. **付费依据。** 用证据类型区分买家预算、买家主动询单、卖方挂牌、卖方自述、平台展示和可比成交。平台计数保留可见标签和原文，例如 `已售 83 件`；不把件数换算成买家数，也不把 `100+` 换算成精确数量。平台正计数可支持 E2。E3 要求所引证据中另有成交明细或可核对的独立成交确认。规则正文和程序校验均表达这条上限。[证据接收](../../packages/contracts/src/tools.ts) · [现行规则](../../packages/core/rules/default-v2.json)
4. **调度与决策。** 保留双盲交卷、揭盲和整理顺序。整理完成后，任意一项审查否决都会生成卡片说明，调度器依次落盘落地阶段 `skipped` 和 `awaiting-decision`。两个事件之间重启也能继续。被否决的原做法无法登记为批准试验，仍可登记暂停或放弃。保留整理阶段是为了让用户看清谁可能付费、哪项规则阻止执行，以及有哪些可另行验证的做法。[调度](../../packages/core/src/scheduler.ts) · [决策](../../packages/core/src/workbench.ts)
5. **变体与历史。** 变体采用受限对象，固定为 `unverified`。允许内容仅有买家、交付物、规避的检查项和理由。宿主按来源运行和数组位置取回已保存的设想，在同一条调度事件中登记新机会和新运行，避免创建半途留下空机会。可复用预算、模型与市场等研究设置。给模型的主题还包含规避理由，不引入原证据、审查结论、分数、推荐或经营参数。历史回放专用解析器补齐旧产物缺失的数组与空值；新交卷严格要求新字段。已有快照的内容、顺序和哈希算法保持原义。[事件契约与历史读取](../../packages/contracts/src/schedule.ts) · [投影](../../packages/core/src/projection.ts)

覆盖达标仍取决于来源数、渠道数、买方证据数和反证数。热点统计用于说明搜索了什么、找到了什么。若把“必须找到热点”设为硬性目标，无热点时也会消耗追加轮次，并给提交牵强线索带来激励。付费人数无论多少，每条去重的平台来源最多贡献一条买方证据。程序也保留零销量展示，但它不贡献买方覆盖或 E2。[覆盖统计](../../packages/core/src/research.ts)

## 验收对应

| 验收项 | 实现与验证 |
| --- | --- |
| 视角固定、北京时间与旧运行 | 检查实际写入的 `RunScheduled` 和冲浪员、主持人、审查员、整理员工作单。日期边界用 UTC 一月末进入北京时间二月初验证。覆盖旧配置无视角、旧审查无假设、既有 D2 日志及快照重放。 |
| 热点查询与覆盖 | `coverage.trend_queries` 统计通过交卷的冲浪员报告中，跨轮按渠道与查询文本去重的近期热点查询，含被阻挡的尝试。`not_run` 排除。`trend_sources` 统计按现有 URL 规则去重且可见时间落在窗口内的触发来源。它们只用于综合与热点发现。 |
| 动机有引语、有状态 | 校验阶段可用的证据 ID、摘录与买家引语是否包含该原话。来源陈述要求与标为直接理由的完整引语一致，假设为 null。推断要求非空假设。测试覆盖假 ID、伪引语、截空、行为误作陈述、空假设，以及两种有效状态。没有足够原话时用空数组表达尚无可支持的动机。 |
| 付费证据边界 | 审查员和整理员分别测试平台正销量可支撑 E2、单独报 E3 无效、零销量无效、只有讨论或挂牌无法达到 E2、预算和缺少交易字段无法达到 E3。另测可核对的交易明细成立、截断计数或伪造计数被拒、将平台销量直接用作可触达订单数被拒。 |
| 合规前置与卡片 | 对 legality、privacy、ip、platform、honesty 各跑一次真实调度器加假 launcher。检查启动记录中无研究员、落地阶段跳过、待决策、建议不可推荐，并核对原审查理由、固定规则、证据引用和重放结果。E2 及以上显示“需求存在，但这个做法被否决。”；E0/E1 显示“付费需求尚待核实，这个做法被否决。”，避免把讨论写成已证明的付费需求。 |
| 变体 | 两个可提案角色均拒绝包含数字、额外评分、等级或推荐字段的变体。整理员提交的变体须覆盖盲审所有否决项；主持人在揭盲前提出的设想也按相同条件筛选。桌面能力门控、无效索引无副作用、新机会身份、新工作单主题及空证据均有测试。 |
| 盲审与外部内容 | 用并发数一让主持人先结案，验证审查员工作单没有该候选、动机或产物引用，两方拿到同一冻结证据。新引语、平台原文、成交字段和网页声明的日期均列入 `untrusted_fields`；上游产物在原有 `artifacts` / `review` 边界内，新主题在 `subject` 边界内。D1 的授权证据收集排除了新增的变体与热点判断字段。没有增加身份、昵称、头像和联系方式字段。 |
| mock 与渲染交接 | 新增合成运行 `RUN-T11`，可从 `OR-6E05` 打开。该卡包含平台展示、买家直接理由、审查员的另一种推断、触发时间、知识产权否决和原创支线路线攻略设想。mock 与桌面调用共享契约和投影。 |

验收断言分别见[角色与证据](../../packages/core/test/role-contracts.test.ts)、[调度与重放](../../packages/core/test/scheduler.test.ts)、[桌面入口](../../apps/desktop/test/host.test.ts)和 [mock API](../../packages/mock-api/test/api.test.ts)。

## 渲染层数据与接口

发现运行沿用 `api.createRun(config)`。传入 `mode: 'discovery'` 与可选的 `discovery_lens: 'demand' | 'trend' | 'combined'`。工作单将 `discovery_lens` 与 `trend_window` 平铺为程序字段。`trend_window.end_date` 就是运行启动的北京时间日期。旧运行缺少这些字段时，可显示“未记录”。[运行契约](../../packages/contracts/src/domain.ts)

以下形状可用 `api.getRun(id)` 或 `api.getOpportunity(id).runs` 读取。类型中的可选字段用于历史运行和旧 mock 数据。[API 契约](../../packages/contracts/src/api.ts)

```ts
run.trend_window?: { start_date: string; end_date: string; days: number; timezone: 'Asia/Shanghai' }
run.coverage.trend_queries?: number
run.coverage.trend_sources?: number

// run.evidence[] 中的平台展示行
proposed_type?: 'platform_sales' | /* 其余证据类型 */ string
platform_counter?: { kind: 'payers' | 'units_sold'; display: string }
sales_notice?: '平台展示、未独立核实'

// run.research?.card
buyer_motives?: Array<{
  role: 'host' | 'reviewer'
  candidate: string | null
  motives: Array<{
    category: 'curiosity' | 'convenience' | 'urgency' | 'reassurance' | 'social' | 'nostalgia' | 'other'
    status: 'source_statement_checked' | 'inferred'
    evidence_id: string
    quote: string
    assumption: string | null
  }>
}>
trend?: null | {
  evidence_id: string; trigger: string; visible_at: string
  time_source: 'page_claimed' | 'program_receipt'
  window_status: 'possibly_open' | 'possibly_over' | 'unknown'
  status: 'inferred'
}
compliance_veto?: null | {
  message: string
  items: Array<{ key: VetoKey; rule: string; reason: string | null; basis: string[] }>
}
compliant_variants?: Array<{
  status: 'unverified'; payer: string; offering: string; avoids: VetoKey[]; rationale: string
}>
type VetoKey = 'legality' | 'privacy' | 'ip' | 'platform' | 'honesty'
```

`candidate: null` 表示对本次主题的判断；命名组对应发现候选。按角色显示买家原话和状态；类别是角色对原话的归类。`trigger` 取自所引证据的摘录。`page_claimed` 表示来源报告的页面发布时间，`program_receipt` 表示程序收到证据的时间。二者都不能证明热度还会持续多久。窗口状态应用推断标签。否决原因使用 `reason`，检查标准使用 `rule`；新交卷必须写原因，旧审查可能只有规则。合规前置跳过时可以从 `stages['launch-research']` 读取 `skipped`。

变体按钮传入**原运行 ID 和该变体在原数组中的下标**。界面排序或过滤时保留原下标。返回值是新的深挖运行，可以沿用打开运行详情的导航。生产和 mock 都从工作区查找变体；传入者不能指定原分数、证据或任意附加字段。[宿主](../../apps/desktop/src/main/host.ts) · [IPC](../../apps/desktop/src/main/ipc.ts) · [合成机会](../../packages/mock-api/src/trends.ts)

```ts
const child = await api.createVariantRun(parent.run_id, variantIndex)
const opportunityId = child.config.opportunity_id
```

## 模型侧 schema 与提示词交接

下表的指纹从本地生产入口 `rolePrompt(binding, loadRules().rules_version)` 计算。六份模型 schema 均走已有 Draft 7 转换和关键字白名单测试。真实服务端接纳情况仍由审查者复核。[schema 转换](../../packages/core/src/prompts.ts)

| 角色 | schema_version | 变化与建议 |
| --- | --- | --- |
| surfer | `8a414ea9c825777c` | `queries[].query_role` 增加 `recent_trend`。按程序起止日和切片搜新发布、社会事件等触发，同时找最初的讨论、实际买方、免费替代与反证；未执行的查询写 `not_run`。可见发布时间填 `claimed_published_at`；看不到就留空，程序记录收件时间。 |
| host | `791302a0b0515ec7` | 主题及每个 `candidates[]` 均提交 `buyer_motives`，可用空数组。每项只选一个动机、引用一条快照证据、逐字复制买家原话。明确说出理由才用 `source_statement_checked`；从购买行为解释好奇或省事时用 `inferred` 并填写假设。仅有销量、缺少买家话语时不填写动机。深挖仍要求候选数组为空。可在 `compliant_variants` 写明买家、交付物、预期避开的检查项和规避依据。 |
| reviewer | `217f2646fc59ee15` | 独立提交主题级 `buyer_motives`，其余八个问题保留。分别考虑讨论热度、挂牌、卖方自述、预算、平台展示与交易明细。在等级的 `basis` 中引用付费依据；动机不参与升级。每个 `fail` 在 `note` 中给具体原因，可引用快照证据。 |
| editor | `6369b674db10cb31` | 交 `trend: null` 或一条带 `evidence_id` 和定性 `window_status` 的判断。优先引用窗口内公开触发事件的最小摘录；没有可靠判断时用 `unknown`。两份动机由程序展示。把原候选与 `compliant_variants` 分开，每个变体覆盖全部失败项，仅写待验证的规避理由。金额、销量、估算、等级和评分均不能出现在变体中。 |
| researcher-d1 | `34ef1a2d353eedb8` | 输出形状沿用 T10。D1 只在调度器派单时运行。对新立项的变体从其新证据出发调研，证据不足按原契约报告缺口。 |
| researcher-d2 | `09ad18571429d6a5` | 输出形状沿用 T10。仅历史 D2 重算入口使用；变体形成的运行没有原机会的经营参数或 D2 历史。 |

冲浪员工具 `submit_evidence` 也扩充了输入。对触发事件用 `trend_trigger`，摘录最多 512 字。买家引语填入 `buyer_voice: { kind: 'reason' | 'other', quote }`，只保留摘录内必要原话。区分 `buyer_budget`、`seller_offer`、`seller_claim`、`platform_sales`。平台付款人数或件数填写 `platform_counter.kind` 和 `display`，原样保留可见计数字段，例如“83 人付款”“已售 83 件”；来源自称的销量归入 `seller_claim`。可比成交明细用 `reported_transaction` 加 `transaction_fields: { offering, payment }`，两段都要能逐字定位，后者须包含明确支付状态和金额。缺少字段时降低结论或记录缺口。[工具契约](../../packages/contracts/src/tools.ts)

**验证边界。** 引语、计数字段和支付明细的程序检查能核对结构、摘录、引用范围与时间边界。来源身份、页面真实性、语义是否直接表达理由、交易与目标服务的可比性仍须核验。独立确认分支同时要求独立来源、成交语义核验及引文匹配。当前 intake 的来源独立性是 pending。合规变体的文字经过结构和数字检查，规避理由本身仍是假设，需在新深挖中重新审查。变体数字检查覆盖 Unicode 数字、常用中文数字及常见英文数词；提示词应选不含数字的措辞。

## 测试结果

2026-11-28 按任务书顺序在仓库根目录运行了六项检查，全部通过。

| 检查命令 | 实际结果 | 退出码 |
| --- | --- | --- |
| `npm test -- --maxWorkers=1 --minWorkers=1` | 13 个测试文件、358 项测试全部通过，Vitest 用时 351.67 秒。含调度与重放 38 项、角色契约 54 项、假后端协议 199 项。 | 0 |
| `npm run typecheck` | 根项目与桌面 preload 的 TypeScript 检查均通过。 | 0 |
| `npm run lint` | ESLint 通过。 | 0 |
| `npm run format:check` | Prettier 检查通过，所有匹配文件均符合格式要求。 | 0 |
| `npm run typecheck:renderer` | 渲染层 TypeScript 检查通过。 | 0 |
| `npm run test:renderer` | 构建通过，`App.test.tsx` 的 14 项测试全部通过，Vitest 用时 2.92 秒。 | 0 |

差异核对时修正了平台销量的回归用例。它现在使用已注册的 `reachable_demand` 指标，并断言失败原因是用平台销量推算可触达订单。卡片数字校验也补上了英文销量标签和全角数字的识别，测试覆盖无引用的“已售 99 件”“99 sold”和“９９ buyers”。

后端协议和 Electron 集成测试使用仓库内的假 CLI。真实 Codex 与服务端 schema 验证仍由审查者按交接说明复核。
