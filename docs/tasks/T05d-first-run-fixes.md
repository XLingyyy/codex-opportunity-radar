# T05d 首次真实运行暴露的问题

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。渲染层的改动由审查者完成，本任务不改 `apps/desktop/src/renderer`。

## 必读

- `docs/tasks/T05a-report.md`（特别是“契约差异与实现口径”中关于审查员 `inferred` 的说明）
- `docs/prompts/schemas.md` 第 3 节（已由审查者更新）
- `packages/core/prompts/{reviewer,surfer,host}.md`（已由审查者更新，见下）
- `packages/core/src/{validation,scheduler,projection}.ts`、`packages/contracts/src/{api,domain}.ts`、`packages/contracts/src/roles/`、`apps/desktop/src/main/host.ts`

## 首次运行记录（工作区事件，已脱敏摘要）

发现模式，2 名冲浪员，主题由用户填写为“随机”。

1. 冲浪第 1 轮即达标（49 个来源、5 个渠道、12 条买方证据、14 条反证），冻结快照。
2. 主持人交卷，`OutputValidated` 全部通过，`roundtable` 为 `completed`。
3. 审查员两次交卷都在 `structure` 校验失败，`detail` 为 `Incomplete review judgments`，`blind-review` 为 `failed`，整个运行 `failed`，之后没有任何恢复入口。
4. 界面上进度条显示圆桌已完成，但圆桌页显示“尚未开始”：投影要等审查员有提交时间后才生成 `Run.research`。

## 范围

### 1. 审查员契约缺陷（根因）

审查员的 `questions` 没有 `assumptions` 字段，所以任何 `inferred` 判断都无法满足“推断必须写出假设”；审查员没有冲突表，带反对证据的 `corroborated` 也必定不通过。审查者已更新提示词和设计稿。请：

- `ReviewerOutput.questions[*]` 增加 `assumptions: Note[]`（有上限）。
- 审查员的 `corroborated`：`support` 至少两个不同来源域名，且 `opposition` 为空。`inferred`：`assumptions` 非空。其余同主持人。
- 揭盲对照、整理员工作单等使用审查员问题的地方相应处理新字段。

### 2. 校验失败要说清楚是哪一条

- `OutputValidated.checks[*].detail` 写出具体位置和规则，例如 `questions[topic=demand]: inferred requires assumptions`、`claims[C7]: corroborated requires two distinct source domains`。可以列出多条（设上限）。**detail 只能由程序生成**：可以包含字段路径、本地 ID、枚举值和规则名，不能包含模型输出的自由文本。
- 不要只报第一个失败；同一次校验中找出所有失败项（上限 20 条）。

### 3. 重试时告诉模型上次哪里错了

- 因 `invalid` 触发的重试，工作单增加程序字段 `previous_validation: { attempt_id, failures: string[] }`，内容就是上一条 `OutputValidated` 中的失败项（同样只含程序生成的文本）。它**不列入** `untrusted_fields`。
- `packages/core/prompts/common-output.md` 第 6 条已由审查者写好对这个字段的说明；你只需实现字段。

### 4. 主持人交卷后就投影圆桌

- 主持人交卷并通过校验后，`Run.research` 就应包含主张表、冲突表和整理阶段之前能确定的内容；审查员未交卷或失败时，`review` 显示状态，不显示对照。
- `researchSchema` 调整（向后兼容，渲染层由审查者改）：新增 `review_status: 'pending' | 'submitted' | 'failed'`；`review` 改为可空（`review_status !== 'submitted'` 时为 `null`）；`card` 改为可空（整理员交卷前为 `null`）。揭盲规则不变：揭盲前 `review.revealed = false` 且 `comparison` 为空。
- 审查员仍然**看不到**主持人的输出；本项只影响投影给用户看的内容。

### 5. 失败阶段可以重试

- `RadarApi` 新增 `retryStage(run_id: string): Promise<Run>`。只允许在运行状态为 `failed`、且失败原因是某个阶段的 attempt 用完了重试次数时调用；其他情况报错。
- 行为：写入事件（例如 `StageRetryRequested { stage_id, reason: 'user' }`），把该阶段恢复为 `running`、运行状态恢复为该阶段，并重新给该阶段一次“首次 + 1 次 invalid 重试”的额度。已完成阶段的结果（例如主持人输出）保留，不重跑。冻结快照不变。
- 每个阶段最多允许用户重试 3 次，超过后报错“该阶段已重试多次，请检查失败原因”。
- 历史事件不修改。

### 6. 发现模式允许不填主题

- `runConfigSchema` 的发现模式中 `topic` 改为可选（空字符串按未填处理）。历史事件中的必填主题仍可重放。
- 未填主题时：登记的机会标题为“开放发现 · <北京时间日期>”；工作单的 `subject` 为 `{ topic: null }`。提示词已由审查者更新，说明 `topic: null` 表示开放探索。
- mock-api 同步支持。

## 审查者已改动（不要改写这些文本）

- `packages/core/prompts/reviewer.md`：§5 增加状态条件表（含 `assumptions` 和 `corroborated` 不得有反对证据）。
- `packages/core/prompts/surfer.md`、`host.md`：说明 `topic: null` 表示开放探索。
- `docs/prompts/schemas.md`：审查员 schema 增加 `assumptions`。
- `packages/core/prompts/common-output.md`：第 6 条说明 `previous_validation`。

## 验收

1. 审查员：带 `assumptions` 的 `inferred` 通过；无 `assumptions` 的 `inferred`、带反对证据的 `corroborated` 失败，且 `detail` 指出具体 topic 和规则。
2. 一次校验报告多条失败；`detail` 不含模型自由文本（用含特殊字符串的夹具证明它不会出现在 detail 中）。
3. invalid 重试的工作单包含 `previous_validation`，且它不在 `untrusted_fields` 中。
4. 主持人完成、审查员失败时，`Run.research` 有主张表，`review_status = 'failed'`，`review = null`。
5. `retryStage`：允许的情形能恢复并重新启动该阶段；运行未失败、阶段未失败、超过 3 次都被拒绝；主持人结果不被重跑；重放后状态一致。
6. 发现模式不填主题可以创建运行，机会标题符合约定。
7. 用本次真实运行的事件形状（发现模式、主持人完成、审查员两次 invalid）做一个回归夹具：修复后调用 `retryStage`，审查员用合法输出交卷，流程继续到 `awaiting-decision`。
8. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。如果契约变化导致 `typecheck:renderer` 失败，在报告中列出失败位置，不要改渲染层，由审查者修改。

## 约束

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不放宽任何现有检查（审查员 `inferred` 的修复是补上缺失的字段，不是放宽条件）。

## 完成后

写 `docs/tasks/T05d-report.md`，逐条对应验收项，并列出渲染层需要的改动。
