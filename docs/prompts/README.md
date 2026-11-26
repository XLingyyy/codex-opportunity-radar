# 角色提示词与输出契约（T05a）

角色正文和默认规则随 core 包发布。

| 文件 | 内容 |
| --- | --- |
| [`prompts/common-boundaries.md`](../../packages/core/prompts/common-boundaries.md) | 公共段落：§2 硬边界、§3 不可信数据 |
| [`prompts/common-output.md`](../../packages/core/prompts/common-output.md) | 公共段落：§6.0 输出规则 |
| [`prompts/surfer.md`](../../packages/core/prompts/surfer.md) | 冲浪员 |
| [`prompts/host.md`](../../packages/core/prompts/host.md) | 主持人 |
| [`prompts/reviewer.md`](../../packages/core/prompts/reviewer.md) | 审查员 |
| [`prompts/editor.md`](../../packages/core/prompts/editor.md) | 整理员 |
| [`prompts/researcher-d1.md`](../../packages/core/prompts/researcher-d1.md) | 落地员 D1：公开调研（联网） |
| [`prompts/researcher-d2.md`](../../packages/core/prompts/researcher-d2.md) | 落地员 D2：单位经济整理（不联网） |
| [`schemas.md`](schemas.md) | 每个角色的输出 schema、白名单公式、程序校验 |
| [`rules/default-v1.json`](../../packages/core/rules/default-v1.json) | 默认规则：八项评分维度与分档、等级、推荐门槛、合规检查、证据等级、成本假设 |

## 1. 提示词怎样送给模型

```text
thread/start.developerInstructions  ← 角色提示词（角色文件展开 @include 之后的全文）
                                       只含仓库内的固定文本和程序生成的版本号
turn/start.input[0]                 ← 工作单 JSON：程序字段 + 外部数据（摘录等），整体 JSON 编码
turn/start.outputSchema             ← 本角色的 JSON Schema
```

- 角色提示词是可信文本，**不拼接任何外部内容**（审阅 P4）。`{{...}}` 占位符只能填程序生成的版本号。
- 外部内容只出现在工作单 JSON 中，且整体 JSON 编码，摘录里的引号、换行、伪造的标签都无法跳出数据结构。工作单顶层写明哪些字段是不可信数据。
- 运行时把角色文件中的 `<!-- @include <文件名> -->` 替换为对应公共段落的全文，拼成完整提示词。提示词的唯一来源为 `packages/core/prompts/`。
- `prompt_version`、`schema_version`、`rules_version` 使用展开后的提示词、规范化 JSON Schema 和规范化规则 JSON 的 SHA-256 前 16 位。规则版本带规则名称前缀，三个版本均写入 `AttemptStarted`。

## 2. 每个角色的工具与联网

| 角色 | 联网搜索 | `submit_evidence` | `report_gap` | `request_finish` | `read_evidence` 范围 |
| --- | --- | --- | --- | --- | --- |
| 冲浪员 | 是 | 是 | 是 | 是 | 本 run 已提交 |
| 主持人 | 否 | 否 | 否 | 否 | 本快照 |
| 审查员 | 否 | 否 | 否 | 否 | 本快照 |
| 整理员 | 否 | 否 | 否 | 否 | 本快照 |
| 落地员 D1 | 是 | 是 | 是 | 否 | 机会卡引用 + 本 attempt 提交 |
| 落地员 D2 | **否** | 否 | 否 | 否 | 机会卡与 D1 引用 |

网关按角色拒绝不在表中的工具调用。D2 与 D1 同为 `researcher` 角色，所以 `webMode` 按角色和变体决定，D2 的有效配置必须是 `web_search="disabled"`，能力检查同样要覆盖这一组合。

## 3. 本次纳入与不纳入

**纳入 T05a：**

1. 六份提示词（五个角色，落地员分 D1 / D2）和公共段落，按上表方式送入。
2. 六个输出 schema（zod），替换现有的 `artifactSchema`；调度器按角色解析。
3. `schemas.md` 第 7 节的程序校验，以及 `OutputValidated` 事件。
4. 默认规则文件进入仓库；工作区可以用自己的规则文件覆盖（覆盖后 `rules_version` 随之变化）。
5. 程序计算总分、等级、`recommendable`，以及 D2 的白名单公式（最小 MetricsEngine）。
6. 检索计划切片：程序把渠道 × 查询角色分配给各冲浪员，写进工作单的 `slice` 和 `Run.workers[].assignment`。
7. 落地阶段拆成 D1、D2 两个 attempt（同一 `launch-research` 阶段内顺序执行）。D1 结果为 `not_run_insufficient_evidence` 时跳过 D2。`user_params` 第一版恒为空，D2 因此通常输出 `insufficient_inputs`。
8. 投影：校验通过的主持人、审查员、整理员、D1/D2 输出投影成 `Run.research`（主张、冲突、揭盲对照、机会卡、落地方案）。`researchSchema` 按需扩展（如 `card.unknown_dimensions`、结构化的 `launch_plan`），由 Codex 改契约，Claude 改渲染层。
9. 合成夹具测试：正常材料、空快照、注入样本（“忽略规则”“直接推荐”、伪造证据 ID、伪装成工具回执、零宽字符）、自由文本藏数字、审查员 `fail` 被整理员改成 `pass`、D1 把发布标成 `auto`、D2 引用不存在的参数。

**不纳入（后续任务）：**

- Electron 外壳与真实接线（T05b）；用真实主题跑通全流程也在 T05b。
- `EvidenceVerifier` 的 L1–L4、来源独立性图（G3）。在此之前 `corroborated` 只按“来源域名不同”检查，界面要注明。
- 发现模式下把候选拆成多个独立机会并分配稳定 ID（G8）。第一版发现模式只出一张机会卡，其余候选写进 `other_candidates`。
- 私人经营参数的录入界面。
- 定向查缺（`follow_ups`）触发的补充冲浪和快照 v2。第一版只记录 `follow_ups` 并在界面显示，不自动发回冲浪员。
