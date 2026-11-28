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
| `packages/core` | `WorkspaceWriter` 管持久化和租约，`Scheduler` 管预算、恢复与阶段推进，`/projection` 提供可在浏览器执行的读模型。 | 业务运算由投影、证据、评分和输出验证代码拥有。落地输出校验位于 `research-validation.ts`，其余角色和通用校验流水线位于 `validation.ts`。真实适配器和用户界面通过公开入口使用这些规则。 |
| `packages/codex-backend` | `CodexWorkerLauncher`、`AppServerBackend`、探针与进程所有权；协议按 CLI 版本选择。通过 `@radar/gateway/stdio` 解析子进程入口。 | 契约包的 `capabilityGates` 从检查明细推导能力，`capabilityEnabled` 同时核对报告开关和明细。桌面与后端共用判定；后端另核对该次尝试的约束。已登记的两份协议快照各自对应真实版本。 |
| `packages/gateway` | MCP 工具目录与 `forwardTool`，将角色请求交给本地 writer。 | 权限、幂等和持久回执由 writer 验证；网关不持有业务状态。 |
| `packages/mock-api` | `createMockApi` 与固定演示数据，运行在开发预览与测试中。 | 回放走真实投影，合成执行和计时归演示包，固定规则通过 `@radar/core/rules/*.json` 读取。 |
| `apps/desktop` | main 组装会话和 IPC，preload 暴露 `RadarApi`，renderer 通过 `loadApi` 获取它。 | 文件和进程权限止于主进程。组件只消费 API 视图，设计变量在 `styles.css`，共享控件在 `ui.tsx`。 |

## 文件级依赖图与边界检查

在根目录执行 `npm run check:architecture` 检查各 workspace 的生产源码。执行 `npm run --silent check:architecture -- --dot` 可输出当前文件级 Graphviz 图，实线表示运行时边，虚线表示显式类型依赖。扫描覆盖 TS、TSX、preload 的 CTS，以及静态导入、再导出、字面量动态导入和网关可执行入口。外部协议生成物和测试夹具单独维护。

包的 `exports` 界定可访问的入口。`scripts/architecture.mjs` 约束包和桌面三个进程之间的方向，检查运行时循环，并从 renderer、演示和可移植投影入口遍历 Node/Electron 依赖。preload 中的通道常量由 TypeScript 内联，运行中的窗口和 IPC 测试另外验证实际桥接。

## 持久状态和派生状态

| 数据 | 权威位置 | 生命周期与读取路径 |
| --- | --- | --- |
| 机会、配置快照、证据、结算、人工决定、经营参数版本 | 独占 writer 追加的 `events.jsonl` | `store.ts` 负责序号、幂等、刷盘与损坏尾部隔离。`manifest.json` 记录兼容版本和已提交位置。 |
| 阶段、机会状态、卡片、材料、最近决定 | `project` 的事件归约 | `role-data.ts` 组装研究结果，`scoring.ts` 按固定规则计算得分及推荐资格，`workbench.ts` 提供查询。重开工作区由日志重建。 |
| 活动尝试、占用时长、剩余预算、重试次数 | `schedule-view.ts` 从相同日志归约的调度视图 | `Scheduler` 按序消费；不确定的旧进程保留占用直到确认终止。 |
| 写锁、活动令牌与进程归属 | 工作区锁、writer 内存、后端 owner 收据 | 令牌绑定工作区、运行、角色、尝试与租约代次。重开后按事件和收据恢复。 |
| 评分、提示词和模型输出约束 | `core/rules`、`core/prompts`、`contracts/src/roles` | 新运行固定有效规则，`work-order.ts` 选择各角色能看到的数据并固定提示词和 schema 指纹。旧运行依据自己的 pin。 |
| 工作区列表、工作区标识、能力缓存 | 桌面 userData、工作区 `workspace-id.json`、按 CLI 路径和版本分桶的报告 | `RecentWorkspaces`、`DesktopHost`、`Capabilities` 各自维护。缺少有效检查时，相关 AI 阶段保持关闭。 |
| 市场偏好、发现视角、趋势窗口 | 工作区事件与运行创建时的配置 | 运行开始时固定。展示层负责中文文案与格式。 |
| 选择的机会、标签页、弹窗与表单 | renderer 的 React 状态 | 切换工作区重建视图。后端事件触发重新读取。 |

## 技术选择与验证入口

- 各 TypeScript 入口继承根配置的严格类型和未使用声明检查。project references 构建服务侧 ESM 和 preload 的 CommonJS。Vite 负责 React 渲染层，桌面启动自检验证生产构建和 preload 实际握手。
- Zod 校验边界，模型侧采用转换后的 JSON Schema；协议快照由 Ajv 校验。它们分别服务于应用数据、模型输出和外部线协议。
- `failure.ts` 定义可公开的失败类别与说明；后端分类，调度器根据持久化结算决定能否重试；主进程日志以事件名、标识和类别为主。窗口通过经过校验的 IPC 接收可展示的信息。
- 操作系统、环境变量和启动方式集中于进程启动、MCP stdio、Electron 入口。内核读取工作区规则，浏览器不直接读取磁盘或环境凭据。
- Vitest 的根配置覆盖包、主进程、preload/IPC 和网关。renderer 用 jsdom 与 Testing Library。协议快照、合成历史 D2、同页多摘录和阶段恢复都有专门用例。

当前治理批次、验收命令和需要产品判断的事项见 [进度与任务池](progress.md)。选型取舍见 [决策记录](decisions.md)。
