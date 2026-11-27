# T05g 落地阶段 D2 反复校验失败，运行卡死

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

**本任务由你自己做根因分析、提出方案并实现。** 任务书只给现象、证据、必须守住的约束和验收标准。报告开头先写根因分析和方案（包括你考虑过但放弃的做法及原因），再写实现与测试。渲染层（`apps/desktop/src/renderer`）由审查者修改；`packages/core/prompts/` 中的提示词正文由审查者维护——如果你认为提示词需要改，在报告中写出建议的改法和理由，不要直接改。

## 现象

第二次真实发现模式运行（开放探索，工作区调研偏好为中国大陆 / CNY / 简体中文 / X、闲鱼、小红书）：

1. 冲浪、圆桌、盲审、整理都完成，调研偏好生效（选中“中国大陆的 Excel 跨表匹配服务”），机会卡有 2 条 `observed` 价格。
2. 落地阶段 D1 成功；**D2 连续四次 `invalid`**（首次 + 自动重试，用户点“重试失败的阶段”后再首次 + 自动重试），运行停在 `failed`。
3. 四次的失败项（`OutputValidated.checks[*].detail`）交替出现两种形态：
   - 第 1、3 次：`inputs[0].candidates[0]: value or conversion absent from excerpt`，以及 `inputs[1]`…`inputs[N]: completed economics requires all inputs`；
   - 第 2、4 次（收到 `previous_validation` 之后）：`inputs[0].candidates[0]: value or conversion absent from excerpt`，以及 `inputs[12].candidates[0]: invalid pinned cost assumption`。
4. 同一运行的主持人首次也曾 `invalid`：`claims[24].scope.time_window: unsubstantiated numeric text`，自动重试后通过。
5. 用户的经营参数目前恒为空（没有录入入口），所以 D2 本来就很难得到完整的单位经济。

## 证据

- 完整事件流（公开网页研究数据，不含私人信息）：`workspace/incidents/2026-11-27-d2/events.jsonl`。最后一个 `RunScheduled` 是这次运行。可以用它重建 D2 每次的工作单（`card`、`d1`、`evidence`、`cost_assumptions`、`formulas`、`previous_validation`）。
- 无效输出按设计只保存 hash，不保存原文；需要的话可以根据工作单推断模型可能的填法，或在报告中提出不违反隐私约束的诊断改进。
- `docs/tasks/T05a-report.md` 的“契约差异与实现口径”中已记录过 D2 的 `fen_per_hour` / `fen` 单位口径问题。
- 相关代码：`packages/core/src/{validation,metrics,role-data,scheduler}.ts`、`packages/contracts/src/roles/`、`packages/core/prompts/researcher-d2.md`。

## 必须守住的约束

- 没有依据的数字不能进入正式结果；缺少输入时结果必须是 `unavailable` 并列出缺失项（审阅附录 B3、P9）。
- 不执行模型生成的表达式；计算只走白名单公式。
- 证据值必须能在所引摘录中核对；固定成本假设不能被模型改写。
- 不放宽任何安全边界（工具、联网、网关范围、能力门控）。
- `previous_validation` 等反馈只含程序生成的文本。
- 历史事件不修改；新行为对旧事件重放兼容。
- 一次本可交付的运行，不应因为一个可选的计算步骤而无法到达决策阶段（但也不能因此伪造 D2 结果）。是否以及如何降级，由你提出方案。

## 验收

1. 报告给出根因（对应上面 3、4 两类失败），并说明方案为什么能消除它们而不违反约束。
2. 用 `workspace/incidents/2026-11-27-d2/events.jsonl` 的形状做回归测试（可以把需要的部分整理成仓库内的合成夹具，夹具中不要出现真实 URL 以外的个人信息）：D2 在合理的模型输出下能通过；没有用户参数时也能得到明确的结果（例如 `insufficient_inputs`）；运行能到达 `awaiting-decision`。
3. 对这次已经失败的真实运行，给出恢复路径（例如用户点“重试失败的阶段”后能成功），并用测试证明。
4. 如果改动了任何角色的模型侧输出 schema，在报告中注明，审查者会用真实 API 复核。
5. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。

## 约束（执行）

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不改 `packages/core/prompts/`。

## 完成后

写 `docs/tasks/T05g-report.md`：根因与方案在前；逐条对应验收项；列出渲染层需要的改动和对提示词的建议（如有）。
