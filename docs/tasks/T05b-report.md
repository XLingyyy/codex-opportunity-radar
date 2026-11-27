# T05b Electron 外壳与真实接线实施报告

桌面主进程已接入工作区写者、调度器和 Codex launcher，渲染层通过沙箱 preload 的 `window.radar` 使用 17 个固定方法。根测试 191/191、渲染层测试 5/5 通过。Electron 二进制、编译产物和合成网关提交均已验证。自动审批拒绝执行窗口启动命令，GUI 加载、开发窗口联动退出及浏览器主进程下的网关仍需审查者复测。本次仅使用假 CLI，没有启动真实 Codex，也没有执行 Git 提交或推送。

## 对应验收项

| 项 | 本次证据 | 结果 |
| --- | --- | --- |
| 1　工作区宿主 | 独立宿主测试使用假目录选择器、假 launcher 和真实写者。覆盖非空目录、临时目录、应用及仓库目录、无清单、取消选择、最近十项的去重和排序、损坏备份、忘记与恢复、移动后 ID 稳定。另测缺少能力报告、发现机会与 run 的关联、全局三槽、活动 attempt 拒绝切换、订阅分流和退订、补料与决策、退出等待结案并保留排队工作。能力测试另核对并发复查只执行一次、探针目录清理、CLI 路径或版本变化后缓存失效。 | 7 项通过。[宿主测试](../../apps/desktop/test/host.test.ts) |
| 2　IPC | 对每个入口校验所属窗口、主框架和文档 URL，按 zod 契约解析参数和返回值。实际处理器测试覆盖其他文档、子框架、夹带路径、错误协议、错误参数、异常及不合法的返回值。调用方收到简短中文错误。 | 通过。[IPC 处理器](../../apps/desktop/src/main/ipc.ts) · [IPC 测试](../../apps/desktop/test/ipc.test.ts) |
| 3　preload | 测试加载编译后的 CommonJS，以替身捕获 `exposeInMainWorld`，逐项对照 API、注册通道和实际调用通道。产物只有一次 `require("electron")`。订阅测试覆盖回执到达前的事件和退订，以及窗口订阅的集中清理。 | 与第 2 项合计 2 项通过。[通道定义](../../packages/contracts/src/desktop-ipc.ts) · [preload](../../apps/desktop/src/preload/index.cts) |
| 4　网关进程 | 使用已安装的 `electron.exe`，以 Node 模式运行桌面能力检查，经过生产后端、owner、假 app-server、真实 stdio 网关及真实写者。探针按 ID、序号、attempt 和 nonce 对上提交回执。假 CLI 在入口检查环境，一旦发现 `ELECTRON_RUN_AS_NODE` 就失败。 | 1 项通过。覆盖 Electron 可执行文件及子进程链；带 GUI 的 Electron 主进程另有复测入口。[集成测试](../../apps/desktop/test/gateway.test.ts) · [Electron 测试入口](../../apps/desktop/test/gateway-electron.mjs) |
| 5　窗口启动 | 生产渲染层构建通过，输出 `dist/renderer/index.html` 及相对路径资源。已提供隐藏窗口自检，使用独立空配置目录，经真实 bridge 查询工作区，等到 React 挂载后才输出 `RADAR_RENDERER_READY`。 | **待 GUI 复测。** 自动审批在执行 `npm run start -w @radar/desktop -- --test-smoke` 前返回 `blocked by policy`，未给出更具体原因。未取得加载标记或应用退出码。[主进程入口](../../apps/desktop/src/main/index.ts) |
| 6　回归 | 根目录单元和集成测试、两套类型检查、lint、格式检查和渲染层测试均已执行。 | 六条指定命令均通过。详见下表。 |

## 依赖与构建

从 npmmirror 的 Electron 发布时间记录筛选正式的三段版本号。截至 2026-11-26，符合发布至少两周条件的最高稳定版本是 **45.3.0**，发布时间为 2026-11-10 21:11:56 UTC。已将精确版本写入桌面包的 devDependencies 和根锁文件。本机 Node 为 24.14.1。

安装使用 npmmirror registry 和 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`，清除了安装进程的代理环境变量。npm 与 Electron 缓存分别位于仓库的 `workspace/npm-cache` 和 `workspace/electron-cache`。在根目录执行的安装及版本验证命令如下。

```powershell
npm install -D -E electron@45.3.0 -w @radar/desktop --cache workspace/npm-cache --no-audit --no-fund
npx --no-install electron --version
```

版本验证触发二进制下载，最终输出 `v45.3.0`。开发启动使用 Node 和已有的 Vite。Vite 成功监听固定端口后才启动 Electron；Electron 退出会关闭开发服务器，开发进程退出会通知 Electron 关闭。桌面开发模式使用外部 ESM 与 Vite 的 HMR WebSocket，避免 React Refresh 的内联脚本与开发 CSP 冲突。

## 数据、能力与退出

- 工作区清单及事件格式沿用 v1。持有写者锁后，宿主用 `workspace-id.json` 保存稳定 ID；已有调度历史的工作区沿用首条 `RunScheduled` 的工作区 ID。最近记录只保存 ID、绝对路径和上次打开时间。展示路径折叠主目录前缀。
- 发现模式配置新增可选的 `opportunity_id`，旧发现事件可继续重放。宿主先登记主题机会，按 UUID 前缀生成 `OR-` 短码并处理碰撞，再调用调度器。投影维护 `latest_run_id`，机会详情也能查到发现运行。候选拆分仍属 G8。
- 获取能力报告时只识别 CLI 路径、读取版本并查缓存。缓存按路径与版本的 SHA-256 分文件保存。找不到匹配报告时，各检查为 `not_tested`，三个能力开关均关闭。启动运行前再次核对当前报告和研究阶段的依赖检查；角色启动时仍执行原有后端门控。
- 桌面探针将写者、合成材料和角色工作目录分开放在 `userData/probes/<uuid>` 内，结束时清理。桌面模式不在系统临时目录写 canary，因此 `temp_exposure` 如实保留为 `not_tested`；独立命令行探针保留原来的临时目录实测。正式工作区的主进程日志只写事件类型、标识和错误类别。
- 写者在持久化新事件后通知订阅者；重复幂等写入不会再次推送。人工补料和决策均只追加对应业务事件。退出先停止分配新 attempt，取消有活动 attempt 的运行，最多等待十秒。未确认停止的 attempt 留给下次打开时的恢复逻辑。

## 本地命令结果

| 命令 | 最终结果 |
| --- | --- |
| `npm run build` | 通过，产出 ESM 主进程和 CommonJS preload |
| `npm run build:renderer -w @radar/desktop` | 通过，Vite 对依赖 zod 的两条注释给出构建提示 |
| `npm test` | 通过，12 个文件，191/191，其中本任务新增 10 项 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过 |
| `npm run format:check` | 通过 |
| `npm run typecheck:renderer` | 通过 |
| `npm run test:renderer` | 通过，1 个文件，5/5 |

首次原有测试回归为 180/181。一条探针测试发现普通 Windows Node 运行时的 `command/exec` 多了空的 `env` 字段。已恢复原参数形状，仅在 Electron 运行 Node 辅助命令时传必要环境，原断言保持有效。最终完整测试输出位于 Git 忽略的 `workspace/t05b-final-tests.log`。

另行检查开发入口时，5199 端口已占用，未停止占用者。使用单独端口得到 Vite 首页和转换后的 TSX，核对到外部 HMR 入口；该附加检查未取得正常关闭的退出码。开发窗口和进程联动仍须在 5199 可用时复测。

## 交给前端

1. 启动先调用 `getWorkspace()`。为 `null` 时显示新建、打开和最近工作区；选择框取消时保留当前页面。最近项用 `workspace_id` 打开或忘记，`display_path` 只用于展示。切换成功后清空旧 run 的订阅并刷新机会和待办。当前渲染层仍会直接查询机会，首次启动可能显示“尚未打开工作区”。
2. 进入“能力与权限”用 `getCapabilityReport()`，用户点击“重新检查”才调用 `runCapabilityCheck()`。检查期间显示等待状态，按返回的分项结果更新界面。
3. 用户点击外链时调用 `openExternal(url)`。生产 HTML 已有 CSP meta，需按生产用途收紧，特别是去除开发 WebSocket 地址；证据摘录继续作为不可信文本展示。
4. 发现运行创建后，用返回的 `run.config.opportunity_id` 选中主题机会。IPC 已为新运行及关联机会提供真实数据。

## 审查者复测

在仓库根目录执行。先确保本次开发可使用 5199 端口。

```powershell
npm run dev
npm run start -w @radar/desktop
npm run start -w @radar/desktop -- --test-smoke
```

前两条分别运行并关闭窗口。开发窗口应从 `http://localhost:5199/` 加载，关闭后开发服务器应退出。生产窗口应从本地 `dist/renderer/index.html` 加载。第三条自建空测试配置，预期输出 `RADAR_RENDERER_READY` 并以 0 退出。

要单独验证浏览器主进程中的网关，从根目录运行下面的合成检查。该入口仅调用仓库中的假 CLI。预期输出 `RADAR_GATEWAY_COMMITTED`。

```powershell
npm run build
$env:RADAR_TEST_NODE = (Get-Command node).Source
.\node_modules\.bin\electron.cmd apps/desktop/test/gateway-electron.mjs
Remove-Item Env:RADAR_TEST_NODE
```

合入工作区选择页后，在应用中新建一个位于仓库、应用目录和系统临时目录之外的空工作区，再进入“能力与权限”完成检查。前端合入前，也可在开发窗口的开发者工具中分别执行 `await window.radar.createWorkspace()` 和 `await window.radar.runCapabilityCheck()`。**后一个调用会使用审查者本机的真实 Codex。** 预期工作区出现在最近列表中，重启后自动打开；能力报告显示该机实测结果，重开时读取匹配缓存。研究能力通过后再建发现运行，应能按返回的机会 ID 查到对应主题和最新 run。限额、版本不匹配或检查失败时，以界面报告及门控拒绝为准。

## T05b-1

普通启动和开发模式共用[启动脚本](../../apps/desktop/scripts/electron.mjs)。纯函数 `buildDesktopSpawnArgs` 为这两种模式设置 `windowsHide: false`，继承父进程的 `APPDATA`、临时目录和 CLI 配置，并继续从子进程环境中移除 `ELECTRON_RUN_AS_NODE`。只有自检设置 `windowsHide: true` 并重定向到独立配置目录。目录创建、清理和进程启动仍由 `launchDesktop` 负责。

[主进程入口](../../apps/desktop/src/main/index.ts) 以 `show: false` 创建窗口。普通和开发模式在加载页面前注册一次性 `ready-to-show` 监听器，首帧就绪时依次调用 `win.show()` 和 `win.focus()`。自检窗口保持隐藏。

[回归测试](../../apps/desktop/test/electron.test.mjs) 已纳入[根 Vitest 配置](../../vitest.config.ts)。三个用例均通过。

- `keeps the normal window visible and inherits the user environment`
- `keeps the development window visible and inherits the user environment`
- `hides the smoke window and isolates its profile`

| 验收命令 | 本次结果 |
| --- | --- |
| `npm test` | 通过，13 个文件，194/194，含上述 3 项 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过 |
| `npm run format:check` | 通过 |
| `npm run typecheck:renderer` | 通过 |
| `npm run test:renderer` | 通过，7/7 |
| `npm run start -w @radar/desktop -- --test-smoke` | 构建通过。Electron 启动时报告 Windows 沙箱进程无法读取 `node_modules/electron/dist`。该目录的 ACL 含 AppContainer 包 SID 条目，但缺少 `ALL APPLICATION PACKAGES` 条目。npm 报告启动脚本错误码 `2147483651`，未输出 `RADAR_RENDERER_READY`。 |

窗口自检待审查者在 Electron 沙箱可读取安装目录的 Windows 环境复测，预期输出 `RADAR_RENDERER_READY` 并以 0 退出。普通和开发模式的启动参数已通过单测，实际桌面上的显示和聚焦尚待确认。
