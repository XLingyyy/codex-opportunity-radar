# T10 从流水线摘掉 D2，时薪回报改为“未评”

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

**本任务由你自己做影响分析、提出方案并实现。** 任务书只给产品决定、背景、必须守住的约束和验收标准。报告开头先写方案（包括你考虑过但放弃的做法及原因），再写实现与测试。渲染层（`apps/desktop/src/renderer`）由审查者修改；`packages/core/prompts/` 中的提示词正文由审查者维护——如果你认为提示词需要改，在报告中写出建议的改法和理由，不要直接改。

## 产品决定（用户已确认）

1. **工作台不再计算单位经济。** 它的任务是找出“哪里有赚钱的法子”。具体能赚多少，以后由补证转交（T09：用户把程序生成的检索请求转给浏览器里的 GPT 插件，再把固定格式的结果导回工作台）带回数据。
2. **落地阶段只保留 D1（公开调研）。** 新运行不再启动 D2 attempt。
3. **评分维度 `hourly_return`（满分 15）标为“未评”，总分按其余维度的满分（85）折算为百分制**，等级阈值（S85 / A70 / B55）与推荐条件（`min_score` 70 且 E2）按折算后的分数判断。以后补证带回数据时，再把这一维度计入——本任务不实现这一部分，但方案不要堵死它。
4. **T08 的经营参数与单独重算**：界面入口会由审查者撤掉。后端代码是删除、保留还是降为不可达，由你判断并说明理由（T09 设计时可能复用白名单公式来计算补证带回的数字）。

## 背景

- 规则：`packages/core/rules/default-v1.json`（八个维度，`hourly_return` 的 `computed_by: "program"`），按运行固定（`RulesPinned`）。
- 评分与推荐在投影中计算：`packages/core/src/{projection,role-data,metrics}.ts`。
- D2 的调度、校验、门控：`packages/core/src/{scheduler,validation,economics-inputs,submission}.ts`、`packages/codex-backend/src/{backend,probe}.ts`（含 `d2_offline` 门控）、`packages/contracts/src/{domain,roles,operating-parameters}.ts`。
- 相关报告：`docs/tasks/T05a-report.md`、`T05g-report.md`、`T08-report.md`。
- 整理员提示词说 `hourly_return` 由程序根据单位经济计算（`packages/core/prompts/editor.md` §5 第 6 条），D1 提示词提到“第二步（D2）”（`researcher-d1.md` §1）。

## 必须守住的约束

- **历史事件不修改，旧运行重放兼容。** 已有工作区里有带 D2 结果、按 `default-v1` 固定规则的运行；它们重放后的阶段状态、决策和历史记录不能被破坏。旧运行的分数如何呈现（沿用旧算法，还是统一按新规则折算）由你决定并说明，但同一运行的分数不能因为重放而悄悄变化而无从解释。
- 新运行固定的规则要能从事件中确定（例如新的规则版本），而不是靠代码里的隐式分支。
- “未评”不等于 0 分：界面和数据中都要能区分“未评”（本版不评）与“未知”（证据不足、按 0 分计）。其他维度“证据不足按 0 分计”的现有规则不变。
- 不放宽任何安全边界（工具、联网、网关范围、能力门控）。如果某个门控因 D2 消失而不再被任何阶段使用，说明你如何处理它；其他角色的门控条件不能因此变宽。
- 没有依据的数字不能进入正式结果；不执行模型生成的表达式。
- 模型侧输出 schema 如有改动，在报告中注明，审查者会用真实 API 复核。

## 验收

1. 报告给出影响分析和方案，逐条说明如何满足上面的约束。
2. 测试覆盖：
   - 新运行的落地阶段只启动 D1，D1 完成后进入 `awaiting-decision`；D1 为 `not_run_insufficient_evidence` 等现有分支照常工作；
   - 折算分数：给定一组维度档位，总分 = 其余维度得分之和 ÷ 85 × 100（取整规则由你定并写明），等级与推荐按折算分判断；`hourly_return` 呈现为“未评”；
   - 某个维度证据不足时仍按 0 分计，与“未评”可区分；
   - 用 `workspace/incidents/2026-11-27-d2/events.jsonl` 的形状（整理成仓库内合成夹具，不含个人信息）重放带 D2 的旧运行，状态、决策和历史保持可读，分数呈现符合你在报告里写的口径；
   - 失败阶段重试（`retryStage`）在落地阶段只会重试 D1。
3. `packages/mock-api` 同步更新，使审查者可以写界面和界面测试；在报告里写明渲染层能读到的“未评”维度、折算分数和旧运行 D2 结果的形状。
4. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。审查者会同时修改渲染层；如果 `typecheck:renderer` 或 `test:renderer` 的失败只来自渲染层对已删除接口的引用，在报告里列出即可，不要改渲染层。

## 约束（执行）

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不改 `packages/core/prompts/`。检查用的临时目录放在 `workspace/` 下，用完删除。

## 完成后

写 `docs/tasks/T10-report.md`：方案在前；逐条对应验收项；列出给渲染层的数据形状变化和对提示词（`editor.md`、`researcher-d1.md`、`reviewer.md` 等）的修改建议。
