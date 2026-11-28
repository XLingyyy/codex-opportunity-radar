# Codex Opportunity Radar

以 Codex 为核心运转的跨平台桌面工作台：组织多个 AI 去公开渠道调研小生意机会，开会汇总证据，整理成机会卡，调查落地方案，最后由人决定是否行动。

> **当前状态**　Electron 桌面工作台已可运行，支持公开调研、证据快照、机会卡和人工决策。使用与 CI 相同的 Node.js 24，或 Node.js 22.13 及以上的 22.x 版本，在仓库根目录执行 `npm ci` 和 `npm run dev`。

- [现有代码的架构地图与模块入口](docs/architecture/map.md)
- [治理进度与任务池](docs/architecture/progress.md)
- [产品与架构设计](docs/design.md)
- [核心难点与外部审阅请求](docs/hard-problems.md)

## 设计原则

- **证据优先**：结论必须能追溯到原始来源；未知就标未知，可以零推荐。
- **AI 只交报告**：调研类 AI 运行在只读沙箱中，不能直接写文件，也不能执行对外动作。
- **人做决定**：发布、联系客户、交易、付款都不交给 AI。
- **数据私有**：应用代码与用户的经营工作区分离，工作区不进入本仓库。
- **尊重平台规则**：不绕过登录墙、验证码或访问限制。

## English

A cross-platform desktop workbench built around OpenAI Codex. It dispatches multiple agents to research small-business opportunities on public channels, merges their evidence in a "roundtable", distills opportunity cards and launch plans, and leaves every external action to the human operator. The Electron application is runnable. See the [architecture map](docs/architecture/map.md) (Chinese).

## License

[MIT](LICENSE)
