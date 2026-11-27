# T08 用户经营参数录入与 D2 单独重跑

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

**本任务由你自己做根因分析、提出方案并实现。** 任务书只给现象、证据、必须守住的约束和验收标准。报告开头先写方案（包括你考虑过但放弃的做法及原因），再写实现与测试。渲染层（`apps/desktop/src/renderer`）由审查者修改；`packages/core/prompts/` 中的提示词正文由审查者维护——如果你认为提示词需要改，在报告中写出建议的改法和理由，不要直接改。

## 现象

T05g 之后，第二次真实发现模式运行（“中国大陆的 Excel 跨表匹配服务”）已经到达 `awaiting-decision`。D2 通过校验，结果为 `insufficient_inputs`：18 个公式输入中，只有 `initial_prep_min`、`reference_hourly_labor` 两项来自固定成本假设，其余全部 `missing`。`missing_user_inputs` 要求用户提供：

1. 试验报价及其适用范围（工作表数量、总行数、交付物）；
2. 单笔退款、平台实际扣费、材料与工具等直接成本（分）；
3. 每单分摊的获客人工分钟数；
4. 沟通确认、制作与交付、返工、售后各环节的人工分钟数；
5. 观察期内可触达的去重需求量，以及同期可用于这项服务的总分钟数。

这些大多是只有用户自己知道或要靠试验实测的数字，网页检索补不了。但现在：

- `scheduler.ts` 中 `user_params` 恒为 `[]`（类型是 `never[]`），`validation.ts` 对 `source = user_param` 一律判为 `unknown user parameter`；
- 用户没有任何录入入口；
- 录入之后也没有办法只重算单位经济——唯一的重试入口 `retryStage` 只对失败的阶段有效，而且不应为了补几个参数把整个运行重跑一遍。

## 证据

- 事件流形状：`workspace/incidents/2026-11-27-d2/events.jsonl`（T05g 的事故副本；这次成功的 D2 与它的工作单形状相同）。
- D2 契约：`docs/prompts/schemas.md` 中 `LaunchEconomicsD2` 一节（“`source = user_param` 时 `ref` 必须存在于 `user_params`”）；`packages/contracts/src/roles/index.ts`。
- 数字分类与缺失规则：`docs/design.md`“数字分四类”一段、审阅附录 B3、`docs/hard-problems.md` P9。
- 相关代码：`packages/core/src/{scheduler,validation,metrics,economics-inputs,projection,workbench}.ts`、`packages/contracts/src/{domain,api,desktop-ipc}.ts`、`apps/desktop/src/main/ipc.ts`、`apps/desktop/src/preload/index.cts`、`packages/mock-api`。
- D2 提示词对 `user_params` 的现有约定：`packages/core/prompts/researcher-d2.md` §1 补充、§4、§5 第 5 条。

## 要解决的问题（方案由你定）

1. 用户能为一个机会录入、修改经营参数，覆盖上面五类缺口所对应的公式输入。参数的粒度（按机会、按工作区默认再按机会覆盖，或其他）、单值还是区间、是否区分“估计”和“实测”，由你提出并说明理由。
2. 参数变更后，用户能在不重跑冲浪、圆桌、盲审、整理、D1 的前提下，只让 D2 用新参数重新整理并重新计算指标；新结果在同一机会的界面上可见，旧结果留作历史。它与当前运行状态（例如已在 `awaiting-decision`、已经登记过决策、运行已结束）的关系由你定义。
3. 给渲染层提供需要的 API（读取参数、保存参数、触发 D2 重算、读取结果与历史），并在 `packages/mock-api` 中实现对应的合成版本，使审查者可以写界面和界面测试。

## 必须守住的约束

- 经营参数是用户的私人数据：只存在用户工作区的事件流中，不进入仓库、日志或 `%TEMP%`；**只发给 D2**，不出现在其他角色的工作单里；不被复述进任何自由文本字段（D2 只通过 `param_id` 引用）。
- 用户录入的估计值不能在界面或卡片上被呈现为观测值；数字的分类必须与它的来源一致。
- 没有依据的数字不能进入正式结果；参数仍缺的公式结果保持 `unavailable` 并列出缺失项。
- 计算只走白名单公式，不执行模型生成的表达式；`source = user_param` 的 `value` 必须与所引参数一致（单位换算只走已有白名单）。
- 每次 D2 attempt 用到的参数版本要能从事件中确定（重放可复现），历史事件不修改，新行为对旧事件重放兼容。
- 参数输入要在主进程边界做严格校验（类型、单位、取值范围、字段白名单）；非法输入的错误信息由程序生成。
- 不放宽任何安全边界（工具、联网、网关范围、能力门控）；D2 仍然 `web_search = "disabled"`、仍受 `d2_offline` 门控。
- 不改变已有决策语义（T05f）：重算单位经济不自动登记或撤销决策。

## 验收

1. 报告给出方案与取舍，逐条说明如何满足上面的约束。
2. 用 `workspace/incidents/2026-11-27-d2/events.jsonl` 的形状做回归测试（整理成仓库内的合成夹具，不含个人信息）：
   - 没有参数时行为与现在一致（`insufficient_inputs`）；
   - 补齐参数后，D2 在合理的模型输出下 `completed`，五个公式按程序计算出结果；
   - 只补一部分时，能算的算出来，不能算的保持 `unavailable` 并列出剩余缺口；
   - D2 引用不存在的 `param_id`、或 `value` 与参数不符时校验失败；
   - 其他角色的工作单中不出现参数值；
   - 重算只启动 D2 attempt，不启动其他角色；旧的 D2 结果仍可从历史读到；
   - 旧事件流（没有任何参数事件）重放结果不变。
3. IPC 与 preload 的新通道有边界校验测试；`packages/mock-api` 提供合成实现。
4. 如果改动了任何角色的模型侧输出 schema，在报告中注明，审查者会用真实 API 复核。
5. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。

## 约束（执行）

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不改 `packages/core/prompts/`。

## 完成后

写 `docs/tasks/T08-report.md`：方案在前；逐条对应验收项；列出给渲染层的 API（签名、返回形状、错误情况）和对 D2 提示词的建议（如有）。
