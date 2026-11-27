# T05e 模型侧输出 schema 兼容；失败原因可见；任何失败阶段都可重试

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。渲染层的改动由审查者完成，本任务不改 `apps/desktop/src/renderer`。

## 审查发现（真实运行）

T05d 修复后，用户对首次运行点“重试失败的阶段”：审查员通过校验，揭盲完成，进入整理阶段。**整理员的 attempt 在 22 秒内以 `failed` 结束，没有 `OutputValidated` 事件**；运行再次 `failed`，点“重试失败的阶段”被拒绝。

审查者用 `codex exec --output-schema` 复现（CLI 0.172.0）：

- 整理员的 outputSchema 被服务端拒绝：HTTP 400，`invalid_request_error` / `invalid_json_schema`，`Invalid schema for response_format 'codex_output_schema': invalid schema keyword.`；审查员的 schema 正常。
- 原因：`numberRecordSchema.interval` 是 `z.tuple([z.number(), z.number()])`，`z.toJSONSchema(..., { target: 'draft-7' })` 生成 `"items": [{"type":"number"},{"type":"number"}], "additionalItems": false`。把这一段换成 `"items": {"type":"number"}`（保留 `minItems: 2, maxItems: 2`）后，同一个 schema 被接受，调用成功。
- 落地员 D1 的 schema 也包含 `NumberRecord`，有同样的问题。
- 桌面主进程日志对这次失败只记了 `{"kind":"backend","id":...}`，没有错误类别；界面上也看不到原因。

## 范围

### 1. 模型侧 schema 与程序侧 schema 分开

- 新增一个把 zod schema 转为**模型侧 JSON Schema** 的函数，`turn/start.outputSchema` 一律使用它。它基于 `z.toJSONSchema` 的结果做确定性的改写，至少处理：元组 → 同类型数组加 `minItems` / `maxItems`（各位置类型不同时报错，不要静默放宽）；去掉 `additionalItems`。
- **关键字白名单测试**：对六个角色的模型侧 schema 递归检查，只允许已知被结构化输出接受的关键字（`type`、`properties`、`required`、`additionalProperties`、`items`（对象形式）、`enum`、`const`、`anyOf`、`description`、`minItems`、`maxItems`、`minLength`、`maxLength`、`pattern`、`minimum`、`maximum`、`not`、`$ref` / `definitions`（如有）等；以审查者本次实测通过的审查员、主持人、冲浪员 schema 中出现的关键字为准）。出现白名单外的关键字，测试失败。
- 程序侧解析仍然使用原来的 zod schema（元组、refine 等全部保留），校验不放宽。
- `schema_version` 改为基于模型侧 schema 计算（它才是实际发给模型的契约）。

### 2. 失败原因可见

- `BackendError` 的分类增加 `output_schema_rejected`：turn 或线程错误中出现 `invalid_json_schema`（或等价的 400 `text.format.schema` 错误）时归入此类。分类只依据错误码和字段，不保存服务端返回的原文。
- `AttemptSettled` 增加可选的 `failure: { kind, detail }`：`kind` 是 `BackendError` 的分类；`detail` 只能是程序生成的固定中文说明（例如“服务端拒绝了本角色的输出格式（output schema）”“额度或速率限制”“认证失败”“超时”），不含服务端或模型的原文。旧事件没有此字段，重放兼容。
- 桌面主进程日志的 `backend` 条目写入分类（不写原文）。
- 投影：`Run` 增加 `failure: { stage_id, role, variant?, kind, detail, at } | null`，取最近一次导致运行失败的原因（校验失败时 `kind = 'invalid_output'`，`detail` 为 `OutputValidated` 的前几条失败项）。渲染层由审查者接入。

### 3. 任何失败的阶段都可以重试

- `retryStage` 放宽到：运行为 `failed`，且失败阶段的最后一个 attempt 以 `failed`、`invalid`、`limited`、`interrupted`、`aborted` 或 `stopped` 结束。**`policy_violation` 不允许重试**，报错“该阶段因策略违规停用，请先重新检查能力”。
- 每阶段用户重试上限 3 次保持不变。
- 本次真实运行的形状做回归夹具：整理员第一次以 `failed`（`output_schema_rejected`）结束 → `retryStage` 成功 → 整理员合法交卷 → D1、D2 → `awaiting-decision`。

## 验收

1. 六个角色的模型侧 schema 通过关键字白名单测试；整理员和 D1 的 `interval` 为对象形式的 `items`；改写函数遇到异构元组时报错。
2. 程序侧仍拒绝长度不为 2 的 `interval`、上下界颠倒的 `interval` 等原有非法输入。
3. `invalid_json_schema` 错误被分类为 `output_schema_rejected`，`AttemptSettled.failure` 与 `Run.failure` 正确，不含服务端原文。
4. `retryStage` 对 `failed` 结局可以重试，对 `policy_violation` 拒绝；回归夹具通过。
5. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。

## 约束

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不放宽任何程序侧校验。

## 完成后

写 `docs/tasks/T05e-report.md`，逐条对应验收项，列出渲染层需要的改动，并给出审查者用真实 API 检查六个模型侧 schema 的方法（例如导出六个 schema 文件的命令）。
