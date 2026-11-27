# T05f 决策状态、整理员指标名单、调研偏好

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。渲染层的改动由审查者完成，本任务不改 `apps/desktop/src/renderer`。

## 背景（首次完整运行）

T05e 之后，首次发现模式运行走完了全部阶段，进入 `awaiting-decision`。审查者核对了事件：主持人、审查员、整理员、D1 共引用 170 次证据 ID，全部存在于工作区。发现三个问题：

1. **决策**：用户点“放弃”后，机会卡和左侧列表仍显示“待决策”；反复点击产生了 4 条相同的 `DecisionRecorded`。投影只把决策追加到列表，不更新机会状态和运行状态，也不拦截重复。
2. **整理员的数字列表为空**：整理员在 `key_gap` 中写明“工作单未提供校验器接受的数字指标名”。`editorMetrics` 是程序固定的名单，但工作单和提示词都没有告诉模型。
3. **开放探索跑偏了市场**：用户的目标是中国大陆、闲鱼和小红书等消费渠道，而这次运行选中了美国地方公共机构的采购。现在没有任何市场约束。

用户已确认：决策**允许更改、保留历史**；调研偏好**工作区级默认，新建运行时可改**。

## 范围

### 1. 决策

- `recordDecision`：
  - 与该机会**最新一条决策**的 `action` 相同时拒绝，报错“已登记为<批准 / 暂停 / 放弃>”。不同的 `action` 追加新事件，历史保留。
  - `approve` 只允许在该机会最近一次运行曾到达 `awaiting-decision`（整理已完成）时登记；`pause`、`abandon` 任何时候都可以。
- 投影：
  - 机会的 `status` 取最新决策：批准 → “已批准试验”，暂停 → “已暂停”，放弃 → “已放弃”；没有决策时沿用现有逻辑。`updated_at` 取决策时间。
  - 该机会最近一次运行如果处于 `awaiting-decision`，登记任意决策后，`awaiting-decision` 阶段为 `completed`，运行 `state` 为 `completed`。之后再改决策不影响运行。
  - `OpportunityDetail.decisions` 的每一项增加 `event_id` 和 `recorded_at`（来自事件，不由调用方提供）。
- 已经存在的重复决策事件不修改（历史不变）。

### 2. 整理员的指标名单

- 整理员工作单增加程序字段 `allowed_metrics: { metric, meaning, unit_hint }[]`，内容与 `editorMetrics` 一一对应，`meaning` 和 `unit_hint` 用中文写清楚（例如 `observed_price`：“证据中直接出现的单价”，单位提示“分 / 次”）。提示词已由审查者更新。
- 测试：工作单的 `allowed_metrics` 与校验器接受的名单一致（防止以后两边不同步）。

### 3. 调研偏好（market）

- 契约：`marketPreferenceSchema = { region: label | null, currency: label | null, language: label | null, platforms: label[]（上限 12）, notes: note | null }`，字符串都有长度上限。
- 工作区级默认：新增事件 `MarketPreferenceSet { preference }`（写在工作区流中）；`RadarApi` 新增 `getMarketPreference(): Promise<MarketPreference | null>` 和 `setMarketPreference(p: MarketPreference | null): Promise<MarketPreference | null>`。仓库中**不写死任何默认值**（开源项目，不同用户市场不同）；默认值由用户在界面中设置。
- 运行：`RunConfig` 增加可选的 `market`。`createRun` 时，调用方没有提供则取工作区默认；`RunScheduled` 固定实际使用的偏好，之后修改工作区默认不影响已排定的运行。
- 工作单：冲浪员、主持人、审查员、整理员、D1 的工作单增加程序字段 `market`（可为 `null`）。它来自用户设置，不在 `untrusted_fields` 中，但只作为数据传入，**不拼接进 `developerInstructions`**。D2 不需要。
- 机会卡和投影不需要新字段；审查者会在界面上显示本次运行的市场偏好（从 `run.config.market` 读取）。

## 审查者已改动（不要改写这些文本）

`packages/core/prompts/` 下：`surfer.md`、`host.md`、`reviewer.md`、`editor.md`、`researcher-d1.md` 的 §4 增加了 `market` 说明；`editor.md` 增加了 `allowed_metrics` 说明。

## 验收

1. 重复的相同决策被拒绝；不同决策追加；`approve` 在未到达决策阶段时被拒绝；机会 `status`、运行 `state` 和 `awaiting-decision` 阶段按上面的规则变化；重放（含历史上的重复事件）结果一致。
2. 整理员工作单含 `allowed_metrics`，与校验名单一致。
3. 调研偏好：设置、读取、清空；新建运行未提供时取工作区默认、提供时覆盖；`RunScheduled` 固定偏好后修改默认不影响该运行；五个角色的工作单含 `market`，且不在 `untrusted_fields`、不出现在 `developerInstructions` 中。
4. mock-api 实现新方法，渲染层现有测试仍通过。
5. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。

## 约束

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不放宽任何现有检查。

## 完成后

写 `docs/tasks/T05f-report.md`，逐条对应验收项，并列出渲染层需要的改动。
