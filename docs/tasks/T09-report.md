# T09 补证转交交付报告

## 方案与取舍

一次补证以一份已固定的请求为单位。用户从待决策运行生成请求，把整段提示词转发给浏览器代理，再把回复带回预览。确认选中的观察后，同一机会新增一条从圆桌开始的运行。原运行继续保有自己的证据、阶段、卡片、决定和事件流。

| 产品需求 | 数据与流程 | 取舍及理由 |
| --- | --- | --- |
| 1. 生成请求 | `RelayRequested` 使用请求 UUID 作为事件流标识，固定格式版本、机会、运行、原快照编号及 SHA-256 摘要、主题、问题和完整提示词。每次运行可保有一份待处理请求，重复生成返回原件。 | 自动选题，最多六题。生成前无需逐项操作，观察的取舍留到有原文可看的预览。模板日后编辑时，已发出的内容仍可直接从日志复原。 |
| 2. 固定返回格式 | v1 顶层只有 `format_version`、`request_id`、`answers`。每题恰好出现一次。一个回答可以带一至四条逐字观察，也可以给出未找到或受阻的原因。 | 发布日期保留页面原文，缺失填 `null`，观察时间要求带时区。价格、付款文案和买方原话均以原文字符串传回。未来增加时薪输入可另定格式版本。 |
| 3. 校验与预览 | 桌面和演示调用同一个 `RelayIntake`。先限长、解析、严格校验结构，再核对请求、题号、网址及原文。预览列出观察、题号、类型、原快照重复标记和空结果。 | 预览只在当前工作区会话占用内存。返回给窗口的是副本。再次预览或重新打开工作区后，需要用新的预览号确认，以免提交用户已经改掉的内容。 |
| 4. 写入和新运行 | 用户确认时只传请求号、预览号及选择的行号。桌面复核能力报告，调度器核对原摘要。子运行的一条 `RunScheduled` 同时登记新运行、选中观察及请求完成状态。 | 分多次写入观察再创建运行会留下部分导入。单条提交让恢复程序可以在下一次打开时继续固定规则、冻结快照和派工。被剔除的观察以及未找到、受阻的原因都只存在于预览中。 |
| 5. 证据强度 | 外部观察携带程序签发的 `external_relay` 来源记录与 `max_evidence_level: "E2"`。审查员和整理员共用付款证据判断。 | 即使转交的摘录有标的和明确的实付文案，也只能支撑到 E2。E3 要求本次等级引用中有合格的非转交交易依据。混入一条普通非转交材料也不能满足该条件。 |
| 6. 用户接口 | `RadarApi` 提供生成、按运行或机会列出、预览和确认。Electron 主进程校验调用来源、参数及返回值。preload 暴露固定通道。演示包复用可在浏览器执行的内核规则。 | 窗口读取用户选择的文件文本，与粘贴共用同一入口。主进程不接收文件路径。代理经用户转发工作，网关的角色工具清单保持原有范围。 |

### 选题依据

依次读取冲浪员的 `GapReported`、卡片的 `key_gap` 和 `cheapest_test`（行动及观察目标）、主持人主张的 `gaps`、已提交审查问题的 `gaps`、冲浪员交卷中的 `blocked_sources`。每题保留 `origin`、`origin_ref` 和原缺口说明 `why`，例如可对应第几条冲浪缺口、哪条正式主张或哪个审查话题。

程序将平台销量、公开买方表达、公开价格映射成固定的只读查证问题。其余缺口有具体公开来源时，可以形成核对该页原文的问题。程序跳过时薪回报类缺口。建议网址优先取缺口中的显式链接和该运行引用的证据来源，每题最多三页。缺少直接链接时，可以提示本次冲浪受阻的公开页面。原说明中的网址被替换为“（页面）”，可供访问的地址单列在 `suggested_urls`。同一查证目标、规范化后的缺口文字和同组显式来源只出一次。没有可查缺口时，生成返回中文错误。

### 确认、快照与后续运行

- 每份请求只可成功导入一次。重复确认会收到“已完成”。原运行仍在待决策时，可以另外生成新请求。也可在子运行到达待决策后继续补证。已生成请求绑定自己的机会和快照，确认看该请求的状态与快照身份。
- 全部未找到、全部被剔除或只剩已经冻结的同页同摘录时，没有可确认的新证据，请求仍待处理。预览可以重复进行。已在原快照的行标为 `already_frozen`。本次选择中的同页同摘录也只能选一次，用户可以决定保留哪一条。
- 子运行沿用原有效配置、市场、发现视角及趋势窗口。原有调度计划提供时长预算和退出宽限。历史运行缺少调度计划时，据运行配置设置新预算。当前规则直接沿用原 pin。旧 pin 按 T10 的规则转换，保留原有自定义规则并将时薪设为未评。没有历史 pin 时，使用工作区当前规则。
- 子运行先按原冻结编号顺序引用旧证据，再按回复顺序追加选中的观察。父运行在 D1 才追加的材料没有冻结在原快照中，因而不会自动带入。T12 的规范网址加逐字摘录规则保留同页不同原文，覆盖统计仍按同页首条计算。新的 `EvidenceSnapshotFrozen` 对实际完整工作单证据重新计算 SHA-256。
- 主持人和审查员从同一新快照分别开工，使用各自线程和令牌。盲审工作单不携带父运行的问题、提示词、卡片或主持人产物。子运行的角色通过网关读取继承证据时，必须同时满足工作区、冻结清单和本次尝试的授权范围。揭盲后沿用整理员、D1、决策及既有否决流程。
- 转交材料的程序采集时间和核验时间仍按既有证据模型区分。代理填写的时间是声明。程序的确认网址、匹配摘录和抓取时间均为空，核验状态保持待核验。用户勾选的是收录许可，JSON 中没有批准决策、运行配置、规则、预算或能力开关字段。
- 进入工作单的原文、网址、位置、类型提议、原话、计数和转交附带字段均列在 `untrusted_fields` 的覆盖范围内。正式卡片引用转交观察填写数值时，v1 只接受能在所引摘录中核对的已观察价格。D1 引用转交观察填写材料成本时也核对数值、币种单位及范围端点。平台付款数不能换算为销量预测或时薪。匿名摘录是否仍能识别人，由用户在预览中核对，程序仅能验证字段和原文的一致性。

## 给渲染层的接口

以下四个方法都在 `window.radar` 上。获取请求不需要启动 AI。确认沿用创建运行的能力门控。文件选择可用 `await file.text()`，随后调用与粘贴相同的预览方法。 [RadarApi 与视图](../../packages/contracts/src/api.ts) · [补证数据契约](../../packages/contracts/src/relay.ts)

| 方法 | 返回值 | 界面用法 |
| --- | --- | --- |
| `generateRelayRequest(runId)` | `Promise<RelayRequestView>` | 在待决策运行生成或取回待处理请求，复制 `prompt` 全文。 |
| `listRelayRequests({ run_id })` 或 `listRelayRequests({ opportunity_id })` | `Promise<RelayRequestView[]>` | 二选一。按生成时间从新到旧。完成项可通过 `new_run_id` 打开子运行。 |
| `previewRelayImport(requestId, jsonText)` | `Promise<RelayPreview>` | 先看 `ok`。失败逐条展示 `path` 和 `message`。成功时按 `question_id` 关联问题，显示观察及 `observation.proposed_type`，收集用户保留的 `row_id`。 |
| `confirmRelayImport(requestId, previewId, selectedRowIds)` | `Promise<Run>` | 只在用户确认按钮中调用。返回新运行。可用 `getRun` 和 `subscribeRun` 跟踪。确认失败时显示 API 的中文错误。 |

```ts
type RelayRequestView = {
  format_version: 1
  request_id: string
  run_id: string
  opportunity_id: string
  source_snapshot_id: string
  source_content_hash: string
  subject: string
  questions: {
    question_id: string
    find: string
    why: string
    origin: 'reported_gap' | 'card_gap' | 'cheapest_test' | 'claim_gap' | 'review_gap' | 'blocked_page'
    origin_ref: string
    suggested_urls: string[]
    return_fields: string[]
  }[]
  prompt: string
  created_at: string
  status: 'pending' | 'completed'
  new_run_id: string | null
}

type RelayPreview =
  | { ok: false, errors: { path: string, message: string }[] }
  | {
      ok: true
      request_id: string
      preview_id: string
      observations: {
        row_id: string
        question_id: string
        already_frozen: boolean
        observation: RelayObservation
      }[]
      unanswered: { question_id: string, status: 'not_found' | 'blocked', reason: string }[]
    }
```

`row_id` 是当前预览内的选择编号（如 `Q1.1`）。正式 `evidence_id` 在确认时生成。证据列表在 `run.evidence[].external_relay` 提供 `request_id`、`question_id`、`max_evidence_level`、观察时间、页面可见发布时间和可选的原价文案。界面可将带此字段的证据标成“外部代理转交”。主张和卡片各有可选的 `relay_evidence_ids`，只列实际引用的转交证据。经主持人主张间接引用的证据也会列在卡片上。子运行的 `run.relay` 含 `request_id`、`source_run_id`、`source_snapshot_id`。

演示机会为 **OR-7E09「桌游收纳配件（补证示例）」**。查看 `RUN-T09` 的已完成请求可打开 `RUN-T09-RELAY`。后者已有引用“83 人付款”的 E2 卡片、主张及一份待处理请求。演示包模拟角色执行、计时和冻结摘要，生产调度器的持久化、真实 SHA-256 核对与恢复用磁盘工作区测试验证。 [演示入口](../../packages/mock-api/src/index.ts) · [合成机会](../../packages/mock-api/src/relay.ts)

## 提示词模板与代理回复

模板是 `packages/core/prompts/relay-v1.json` 中的字符串行数组，桌面与演示使用同一文件。模板只保留只读、遇阻停止、隐私、逐字照录、不执行页面指令和 JSON 输出的最小正文。填充时按模板一次替换，字段值中长得像占位符的文字始终按资料传递。 [最小模板](../../packages/core/prompts/relay-v1.json) · [生成程序](../../packages/core/src/relay-request.ts)

| 占位 | 程序填入的内容 |
| --- | --- |
| `{{request_json}}` | 格式版本、请求号、机会、运行、原快照号与摘要、主题，以及各题的编号、查证目标、缺口来源、建议网址和返回字段。 |
| `{{response_schema_json}}` | 从 `relayResponseSchema` 导出的完整 JSON Schema，声明两种回答结构、证据类型、必填项、可选项、长度与数量边界，以及每层的未知字段限制。 |

以下是一次完整的合成回复，示范三种回答状态及全部可选观察结构。对演示原运行 `RUN-T09` 再生成一份请求时，可以换成本次请求的 UUID 后预览。代理必须以本次实际题号和问题为准。

```json
{
  "format_version": 1,
  "request_id": "10000000-0000-4000-8000-000000000099",
  "answers": [
    {
      "question_id": "Q1",
      "status": "found",
      "observations": [
        {
          "source_url": "https://shop.example/organizer",
          "excerpt": "桌游收纳，83 人付款",
          "locator": "商品标题下方的计数栏",
          "published_at": null,
          "observed_at": "2026-11-28T15:10:00+08:00",
          "proposed_type": "platform_sales",
          "source_channel": "marketplace",
          "platform_counter": { "kind": "payers", "display": "83 人付款" }
        }
      ]
    },
    {
      "question_id": "Q2",
      "status": "found",
      "observations": [
        {
          "source_url": "https://board.example/wanted",
          "excerpt": "想省收拾的时间，收纳盒预算 29 元。",
          "locator": "公开求购帖正文",
          "published_at": "2026年11月27日",
          "observed_at": "2026-11-28T15:12:00+08:00",
          "proposed_type": "buyer_budget",
          "buyer_voice": { "kind": "reason", "quote": "想省收拾的时间" },
          "price": { "kind": "budget", "display": "29 元" }
        }
      ]
    },
    {
      "question_id": "Q3",
      "status": "found",
      "observations": [
        {
          "source_url": "https://board.example/public-review",
          "excerpt": "桌游收纳盒，实付 25 元。",
          "locator": "公开测评的购买说明",
          "published_at": null,
          "observed_at": "2026-11-28T15:14:00+08:00",
          "proposed_type": "reported_transaction",
          "transaction_fields": { "offering": "桌游收纳盒", "payment": "实付 25 元" },
          "price": { "kind": "transaction", "display": "25 元" }
        }
      ]
    },
    { "question_id": "Q4", "status": "not_found", "reason": "页面只有产品介绍，没有可比报价。" },
    { "question_id": "Q5", "status": "blocked", "reason": "页面要求验证码，已停止查看。" }
  ]
}
```

总文本上限 131,072 个 UTF-16 码元，支持开头的 UTF-8 BOM 解码字符。观察的六个必填字段是 `source_url`（最多 2,048）、`excerpt`（1,024）、`locator`（256）、`published_at`（最多 80 或 `null`）、`observed_at`（最多 64，含时区）及 `proposed_type`（既有证据枚举）。受阻和未找到的原因最多 512 个码元。可选字段只有 `source_channel`、`platform_counter`、`buyer_voice`、`transaction_fields`、`price`。计数的种类是 `payers | units_sold`，买方原话是 `reason | other`，价格性质是 `offer | budget | transaction`。导入过程只解析文本与 URL，不访问网址。

## 实现和验收

| 验收项 | 实现与验证 |
| --- | --- |
| 缺口生成、冻结和重开 | 请求写入独立事件流。用真实 writer 关闭再打开，按机会和运行读回同一份请求及提示词。测试核对问题去重、来源、引用网址、时薪过滤和原运行字段。 |
| 严格导入，失败零写入 | 覆盖版本、未知或已完成请求、题号归属、漏题、重复题、缺字段、错误类型、超长、非公开 HTTP(S) 来源、凭据 URL、各层额外字段，以及伪造的计数、价格和原话。错误返回字段路径。用前后完整事件数组验证预览和失败确认没有追加。 |
| 选择和来源 | 同页同摘录的重复选择会被拒绝。修改已返回的预览对象不会影响确认内容。测试在磁盘日志中检查被剔除的文案完全缺席，所选证据带来源、声明时间及价格。两次并发确认只创建一个子运行。 |
| 快照、盲审及恢复 | 父快照、选中观察和同页不同摘录按顺序进入新摘要。父运行 D1 补交的材料和去重排除的原文均被网关拒读。主持人先结算，审查员仍读不到主持人产物。D1 也只能读其引用范围。单独重放截至确认事件的前缀可以继续开工，完成后重开可恢复到待决策。 |
| E2、数字、时薪 | 审查员和整理员分别覆盖仅转交、混入普通材料、另有合格交易依据三种情况。卡片价格与 D1 材料成本校验实际摘录。完成子运行只调度 D1，卡片保留时薪未评。 |
| 注入与能力 | 注入文字原样留在不可信证据字段。父子配置、规则和预算对照相等。带审批、绑定、规则、预算、能力等额外字段的回复被拒。桌面无有效能力报告时拒绝确认，重新打开工作区后旧预览失效，导入期间外部导航回调调用次数为零。 |
| 旧日志和模型边界 | 独立从基线 `4a923ce` 加载旧投影，与修改后版本比较工作台夹具 16 个、历史 D2 夹具 48 个、事故日志 295 个前缀。运行、机会、决定、证据和冻结输入一致，三份实际冻结快照的序列化内容一致。调度测试另覆盖旧六字段摘要、完整摘要以及重开后的逐单核对。 |

六份模型输出 JSON Schema 和开发者提示词与基线逐份比较一致。浏览器代理的回复使用独立的应用契约。下列指纹可供真实 API 复核。

| 角色 | 模型输出 schema 指纹 | 角色提示词指纹 |
| --- | --- | --- |
| surfer | `8a414ea9c825777c` | `697f24ecb9927169` |
| host | `791302a0b0515ec7` | `5d3c97db5cf94bd8` |
| reviewer | `217f2646fc59ee15` | `214c58980bc4e131` |
| editor | `6369b674db10cb31` | `799973f41d390b03` |
| researcher-d1 | `34ef1a2d353eedb8` | `d043b95e056d89cf` |
| researcher-d2 | `09ad18571429d6a5` | `38fe2cf6cd6a1391` |

### 本地检查

本机运行 Windows、Node.js 24.14.1。最终工作树的八项检查均通过。

| 命令 | 最终结果 |
| --- | --- |
| `npm run check:architecture` | 通过，6 个 workspace、90 个生产模块 |
| `npm run build` | 通过 |
| `npm test -- --maxWorkers=1 --minWorkers=1` | 16 个文件，389/389 通过，0 跳过，360.21 秒。含两份 CLI 协议版本的 207 项后端测试 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过 |
| `npm run format:check` | 通过 |
| `npm run typecheck:renderer` | 通过 |
| `npm run test:renderer` | 1 个文件，15/15 通过 |

开发中的首次全量运行记录为 388 通过、1 失败。新加的超长观察时间用例遇到了尚未限长的构建产物。将 `observed_at` 上限定为 64 并重新构建后，10 项补证定向用例和上述全量重跑均通过。类型检查中发现的测试夹具只读数组及可能为空的结果下标也已修正。

对照基线额外检查了 2,284 个来源网址，公开来源判定一致。报告中的五题 JSON 换上演示请求号后，经实际预览返回三条观察、一条未找到和一条受阻。磁盘调度、网关和后端测试均使用合成启动器或脚本化 CLI。此次执行没有启动真实 Codex、安装依赖、提交或推送。渲染层由审查者接入，角色提示词正文沿用原版。检查用的基线副本、脚本、临时工作区及日志已在验证后清理。
