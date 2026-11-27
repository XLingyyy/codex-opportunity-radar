# T05b-1 启动脚本隐藏了应用窗口

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 审查发现

用户在 PowerShell 中执行 `npm run start -w @radar/desktop`：构建完成，Electron 主进程、GPU、网络和渲染进程都在运行，但屏幕上没有窗口。审查者用 `EnumWindows` 确认：主进程拥有标题为“机会雷达”的顶层窗口，`IsWindowVisible` 为 false；对它调用 `ShowWindow(SW_SHOWNORMAL)` 之后窗口正常显示，界面可用。

原因：`apps/desktop/scripts/electron.mjs` 的 `launchDesktop()` 用 `spawn(electron, [...], { windowsHide: true })` 启动 Electron。Windows 上 `windowsHide` 会在 STARTUPINFO 中设置 `SW_HIDE`，GUI 进程的第一次 `ShowWindow` 会采用它，于是 `BrowserWindow` 一直是隐藏的。`--test-smoke` 本来就用 `show: false`，所以自检没有发现这个问题。`npm run dev` 走同一个函数，也受影响。

## 期望行为

- 正常启动（`npm run start`）和开发模式（`--radar-dev`）都不传 `windowsHide`（或显式为 `false`）。只有 `--test-smoke` 可以隐藏。
- 把“构造 spawn 参数”拆成一个可测试的纯函数，加单元测试：普通、开发、自检三种参数下 `windowsHide` 的取值分别为 false、false、true；普通和开发模式不改写 `APPDATA` 等环境变量。
- 防止以后再出现看不见的窗口：主进程在非自检模式下，`ready-to-show` 时显式调用 `win.show()` 和 `win.focus()`。

## 验收

1. 上面的单元测试通过。
2. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。
3. `npm run start -w @radar/desktop -- --test-smoke` 仍输出 `RADAR_RENDERER_READY`（如果沙箱内不能启动 GUI，在报告中如实说明，由审查者复测）。

## 约束

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层。

## 完成后

在 `docs/tasks/T05b-report.md` 末尾追加“T05b-1”一节，说明改动位置和测试名称。
