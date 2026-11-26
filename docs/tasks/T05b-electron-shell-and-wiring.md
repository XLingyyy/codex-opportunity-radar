# T05b Electron 外壳与真实接线

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。本任务需要联网安装依赖。

## 必读

- `docs/design.md` 第 2、5、6、7 节；审阅 P4（UI 边界）、P14
- `docs/handoff/2026-11-26-session-1.md` 第 3、4 节
- `docs/tasks/T05a-report.md`
- `packages/contracts/src/{api,ipc,domain,run}.ts`、`packages/core/src/{writer,scheduler,projection,store}.ts`、`packages/codex-backend/src/{launcher,backend,probe,process,manual}.ts`、`packages/mock-api/src/index.ts`
- 渲染层的数据入口 `apps/desktop/src/renderer/api.ts`（只读，不要改渲染层）

## 目标

`apps/desktop` 成为可以启动的 Electron 应用：主进程托管真实的写者、调度器和 Codex launcher，实现真实的 `RadarApi`；preload 只向渲染层暴露 `window.radar`。渲染层的改动（工作区选择页、重新检查按钮等）由审查者在本任务之后完成，**本任务不改 `apps/desktop/src/renderer`**。

## 范围

### 1. 依赖与构建

- 给 `@radar/desktop` 添加 `electron` 作为 devDependency，**固定精确版本**（选 npmmirror 上发布至少两周的最新稳定版），写进 `package-lock.json`。安装时设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`（项目的 npm registry 已是 npmmirror），不要走 `127.0.0.1:7897` 代理。沙箱只允许写仓库目录，所以安装时把缓存放进已被 git 忽略的 `workspace/`：`npm install -D electron@<版本> -w @radar/desktop --cache workspace/npm-cache`，并设置 `electron_config_cache=<仓库>\workspace\electron-cache`。用 `npx electron --version` 确认二进制已就位。不添加其他运行时依赖；开发脚本需要的进程编排用 Node 自己写，不引入 `concurrently` 之类的包。
- 新增 `apps/desktop/src/main/`（主进程，ESM）和 `apps/desktop/src/preload/`（preload，**CommonJS**：开启 `sandbox` 后 preload 不能用 ESM，也只能 `require('electron')`）。各自的 `tsconfig`，输出到 `apps/desktop/dist/main`、`apps/desktop/dist/preload`。根目录 `npm run build` 和 `npm run typecheck` 要覆盖它们。
- preload **只能引入 `electron`**。需要的类型从 `@radar/contracts` 以 `import type` 引入；运行时不得引入任何工作区包或 Node 模块。
- 脚本：
  - `npm run dev`（根目录）：构建 main/preload，启动 Vite 开发服务器（端口 5199），等它就绪后启动 Electron 并加载 `http://localhost:5199`；任一进程退出时结束另一个。
  - `npm run start -w @radar/desktop`：构建渲染层后用 `loadFile` 加载 `dist/renderer/index.html`。
  - 打包留到以后。

### 2. 窗口与安全

- `BrowserWindow`：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`，preload 为编译后的 CommonJS 文件。
- 禁止导航和新窗口：`will-navigate` 只允许开发服务器地址或打包后的 `index.html` 本身；`setWindowOpenHandler` 一律 `deny`。用户主动打开的外链经主进程 `shell.openExternal`，只允许 `https:`（以及 `http:`），其他协议拒绝。
- `session.setPermissionRequestHandler` 一律拒绝（摄像头、麦克风、通知、地理位置等）。
- 开发模式下通过响应头为渲染层设置 CSP：`default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws://localhost:5199`（Vite HMR 需要的部分写清楚）。生产模式的 CSP 由审查者写进 `index.html` 的 meta，主进程不要依赖它存在。
- 应用单实例（`requestSingleInstanceLock`）：同一个工作区不能被两个进程同时打开，写者锁已有的保护继续有效。
- **主进程中所有用 `process.execPath` 启动的 Node 子进程**（网关、探针用的辅助进程等）在 Electron 下指向的是 electron.exe。必须设置 `ELECTRON_RUN_AS_NODE=1`，或者改为显式传入 Node 可执行文件路径。用测试或启动自检证明网关子进程在 Electron 主进程中能正常启动。注意不要把这个环境变量泄露给 Codex 子进程。

### 3. IPC

- preload 用 `contextBridge.exposeInMainWorld('radar', api)` 暴露 `RadarApi`（含第 4 节新增的方法），每个方法对应一个固定的 `ipcRenderer.invoke` 通道。不暴露 `ipcRenderer` 本身、通用的 `invoke(channel, ...)` 或任何 Node 能力。
- `subscribeRun(id, listener)`：preload 向主进程申请订阅，主进程分配订阅 ID，把事件经 `webContents.send` 推到该订阅的固定通道；preload 只把属于该订阅的事件交给 listener；返回的取消函数通知主进程退订。窗口关闭或重载时，主进程清理该窗口的全部订阅。推送的事件只包括该 run 的事件，且经过 `eventSchema` 校验。
- 主进程的每个 `ipcMain.handle`：
  1. 校验 `event.senderFrame` 的 URL 是开发服务器地址或打包的 `index.html`，否则拒绝；
  2. 用 zod 校验参数（`runConfigSchema`、`materialSchema`、`decisionSchema` 等现有契约，新方法新增 schema）；
  3. 返回值也用对应契约校验后再发出；
  4. 错误只把简短的中文信息传回渲染层，不传堆栈和本地路径。
- 通道名和方法列表集中定义在一处（例如 `packages/contracts/src/desktop-ipc.ts`），preload 和主进程共用，用测试保证两边一致。

### 4. `RadarApi` 扩展（契约由本任务改，渲染层由审查者改）

在 `packages/contracts/src/api.ts` 中新增，并在 `packages/mock-api` 中实现（mock 中给出合理的合成行为，保证现有渲染层测试仍通过）：

```ts
interface WorkspaceInfo {
  workspace_id: string;     // 主进程分配的稳定 ID，渲染层只用它，不接触路径
  name: string;             // 目录名
  display_path: string;     // 仅用于显示；主目录部分替换为 "~"
  last_opened_at: string;
}
interface RadarApi {
  // 现有方法不变 …
  getWorkspace(): Promise<WorkspaceInfo | null>;           // 当前打开的工作区
  listRecentWorkspaces(): Promise<WorkspaceInfo[]>;         // 最近 10 个，最新在前
  openWorkspace(input: { kind: 'dialog' } | { kind: 'recent'; workspace_id: string }): Promise<WorkspaceInfo | null>;
  createWorkspace(): Promise<WorkspaceInfo | null>;         // 弹出目录选择框，选空目录
  forgetRecentWorkspace(workspace_id: string): Promise<void>;
  runCapabilityCheck(): Promise<CapabilityReport>;          // “重新检查”
  openExternal(url: string): Promise<void>;                 // 只允许 http/https
}
```

- 用户取消目录选择框时返回 `null`。渲染层**永远不传路径**；路径只来自主进程的系统对话框或主进程自己保存的最近列表。
- 没有打开工作区时，除工作区相关方法和 `getCapabilityReport` / `runCapabilityCheck` 外，其他方法抛出“尚未打开工作区”。

### 5. 主进程中的工作区宿主

新增一个可以脱离 Electron 单独测试的模块（例如 `apps/desktop/src/main/host.ts`），由它实现 `RadarApi`，Electron 相关代码只做薄的一层适配。

- **打开与新建**：
  - 新建：必须是空目录。拒绝位于 `os.tmpdir()`（及 `%TEMP%`、`%TMP%`）之下的目录（F2），拒绝位于应用安装目录或本仓库之内的目录（用 `app.getAppPath()` 和仓库根目录判断）。初始化后写入工作区清单。
  - 打开：必须是已有的工作区（存在清单且版本可读）。不是工作区的目录给出明确的中文错误。
  - 同一时间只打开一个工作区。切换工作区前，如果当前工作区有运行中的 attempt，拒绝切换并提示先取消运行；没有时按顺序关闭调度器、launcher 和写者。
- **最近列表**：保存在 `app.getPath('userData')/recent-workspaces.json`，只存 `workspace_id`、绝对路径和时间，最多 10 条。读取时用 zod 校验，损坏就当作空列表（保留原文件为 `.bak`），不要因此启动失败。启动时自动打开最近一次的工作区；打开失败则停在未打开状态，不弹错误框。
- **调度与 launcher**：打开工作区时创建 `WorkspaceWriter`、`CodexWorkerLauncher`、`Scheduler`（复用现有的崩溃恢复逻辑：构造时把未结束的 attempt 标为 unknown）。launcher 使用缓存的能力报告；**没有有效的能力报告时，`createRun` 报错“请先在‘能力与权限’中完成检查”，不得用默认值放行**。全局并发取 `RunConfig.concurrency` 与固定上限 3 中较小者。
- **`createRun`**：
  - 深挖模式：调用 `Scheduler.start`。
  - 发现模式：现在发现模式的 run 不对应任何机会，左侧列表看不到它。改为先登记一个代表该主题的机会（`OpportunityRegistered`：标题取主题，状态“发现中”，按现有规则生成 `short_code`），再启动 run，并让投影把这个 run 记为该机会的 `latest_run_id`。需要改契约时（例如发现模式的配置增加可选的 `opportunity_id`），在报告中说明。G8 的候选拆分不在本任务内。
- **`cancelRun`**：调用 `Scheduler.cancel`。
- **`subscribeRun`**：写者追加事件后通知订阅者。实现方式自选（例如写者提供追加回调，或主进程按序号增量读取），但不能轮询整个事件文件。
- **人工补料 `submitMaterial`**：写入 `MaterialSubmitted` 事件，沿用 mock 中的校验（任务存在且为 `pending`，`redacted` 必须为 `true`）。截图数据大小沿用契约上限。不得把补料中的任何文本写进日志。
- **决策 `recordDecision`**：只写 `DecisionRecorded` 事件，不执行任何对外动作。
- **能力检查**：
  - `runCapabilityCheck` 调用现有的探针（`runCapabilityProbe`），探针工作目录放在 `app.getPath('userData')/probes/<uuid>`（不在 `%TEMP%` 下），结束后删除，只保留报告。
  - 报告按 Codex CLI 版本加 CLI 路径缓存到 `app.getPath('userData')/capability/<hash>.json`。`getCapabilityReport` 返回与当前 CLI 版本匹配的缓存；没有缓存或版本变化时，返回一份 `checks` 全为 `not_tested`、`enabled` 全为 false 的报告，不自动触发探针（探针会消耗一次真实的 Codex 调用，只在用户点击时运行）。
  - 同一时间只允许一次探针；重复调用等待同一次结果。
- **退出**：`before-quit` 时取消运行中的 attempt 并等待 launcher 确认停止（设上限，例如 10 秒），再关闭写者。强制退出后下次启动由现有的恢复逻辑处理。

### 6. 日志与隐私

- 主进程日志写到 `app.getPath('logs')`，只记录事件类型、ID、错误类别，不记录证据摘录、补料内容、提示词或模型输出。
- 不在仓库内、`%TEMP%` 内创建任何文件。

## 验收

1. **宿主单元测试**（不启动 Electron，用假的对话框和假的 launcher）：新建工作区的各种拒绝情形（非空、在临时目录下、在仓库内）；打开非工作区目录报错；最近列表的去重、排序、上限、损坏恢复；有运行中的 attempt 时拒绝切换；没有能力报告时 `createRun` 报错；发现模式登记机会并出现在 `listOpportunities` 中，且 `latest_run_id` 指向该 run；`subscribeRun` 收到该 run 的新事件、收不到其他 run 的事件、退订后不再收到；`submitMaterial` 和 `recordDecision` 只写事件。
2. **IPC 测试**：主进程与 preload 共用的通道表一致；非法发送方 URL 被拒绝；非法参数被拒绝且错误信息中不含路径和堆栈。
3. **preload 检查**：编译后的 preload 只 `require('electron')`（测试读取产物断言）；暴露的对象只有 `RadarApi` 的方法。
4. **网关子进程**：在 Electron 主进程环境下（`ELECTRON_RUN_AS_NODE` 处理后）网关能启动并完成一次假提交；Codex 子进程的环境中没有 `ELECTRON_RUN_AS_NODE`。
5. **启动自检**：`npm run start -w @radar/desktop` 能在无工作区的情况下启动并加载渲染层（可以用 Electron 的 `--test-smoke` 之类的自定义参数在窗口加载完成后自动退出，并输出加载成功标记），退出码为 0。如果沙箱内无法启动 GUI 进程，如实写进报告，由审查者复测。
6. 原有测试全部通过；`npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。

## 约束

- 不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录（安装依赖所需的网络访问除外）。
- 不修改 `apps/desktop/src/renderer`。渲染层需要的改动写进报告的“交给前端”一节。
- 不放宽任何现有的权限、守卫和能力门控。

## 完成后

写 `docs/tasks/T05b-report.md`：逐条对应验收项；列出安装的 Electron 版本和安装方式；列出“交给前端”的事项（例如工作区选择页需要的状态、重新检查按钮改调 `runCapabilityCheck`、外链改走 `openExternal`、生产 CSP）；写明审查者复测的命令（`npm run dev`、`npm run start -w @radar/desktop`、在应用中新建工作区并完成能力检查）及预期结果。
