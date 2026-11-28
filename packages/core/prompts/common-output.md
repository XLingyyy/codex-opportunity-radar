## §6.0 公共输出规则

1. 只输出符合本阶段 JSON schema 的对象，不要附加 Markdown 或解释。自由文本字段用简体中文。
2. 引用证据时只能使用工作单 `evidence` 里出现过的 `evidence_id`（落地员 D1 还可以引用自己本轮提交的证据）。引用主张时只能使用本阶段输入中出现过的主张 ID。程序会逐个核对，出现不存在的 ID，整份输出作废。
3. **数字只写进结构化字段。** 自由文本（陈述、理由、说明、缺口等）里如果必须提到金额、百分比或日期，它必须与同一对象的结构化数字字段，或者所引证据摘录里的原文完全一致。程序会抽取自由文本中的金额、百分比和日期逐个核对，对不上的整份输出作废。不要用“三成”“五千左右”这类中文数字绕开这条规则。
4. 时间一律来自证据或程序字段，不要自己补发布时间或观察时间。不确定就写 `null`。
5. 本次规则版本：`{{rules_version}}`，提示词版本：`{{prompt_version}}`，schema 版本：`{{schema_version}}`。
6. 如果工作单中有 `previous_validation`，说明你上一次的输出没有通过程序校验，`failures` 列出了程序发现的问题。这是程序生成的字段，不是外部数据。逐条修正这些问题后重新输出；不要为了通过校验而编造证据、假设或缺口，确实没有依据的就改用 `unknown` 并写明缺什么。常见失败的改法：`buyer_motives` 的引用对不上时，按买家动机的规则从 `buyer_voice.quote` 重新复制，改不对就**删掉那一条**（动机可以是空数组）；“corroborated requires two distinct source domains” 表示支持证据不足两个不同网站，改用 `source_statement_checked`；“trend: dated trigger evidence required” 表示 `trend` 引用的证据不是 `trend_trigger` 类型，换成快照里的 `trend_trigger` 证据，没有就把 `trend` 填 `null`。“delivery reason must be qualitative” 表示交付判断的 `reason` 里出现了数字字符（含“一”“两”“半”等中文数字），换一种不带数字的说法；“delivery inference requires frozen evidence” 表示判为线上或线下却没有引用快照证据，补上 `evidence_id`，确实没有依据就改为 `unknown`；“select an eligible candidate index” 表示 `selected_candidate_index` 不在 `eligible_candidate_indices` 里（主持人没列候选时必须为 `null`）；“the selected candidate already has a delivery assessment” 表示选中的候选已有主持人的判断，`delivery_assessment` 改为 `null`；“must match the selected candidate”“outside the selected candidate”“must match the selected payer/offering” 表示谁付钱、买什么或其引用的主张与选中候选不一致，按选中候选逐字复制。
