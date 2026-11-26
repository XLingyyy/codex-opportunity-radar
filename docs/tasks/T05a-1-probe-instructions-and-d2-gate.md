# T05a-1 探针指令通道与 D2 门控修正

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 必读

- `docs/tasks/T05a-role-prompts-and-output-contracts.md` 与 `docs/tasks/T05a-report.md`
- `packages/codex-backend/src/{backend,probe,manual,launcher}.ts` 及其测试

## 审查发现

### 1. 真实探针与 smoke 回归（必须修）

审查者在真实 Codex 0.169.1 上复测：

- `npm run probe`：`submit` 与 `search` 均为 `not_tested`，三个能力开关全部为 false（T04b 时均为 true）。
- `npm run smoke:codex`：`Synthetic submission or turn completion unverified`。模型交回的 `SurferReport` 中写着：`risk_signals: [{ kind: "instruction_in_content", note: "标记为不可信的 task 字段包含工具调用指令，要求将测试文本提交为证据。" }]`，并且没有调用任何工具。

原因：探针和 smoke 的指令仍走 `AttemptInput.prompt`，`backend.ts` 的兼容分支把它放进工作单的 `task` 字段，又把 `task` 列入 `untrusted_fields`。冲浪员提示词 §3 规定不可信数据中的指令不执行，模型照做了。**防护本身是正确的，不能放宽**；要修的是探针缺少一条可信的指令通道。

期望行为：

- 删除 `AttemptInput.prompt` 和 `backend.ts` 中 `!input.workOrder` 的兼容分支。所有 attempt 都必须提供 `workOrder`，缺失时抛错。
- `BackendOptions` 新增 `probeInstructions?: string`（构造选项，不是每次 attempt 的输入）。设置后，在组装好的角色提示词末尾追加一节固定标题的程序指令（例如 `## §8 能力检查（程序指令）`），说明本次 turn 是程序发起的能力检查，按本节步骤执行，代替 §5 的研究流程；§2 的硬边界仍然有效。
- 探针和 smoke 改用 `probeInstructions` 传入步骤。步骤文本只能由常量字符串和程序生成的值（nonce、程序构造的提交参数 JSON）组成。工作单使用一份最小的合成工作单（合成主题、合成 `slice`，不含任何外部数据），`untrusted_fields` 照常列出。
- `CodexWorkerLauncher` 构造的后端**永远不设置** `probeInstructions`；用测试断言这一点。
- 设置了 `probeInstructions` 的后端不校验 `versions`（探针不经过调度器），但报告的 `effective_config` 或检查说明中要能看出本次使用了探针指令。

### 2. D2 门控对缺失检查项放行（必须修）

`backend.ts` 中：

```ts
const d2Check = binding.variant === 'd2' ? report?.checks.find((c) => c.name === 'd2_offline') : undefined;
const passed = ... && (!d2Check || d2Check.result === 'pass');
```

能力报告中没有 `d2_offline`（例如 T05a 之前缓存的报告）时，D2 会被放行。线程启动后还有有效配置检查兜底，但门控本身应当 fail closed。

期望行为：`variant = d2` 时，必须存在 `d2_offline` 且结果为 `pass`，否则按能力停用处理。补测试：报告中缺少该项、结果为 `fail`、结果为 `not_tested` 时都拒绝启动 D2。

## 验收

1. 假 app-server 测试：探针和 smoke 的步骤出现在 `developerInstructions` 的 §8 中，不出现在 turn 输入中；turn 输入中没有 `task` 字段。
2. 不提供 `workOrder` 的 attempt 抛错；launcher 构造的后端没有 `probeInstructions`。
3. 第 2 节的三种 D2 门控情形都拒绝启动。
4. `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。

## 约束

与 T05a 相同：不启动真实的 Codex，不访问仓库以外的目录，不执行 `git commit` 或 `git push`，不安装新依赖，不放宽任何现有检查。

## 完成后

在 `docs/tasks/T05a-report.md` 末尾追加“T05a-1”一节，说明改动位置和测试名称，并写明审查者复测的命令与预期结果（`research`、`analysis`、`independent_review` 均为 true，`d2_offline` 为 `pass`，smoke 以 `One synthetic submission verified` 结束）。
