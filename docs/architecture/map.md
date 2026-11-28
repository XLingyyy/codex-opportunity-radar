# 工程地图

本工作台把公开调研、证据冻结、圆桌与盲审、机会卡和落地调研串成一次运行，由用户登记决策。代码以 npm workspaces 组织，六个包共用 TypeScript。早期产品设想见 [设计稿](../design.md)，已交付能力和历史决策可从 [交接记录](../handoff/2026-11-27-session-3.md) 追溯。

## 进程与依赖方向

```mermaid
flowchart LR
  UI["React 渲染进程"] -->|"window.radar"| Preload["沙箱 preload"]
  Preload -->|"白名单 IPC"| Main["Electron 主进程 / DesktopHost"]
  UI -. "仅开发与测试" .-> Mock["mock-api"]
  Main --> Core["core / Scheduler 与 WorkspaceWriter"]
  Main --> Backend["codex-backend / WorkerLauncher"]
  Backend -->|"stdio JSON-RPC"| CLI["固定版本的 Codex app-server"]
  CLI -->|"MCP stdio"| Gateway["gateway"]
  Gateway -->|"本地套接字与 attempt token"| Core
  Core --> Log["工作区 events.jsonl"]
  Mock --> Projection["core/projection"]
  Main --> Contracts["contracts"]
  Core --> Contracts
  Backend --> Core
  Gateway --> Contracts
  Projection --> Contracts
```

图中的进程连线表示运行时消息。代码依赖方向单独列在下表，调度器只认识 `WorkerLauncher`，由主进程组装实际适配器。

| 所有者 | 稳定入口与职责 | 修改时的契约 |
| --- | --- | --- |
| `packages/contracts` | 包主入口提供 Zod 模式、事件载荷、角色输出、运行配置和 `RadarApi`。`/ipc` 提供本地二进制帧协议。 | 领域契约可在浏览器使用。只有帧编码依赖 Node。旧日志按事件版本读取。 |
| `packages/core` | `WorkspaceWriter` 管持久化和租约，`Scheduler` 管预算、恢复与阶段推进，`/projection` 提供可在浏览器执行的读模型。 | 业务运算由投影、证据、评分和输出验证代码拥有。落地输出校验位于 `research-validation.ts`，其余角色和通用校验流水线位于 `validation.ts`。补证选题与机会描述在 `relay-questions.ts`，请求封装、会话预览、子运行重放分别在 `relay-request.ts`、`relay-import.ts`、`relay-run.ts`。真实适配器和用户界面通过公开入口使用这些规则。 |
| `packages/codex-backend` | `CodexWorkerLauncher`、`AppServerBackend`、探针与进程所有权。协议按 CLI 版本选择。通过 `@radar/gateway/stdio` 解析子进程入口。 | 契约包的 `capabilityGates` 从检查明细推导能力，`capabilityEnabled` 同时核对报告开关和明细。桌面与后端共用判定。后端另核对该次尝试的约束。已登记的两份协议快照各自对应真实版本。 |
| `packages/gateway` | MCP 工具目录与 `forwardTool`，将角色请求交给本地 writer。 | 权限、幂等和持久回执由 writer 验证。网关不持有业务状态。 |
| `packages/mock-api` | `createMockApi` 与固定演示数据，运行在开发预览与测试中。 | 回放走真实投影，合成执行和计时归演示包，固定规则通过 `@radar/core/rules/*.json` 读取。 |
| `apps/desktop` | main 组装会话和 IPC，preload 暴露 `RadarApi`，renderer 通过 `loadApi` 获取它。 | 文件和进程权限止于主进程。组件只消费 API 视图，设计变量在 `styles.css`，共享控件在 `ui.tsx`。 |

## 文件级依赖图与边界检查

在根目录执行 `npm run check:architecture` 检查各 workspace 的生产源码。执行 `npm run --silent check:architecture -- --dot` 可输出当前文件级 Graphviz 图，实线表示运行时边，虚线表示显式类型依赖。扫描覆盖 TS、TSX、preload 的 CTS，以及静态导入、再导出、字面量动态导入和网关可执行入口。外部协议生成物和测试夹具单独维护。

包的 `exports` 界定可访问的入口。`scripts/architecture.mjs` 约束包和桌面三个进程之间的方向，检查运行时循环，并从 renderer、演示和可移植投影入口遍历 Node/Electron 依赖。preload 中的通道常量由 TypeScript 内联，运行中的窗口和 IPC 测试另外验证实际桥接。

## 持久状态和派生状态

| 数据 | 权威位置 | 生命周期与读取路径 |
| --- | --- | --- |
| 机会、配置快照、证据、结算、人工决定、经营参数版本 | 独占 writer 追加的 `events.jsonl` | `store.ts` 负责序号、幂等、刷盘与损坏尾部隔离。`manifest.json` 记录兼容版本和已提交位置。 |
| 阶段、机会状态、卡片、材料、最近决定 | `project` 的事件归约 | `role-data.ts` 组装卡片或发现模式的零推荐结果。`scoring.ts` 按固定规则评分，`delivery.ts` 根据运行偏好和有出处的模型判断筛选候选。调度器与人工批准入口共用 `workbench.ts` 的落地拦截判定。重开工作区由日志重建。 |
| 补证请求、转交来源与子运行 | 请求自身事件流的 `RelayRequested` 固定主题、问题、原快照编号和摘要，以及完整提示词。重开工作区或取回待处理请求时直接读取已签发的 v1 载荷。子运行的 `RunScheduled.relay_import` 一次提交选中观察、请求完成和新运行。 | 缺口的证据编号和同次尝试报告的受阻页面由运行事件还原，供新请求选页。预览号仅在当前会话有效。确认后调度器冻结新摘要，再向圆桌和盲审签发租约。读模型用 `external_relay` 和 `relay_evidence_ids` 追溯材料，`assessment.ts` 与角色输出校验执行等级上限。 |
| 活动尝试、占用时长、剩余预算、重试次数 | `schedule-view.ts` 从相同日志归约的调度视图 | `Scheduler` 按序消费。不确定的旧进程保留占用直到确认终止。 |
| 写锁、活动令牌与进程归属 | 工作区锁、writer 内存、后端 owner 收据 | 令牌绑定工作区、运行、角色、尝试与租约代次。重开后按事件和收据恢复。 |
| 评分、提示词和模型输出约束 | `core/rules`、`core/prompts`、`contracts/src/roles` | 新运行固定有效规则，`work-order.ts` 选择各角色能看到的数据并固定提示词和 schema 指纹。旧运行依据自己的 pin。 |
| 工作区列表、工作区标识、能力缓存 | 桌面 userData、工作区 `workspace-id.json`、按 CLI 路径和版本分桶的报告 | `RecentWorkspaces`、`DesktopHost`、`Capabilities` 各自维护。缺少有效检查时，相关 AI 阶段保持关闭。 |
| 市场偏好、交付方式、发现视角、趋势窗口 | 工作区默认由 `MarketPreferenceSet` 保存，`RunScheduled.run.config.market` 固定本次偏好 | `deliveryModeFor` 将缺失的交付方式解释为 `unrestricted`。冲浪员、主持人、审查员、整理员和 D1 从工作单的 `delivery_mode` 读取有效值。补证和合规变体深挖沿用父运行的配置。 |
| 选择的机会、标签页、弹窗与表单 | renderer 的 React 状态 | 切换工作区重建视图。后端事件触发重新读取。 |

## 按变更类型定位代码

| 变更任务 | 主要修改位置 | 一起验证的边界 |
| --- | --- | --- |
| 页面、设计变量、展示标签与交互 | renderer 的页面与 tabs、`styles.css`、`ui.tsx`、`labels.ts` | 窗口通过 `RadarApi` 获取数据。界面改变由 renderer 测试检查，桥接改变再运行生产窗口自检。 |
| 研究规则、角色输出与评分 | `contracts/src/roles`、core 的规则文件、提示词与角色校验 | 规则版本随运行固定。检查旧日志、评分、工作指令及模型 schema 指纹。 |
| 线上交付边界 | 主持人判断发现候选，整理员判断独立主题。`delivery.ts` 提供原数组的可选下标，`validation.ts` 校验主线身份和冻结证据引用。 | 卡片在 `delivery_boundary` 区分越界与待补证。揭盲后若所有候选均需线下环节，`research.discovery_exclusion` 保存逐项理由，整理与 D1 均跳过。合规否决与变体保留各自字段。改动时检查双盲、两版评分、跳过后重启及真实和演示决策入口。 |
| 用户 API、回执与事件格式 | `contracts/src/api.ts`、`desktop-ipc.ts`、`events.ts`、`schedule.ts` | main 在 IPC 边界校验值，preload 实现公开通道。变更同时验证真实入口与使用同一契约的演示入口。 |
| 外部代理补证 | `contracts/src/relay.ts` 定义 v1 请求、回复、预览和 IPC 结果。新请求优先取卡片的关键缺口与最便宜验证。`relay-text.ts` 处理选题所用的文本和近义比较，`relay-pages.ts` 按题关联公开页面。`core/prompts/relay-v1.json` 填入请求 JSON 和回复 schema。桌面 main/preload 与 `mock-api` 提供相同的四个方法。 | 用户从受信窗口确认预览并通过原有能力检查后，调度器提交。角色只读该次工作单获准的证据，跨运行读取还须命中子运行的冻结清单。演示与生产共用选题、校验、来源投影和 E2 上限。 |
| 持久化、缓存与状态推导 | `store.ts`、`writer.ts`、`read-model.ts` 和相应归约函数 | 测试追加、断点恢复、幂等和连续重放。桌面偏好及能力报告的可替换元数据走同一原子写入口。 |
| 运行配置、环境与身份 | 运行配置在 `contracts/src/domain.ts`，CLI 发现和子进程环境在 backend 的 `process.ts`，workspace 标识在 DesktopHost 打开工作区时核对 | 运行开始固定配置。能力开关由契约从检查明细推导，工作令牌仅能使用已授予的租约。 |
| 错误、重试和诊断 | `contracts/src/failure.ts`、backend 的 `protocol.ts` 和 `stderr.ts`、core 的调度器 | 公开分类、诊断脱敏、阶段重试与文件共享冲突的重试各有独立调用边界。按层运行协议、调度或存储用例。 |
| 目录、包入口与公共工具 | workspace 的 `exports`、直接依赖声明、根 TypeScript 配置及 `scripts/architecture.mjs` | 改依赖时运行架构检查与类型检查。纯业务算法随所属概念放置，跨包资源经导出路径访问。 |

## 技术选择与验证入口

- 各 TypeScript 入口继承根配置的严格类型和未使用声明检查。project references 构建服务侧 ESM 和 preload 的 CommonJS。Vite 负责 React 渲染层，桌面启动自检验证生产构建和 preload 实际握手。
- Zod 校验边界，模型侧采用转换后的 JSON Schema。协议快照由 Ajv 校验。它们分别服务于应用数据、模型输出和外部线协议。
- `failure.ts` 定义可公开的失败类别与说明。后端分类，调度器根据持久化结算决定能否重试。主进程日志以事件名、标识和类别为主。窗口通过经过校验的 IPC 接收可展示的信息。
- 操作系统、环境变量和启动方式集中于进程启动、MCP stdio、Electron 入口。内核读取工作区规则，浏览器不直接读取磁盘或环境凭据。
- Vitest 的根配置覆盖包、主进程、preload/IPC 和网关。renderer 用 jsdom 与 Testing Library。协议快照、合成历史 D2、同页多摘录和阶段恢复都有专门用例。

当前治理批次、验收命令和需要产品判断的事项见 [进度与任务池](progress.md)。选型取舍见 [决策记录](decisions.md)。
