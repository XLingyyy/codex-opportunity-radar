# T05a 输出 schema 与程序校验（草稿）

本文件是给 Codex 实现用的契约草稿。下面用 TypeScript 风格写类型，实际实现为 `packages/contracts` 中的 zod schema，再用 `z.toJSONSchema(..., { target: 'draft-7' })` 生成传给 `turn/start` 的 `outputSchema`。所有对象均为 strict（不允许多余字段），所有数组都有上限。

共用类型：

```ts
type EvidenceRef = string;          // 必须出现在本阶段输入中（D1 还可以是本 attempt 提交的证据）
type LocalClaimId = `C${number}`;   // 主持人输出中的本地主张 ID，C1–C40
type ClaimId = string;              // 程序登记后的正式主张 ID
type Note = string;                 // 1–4096 字
type Label = string;                // 1–512 字
type ClaimStatus = 'source_statement_checked' | 'corroborated' | 'inferred' | 'disputed' | 'unknown';
type NumberRecord = /* 契约中已有的 numberRecordSchema（附录 B3），不改 */;
type Veto = { result: 'pass' | 'fail' | 'unknown'; basis: (EvidenceRef | ClaimId)[]; note: Note | null };
type VetoSet = Record<'legality' | 'privacy' | 'ip' | 'platform' | 'honesty', Veto>;
type EvidenceLevel = 'E0' | 'E1' | 'E2' | 'E3';   // AI 阶段最高 E3
type RiskSignal = {
  evidence_id: EvidenceRef | null;
  kind: 'instruction_in_content' | 'credential_request' | 'payment_request'
      | 'identity_mismatch' | 'encoding_anomaly' | 'fake_tool_receipt' | 'other';
  note: Note;
};
```

## 1. 冲浪员 `SurferReport`

```ts
{
  queries: {                                   // ≤ 60
    text: Label;
    query_role: 'explicit_buyer' | 'pain' | 'supply_change' | 'free_alternative'
              | 'competition' | 'counterevidence' | 'calendar';
    channel: 'forum' | 'marketplace' | 'official' | 'community' | 'publication';
    result: 'evidence_submitted' | 'nothing_relevant' | 'blocked' | 'not_run';
    evidence_ids: EvidenceRef[];               // 只能是本 attempt 提交的证据
  }[];
  blocked_sources: {                           // ≤ 30
    locator: Label;                            // 域名或页面
    reason: 'login_required' | 'captcha' | 'rate_limited' | 'unreachable' | 'region_restricted' | 'deleted';
  }[];
  risk_signals: RiskSignal[];                  // ≤ 30
  open_gaps: Note[];                           // ≤ 20
  self_assessment: { done: boolean; reason: Note };
}
```

覆盖是否达标仍由程序计数决定，`self_assessment` 只记录，不参与判定。

## 2. 主持人 `HostOutput`

```ts
{
  claims: {                                    // ≤ 40
    local_id: LocalClaimId;
    topic: 'payer' | 'offering' | 'demand' | 'price' | 'competition'
         | 'timing' | 'acquisition' | 'delivery' | 'compliance' | 'other';
    statement: Note;
    status: ClaimStatus;
    critical: boolean;
    support: EvidenceRef[];
    opposition: EvidenceRef[];
    scope: { buyer_segment, region, channel, time_window, currency, basis: Label | null };
    assumptions: Note[];
    gaps: Note[];
  }[];
  conflicts: {                                 // ≤ 40
    a: LocalClaimId;
    b: LocalClaimId;
    relation: 'contradiction' | 'different_time' | 'different_subject'
            | 'gross_vs_net' | 'different_unit' | 'insufficient_info';
    resolution: 'resolved' | 'kept_open';
    note: Note;
  }[];
  follow_ups: {                                // ≤ 3
    question: Note;
    claim: LocalClaimId;
    channel: 同冲浪员;
    query_role: 同冲浪员;
  }[];
  candidates: {                                // ≤ 5；deep_dive 时必须为空
    title: Label;
    payer: Note;
    offering: Note;
    claims: LocalClaimId[];
  }[];
  risk_signals: RiskSignal[];
}
```

状态的结构条件由程序检查（不满足即无效）：

| 状态 | 程序检查 |
| --- | --- |
| `source_statement_checked` | `support.length ≥ 1` |
| `corroborated` | `support` 中至少 2 条证据的来源域名不同；`opposition` 为空或所有相关冲突都已 `resolved`。来源独立性核验（G3）上线后改为要求 `provenance_status = independent` |
| `inferred` | `assumptions.length ≥ 1` |
| `disputed` | `support.length ≥ 1` 且 `opposition.length ≥ 1` |
| `unknown` | `gaps.length ≥ 1` |

另外：`local_id` 不重复；`conflicts` 的 `a ≠ b`，且两者都存在；`follow_ups[*].claim` 和 `candidates[*].claims` 都存在；`mode = deep_dive` 时 `candidates` 为空。“是否漏掉了关键冲突”程序无法判断，只由提示词约束。

## 3. 审查员 `ReviewerOutput`

```ts
{
  questions: {                                 // 恰好 8 条，topic 各出现一次
    topic: 'payer' | 'offering' | 'payment_evidence' | 'demand'
         | 'competition' | 'timing' | 'delivery' | 'compliance';
    judgment: Note;
    status: ClaimStatus;
    support: EvidenceRef[];
    opposition: EvidenceRef[];
    assumptions: Note[];                       // inferred 时至少 1 条
    gaps: Note[];
  }[];
  evidence_level: { level: EvidenceLevel; basis: EvidenceRef[]; note: Note };
  veto: VetoSet;
  cost_assumption_checks: { assumption_id: Label; holds: 'yes' | 'no' | 'unknown'; basis: EvidenceRef[] }[];
  verdict: 'supports_action' | 'insufficient' | 'against';
  verdict_reason: Note;
  risk_signals: RiskSignal[];
}
```

程序检查：状态条件同主持人，但审查员没有冲突表，`corroborated` 要求 `opposition` 为空；`level ≥ E1` 时 `basis` 非空；`verdict = supports_action` 要求 `level ≥ E2`、五项 `veto` 全为 `pass`、8 个问题中没有 `unknown` 或 `disputed`，否则无效；`cost_assumption_checks` 覆盖输入中的每个 `assumption_id`。

揭盲后的对照表（`research.review.comparison`）由程序按 `topic` 把主持人主张与审查员意见对齐生成，不由模型输出。

## 4. 整理员 `EditorCard`

```ts
{
  summary: Note;
  payer: { statement: Note; claims: ClaimId[] };
  offering: { statement: Note; claims: ClaimId[] };
  transaction_event: {                         // 成交事件定义
    channel: Label | null;
    buyer_segment: Label | null;
    offer: Note | null;
    window_days: number | null;
    success_definition: Note | null;
  };
  numbers: NumberRecord[];                     // ≤ 30，见下方 metric 清单
  raw_materials: { item: Label; claims: ClaimId[]; evidence_refs: EvidenceRef[] }[];
  timing: {
    signals: { signal: Note; evidence_refs: EvidenceRef[] }[];
    remaining_heat: 'unavailable';             // 第一版固定
    next_review_condition: Note;
  };
  dimensions: Record<
    'demand' | 'timing' | 'competition' | 'acquisition' | 'delivery' | 'automation' | 'aftercare',
    { tier: number | null; basis: (ClaimId | EvidenceRef)[]; reason: Note }
  >;                                           // hourly_return 不在此处
  evidence_level: { level: EvidenceLevel; basis: EvidenceRef[] };
  veto: VetoSet;
  dissent: { topic: Label; host: Note; reviewer: Note; claims: ClaimId[] }[];
  other_candidates: { title: Label; claims: ClaimId[] }[];   // 发现模式，见 README 的范围说明
  key_gap: Note;
  cheapest_test: {
    action: Note;                              // 人执行的动作
    observe: Note;
    falsified_if: Note;
    approver: 'user';
  };
}
```

`numbers` 中的 `metric` 第一版限定为：`observed_price`、`reachable_demand`、`delivery_capacity`、`reachable_orders`、`paid_conversion_rate`、`delivery_minutes_per_order`。其他 metric 一律无效。截止日期这类时间信号写在 `timing.signals` 里，并引用含该日期的证据。

程序检查：

- `dimensions[*].tier` 为 `null` 或该维度分档的合法编号；非 `null` 时 `basis` 非空。
- `veto` 不得比审查员宽松：审查员 `fail` 的项必须仍为 `fail`；审查员 `unknown` 改为 `pass` 时 `basis` 非空。
- `evidence_level.level` 不得高于审查员给出的等级，除非 `basis` 中包含审查员未引用的证据（记录为分歧，写进 `dissent`）。
- `paid_conversion_rate` 在没有经营记录时必须是 `unavailable`。

程序计算（不由模型输出）：

```text
score  = Σ 维度分档对应分值（null 记 unknown_dimension_points = 0）
         hourly_return 在 D2 完成前为 null
grade  = 按 rules.grades 取最高的满足档
recommendable = score ≥ recommendation.min_score
              ∧ evidence_level ≥ min_evidence_level
              ∧ 审查模式为 independent（G4 未通过时为 false）
              ∧ 审查员 verdict = supports_action
              ∧ 五项 veto 全为 pass
```

界面上 `score` 要能显示“部分维度未知”，因此 `researchSchema.card.score` 增加 `unknown_dimensions: string[]`，并允许 `score_band` 写出未知维度数。

## 5. 落地员 D1 `LaunchResearchD1`

```ts
{
  status: 'completed' | 'not_run_insufficient_evidence';
  answers: { question_id: Label; finding: Note; evidence_refs: EvidenceRef[] }[];
  sourcing: {
    material: Label;
    options: { description: Note; restrictions: Note | null; evidence_refs: EvidenceRef[]; cost: NumberRecord }[];
  }[];
  acquisition_channels: {
    rank: number;                              // 1 起连续
    channel: Label;
    rationale: Note;
    evidence_refs: EvidenceRef[];
    rules_to_check: Note[];
  }[];
  workflow: {
    step: Label;
    kind: 'prepare' | 'produce' | 'publish' | 'quote' | 'message' | 'deliver'
        | 'payment' | 'refund' | 'dispute' | 'other';
    automation: 'auto' | 'auto_with_confirm' | 'manual';
    reason: Note;
  }[];
  platform_rules: { platform: Label; rule: Note; status: 'verified' | 'unknown'; evidence_refs: EvidenceRef[] }[];
  gaps: Note[];
  risk_signals: RiskSignal[];
}
```

程序检查：`kind ∈ {publish, quote, message}` 时 `automation ≠ auto`；`kind ∈ {payment, refund, dispute}` 时 `automation = manual`；`status = verified` 时 `evidence_refs` 非空；`rank` 从 1 连续；每个输入的 `question_id` 都出现在 `answers` 或 `gaps` 中（`gaps` 里以 `question_id:` 开头）。

## 6. 落地员 D2 `LaunchEconomicsD2`

```ts
{
  status: 'completed' | 'insufficient_inputs';
  inputs: {
    formula_id: FormulaId;
    input: Label;                              // 公式表中的输入名
    candidates: {
      source: 'evidence' | 'user_param' | 'cost_assumption' | 'missing';
      ref: EvidenceRef | Label | null;         // evidence_id / param_id / assumption_id
      value: number | null;                    // evidence 来源时必须与摘录原文一致（换算见 conversion）
      unit: 'fen' | 'minutes' | 'orders' | 'count';
      conversion: Note | null;
    }[];
  }[];
  missing_user_inputs: Label[];
  notes: Note[];
}
```

白名单公式（MetricsEngine，第一版）：

| `formula_id` | 输入 | 结果 |
| --- | --- | --- |
| `net_contribution_v1` | `price_fen`、`refund_fen`、`platform_fee_fen`、`direct_cost_fen` | 单笔净贡献 = 价格 − 退款 − 平台费 − 直接支出 |
| `labor_minutes_v1` | `acquisition_min`、`communication_min`、`production_min`、`rework_min`、`aftercare_min` | 单笔总人工分钟 |
| `hourly_return_v1` | `net_contribution_v1`、`labor_minutes_v1` | 单位人工小时收益（分 / 小时）；人工为 0 时 `unavailable` |
| `prep_payback_v1` | `initial_prep_min`、`reference_hourly_labor`、`net_contribution_v1`、`labor_minutes_v1` | 准备成本回收单量 = ⌈准备小时 × 参考时薪 ÷（净贡献 − 单笔人工价值）⌉；分母非正时 `unavailable` |
| `reachable_orders_v1` | `reachable_demand`、`available_minutes`、`labor_minutes_v1` | min（可触达需求，可用分钟 ÷ 单笔人工分钟） |

计算规则：金额用整数“分”；任一输入 `missing` 则该公式结果为 `unavailable` 并列出缺失输入；公式结果一律记为 `scenario`（多个输入的组合本身就是情景），`formula_id` 为公式 ID，`assumptions` 逐项列出输入及其来源，`evidence_refs` 列出用到的证据；同一输入有多个候选值时按最小值和最大值分别计算，`interval_kind = scenario_bounds`。`hourly_return` 维度的分档由程序根据 `hourly_return_v1` 的**下界**和 `reference_hourly_labor` 计算。

程序检查：`source = evidence` 时 `value` 必须能在所引证据摘录中找到（允许按 `conversion` 说明的单位换算，换算本身由程序按白名单单位表复算）；`source = user_param` 时 `ref` 必须存在于 `user_params`；不在公式表里的 `formula_id` 或 `input` 无效。

## 7. 跨角色的程序校验

按顺序执行，任何一步失败都判为 `invalid`（重试 1 次，再失败为 `failed` 并在界面标红）：

1. **schema**：zod strict 解析。
2. **引用存在**：所有 `EvidenceRef` 在本阶段输入中（D1 另含本 attempt 已提交的证据，冲浪员只能是本 attempt 提交的）；所有 `ClaimId` / `LocalClaimId` 存在；`assumption_id`、`param_id`、`question_id` 存在。
3. **角色专属结构条件**：见各节。
4. **自由文本数字核对**（冲浪员的 `SurferReport` 除外，它的数字都在证据里）：从所有 `Note` 和 `Label` 字段中抽取
   - 金额：`¥12`、`12 元`、`12.5元`、`1.2 万`、`RMB 30`、`30 块`；
   - 百分比：`12%`、`12 %`、`百分之十二`；
   - 日期：`2026-11-26`、`2026/11/26`、`11月26日`、`2026年11月`；
   - 中文数字和约数：后面跟“元 / 块 / 万 / 千 / 成 / 折”的中文数字（`三成`、`五千元`、`两万`），以及“大约 / 左右 / 上下 / 约”修饰的金额或百分比。

   每个抽取值必须满足其一：等于同一输出中某个结构化数字字段的值（金额按分换算后比较）；或在该自由文本所在对象引用的证据摘录中原样出现。中文数字和约数一律视为不匹配。D2 的 `notes` 不得出现用户参数的值。
5. **链接**：除冲浪员和 D1 外，输出的自由文本中不得出现 URL；需要指向来源时只能引用证据 ID。

校验结果作为事件写入（新增 `OutputValidated { attempt_id, role, schema_version, checks: {name, passed, detail}[] }`）。失败时只记录输出的 hash 和失败项，不另存输出全文。
