# T06 自动获取可用模型列表

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。新建运行对话框的界面由审查者修改，本任务不改 `apps/desktop/src/renderer`。

## 背景

新建运行对话框里的模型选项写死在渲染层（`labels.ts` 的 `MODEL_OPTIONS`，以及 `NewRunDialog.tsx` 的默认 profile），推理强度也是固定枚举（`domain.ts` 的 `profile.reasoning`）。不同用户、不同订阅、不同 CLI 版本能用的模型不一样，写死的列表会过时，也会让用户选到不可用的模型。

app-server 提供 `model/list`（`ModelListParams` / `ModelListResponse`，见 `packages/codex-backend/protocol/<版本>/`）。每个 `Model` 有 `id`、`model`、`displayName`、`description`、`hidden`、`supportedReasoningEfforts`（`{ reasoningEffort, description }[]`）和 `defaultReasoningEffort`。`ReasoningEffort` 在协议中是字符串。

## 范围

1. **契约**（`packages/contracts`）
   - `profile.reasoning` 从固定枚举改为受限字符串（例如 `/^[a-z][a-z0-9_-]{0,31}$/`），合法性改由模型列表决定。历史事件中的旧值仍能重放。
   - 新增 `modelCatalogSchema`：`{ cli_version, fetched_at, models: { model, display_name, description, hidden, default_reasoning, reasoning: { value, description }[] }[] }`。字符串长度和数组长度都要有上限。
   - `RadarApi` 新增 `listModels(): Promise<ModelCatalog | null>`。没有缓存时返回 `null`。

2. **获取与缓存**（`packages/codex-backend`、`apps/desktop/src/main`）
   - 能力检查在 `inventory` 通过之后，用同一个隔离后的 app-server 进程调用 `model/list`，按 `nextCursor` 翻页（设页数上限），默认不含隐藏模型。返回值按所选版本的 JSON Schema 校验。
   - 先确认 `model/list` 在两个已登记版本中都存在且不需要 `experimentalApi`；需要的话在报告中说明，并且只在能力检查中调用。
   - 结果与能力报告一起，按 CLI 路径加版本缓存。点击“重新检查”时刷新。获取失败不影响能力检查的其他项，但要在报告中记一项 `model_list` 检查（`pass` / `fail`，不影响三个能力开关）。
   - 模型的 `description` 等文本来自外部服务，按不可信文本处理：只作为纯文本显示，长度截断，不进入任何提示词。

3. **创建运行时校验**
   - `createRun` 检查每个角色的 `model` 在当前缓存的模型列表中，`reasoning` 在该模型的 `reasoning` 列表中，否则报错“模型或推理强度不在当前可用列表中，请重新检查后再选”。没有模型列表时也拒绝。
   - 后端现有的“有效配置中的模型和推理强度必须与 profile 一致”检查保持不变。
   - 探针和 smoke 使用的 `sol` profile 不再写死：从模型列表中取 Codex 标记的默认推理强度和列表中的第一个非隐藏模型；列表为空时 smoke 报错退出。

4. **mock**：`packages/mock-api` 实现 `listModels`，返回两个合成模型，保证现有渲染层测试仍然通过。

## 验收

1. 假 app-server 返回多页模型列表时，目录完整、隐藏模型被排除、超长描述被截断；返回值不符合 schema 时 `model_list` 为 `fail`，三个能力开关不受影响。
2. `createRun` 对不在列表中的模型、不受支持的推理强度、没有模型列表三种情况都拒绝。
3. 旧事件中的固定枚举推理强度仍能重放。
4. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。

## 约束

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不放宽任何现有检查。

## 完成后

写 `docs/tasks/T06-report.md`，列出渲染层需要的改动（交给审查者），以及审查者复测的命令与预期结果（真实探针中 `model_list` 为 `pass`，列表中有当前账号可用的模型）。
