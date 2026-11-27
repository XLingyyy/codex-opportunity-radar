# T05e 模型侧输出格式与失败阶段重试报告

整理员首次因输出格式被拒绝时，桌面 API 现在能返回失败原因。用户重试后，调度器沿用已冻结的证据和已揭盲的结果，从整理员继续。使用两版固定协议和假 app-server 的回归测试均已走完整理员、落地员 D1、D2，抵达 `awaiting-decision`。真实 API 的接纳结果留给审查者复核。

## 逐项验收

| 验收项 | 实现与验证 |
| --- | --- |
| 1．六个角色的模型侧 schema | `rolePrompt` 调用 `modelOutputSchema`，`turn/start.outputSchema` 与 `schema_version` 均取同一份结果。白名单测试递归检查属性、数组元素、组合分支和定义，并区分属性名与 schema 关键字。整理员的 `numbers[].interval` 和 D1 的 `sourcing[].options[].cost.interval` 都允许 null。数组分支为 `{"type":"array","items":{"type":"number"},"minItems":2,"maxItems":2}`。各位置类型不同或同为数字但约束不同的元组都会在生成时抛错。[模型侧转换](../../packages/core/src/prompts.ts) · [六角色契约测试](../../packages/core/test/role-contracts.test.ts) |
| 2．程序侧校验 | 整理员和 D1 的 Zod 解析器都接受测试区间 `[5,10]`，拒绝 `[5]`、`[5,10,15]` 和 `[10,5]`。最后一项验证了上下界顺序的 refine。原有交卷校验继续在结案前执行。[角色契约测试](../../packages/core/test/role-contracts.test.ts) |
| 3．失败原因与重放 | 线程或 turn 的错误码 `invalid_json_schema`，以及 HTTP 400 搭配 `param = text.format.schema`，归类为 `output_schema_rejected`。针对其他参数的 400、针对该字段的 500、仅在自然语言中提及该字段的错误均有反向测试。启动时报错和运行中失败都把分类传给调度器。`AttemptSettled.failure` 只接受与分类对应的固定中文说明。主进程将后端错误记为 `{kind:"backend", id, category}`。回归检查了持久事件中没有模拟服务端的私有文本。[错误分类](../../packages/codex-backend/src/protocol.ts) · [失败说明契约](../../packages/contracts/src/failure.ts) · [主进程日志测试](../../apps/desktop/test/host.test.ts) |
| 4．重试与完整回归 | `retryStage` 接受失败阶段的 `failed`、`invalid`、`limited`、`interrupted`、`aborted`、`stopped`。策略违规返回“该阶段因策略违规停用，请先重新检查能力”。每阶段用户最多重试三次，次数可重放，额度耗尽后的全局队列仍需显式恢复。夹具使用实际 launcher、调度器和事件写入器。整理员第一次以 `failed / output_schema_rejected` 结案，且该 attempt 没有 `OutputValidated`。重试后整理员通过校验，D1、D2 各成功一次，最终状态为 `awaiting-decision`。两版协议分别为 0.169.1 和 0.172.0。[调度测试](../../packages/core/test/scheduler.test.ts) · [后端集成回归](../../packages/codex-backend/test/backend.test.ts) |
| 5．验收命令 | 详见下表。 |

## 验收命令

| 命令 | 结果 |
| --- | --- |
| `npm test` | 通过，前置构建通过，13 个文件，322/322，退出码 0 |
| `npm run typecheck` | 通过，退出码 0 |
| `npm run lint` | 通过，退出码 0 |
| `npm run format:check` | 通过，退出码 0 |
| `npm run typecheck:renderer` | 通过，退出码 0 |
| `npm run test:renderer` | 通过，1 个文件，8/8，退出码 0 |

另行执行的角色契约、调度和桌面 host 测试共 79/79 通过。按名称运行的协议分类与整理员集成回归共 3/3 通过。主进程日志增加了对未知字符串分类的过滤，该处最后一次修改经桌面 host 测试单独复测，8/8 通过。所有模型交互均为合成测试。本次未启动真实 Codex，未安装依赖、修改渲染层、提交或推送。

## 渲染层交接

- 在 `OpportunityView.tsx` 的 `FailedStage` 读取 `run.failure`。运行进入失败态时，显示 `stage_id`、`role`、可选的 `variant`、结案时间 `at` 和 `detail`。格式被拒绝时，直接显示“服务端拒绝了本角色的输出格式（output schema）”。[失败阶段面板](../../apps/desktop/src/renderer/OpportunityView.tsx)
- `kind === 'invalid_output'` 时按换行展示最先记录的三条失败项（不足三条则全显）。`kind === 'policy_violation'` 时停用重试按钮并提示重新检查能力。其他失败沿用 `retryStage(run_id)` 和现有的服务端拒绝提示。重试生效后，`Run.failure` 恢复为 null。[运行契约](../../packages/contracts/src/api.ts) · [事件投影](../../packages/core/src/projection.ts)
- 旧运行或缺少可关联结案的历史记录允许 `failure = null`，此时沿用阶段失败提示。旧结案有校验失败项时仍可重放出 `invalid_output`。旧的普通 `failed` 结案若未记录具体类别，只能展示“后端执行失败”。

## 审查者复核六份 schema

在仓库根目录用 PowerShell 执行下列命令。导出部分已在本次任务中实跑，调用的是生产环境的 `rolePrompt` 入口。文件写入 Git 忽略的 `workspace/t05e-schemas`。

```powershell
npm run build
@'
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { roleKey } from '@radar/contracts';
import { loadRules, rolePrompt } from '@radar/core';

const dir = 'workspace/t05e-schemas';
mkdirSync(dir, { recursive: true });
const { rules_version } = loadRules();
for (const binding of [
  { role: 'surfer' }, { role: 'host' }, { role: 'reviewer' }, { role: 'editor' },
  { role: 'researcher', variant: 'd1' }, { role: 'researcher', variant: 'd2' },
]) {
  const { outputSchema, schema_version } = rolePrompt(binding, rules_version);
  const path = join(dir, roleKey(binding) + '.json');
  writeFileSync(path, JSON.stringify(outputSchema, null, 2) + '\n', 'utf8');
  console.log(path, schema_version);
}
'@ | node --input-type=module -
```

| 角色 | 本次导出的 `schema_version` |
| --- | --- |
| surfer | `e888a4b883afe01c` |
| host | `31109dee9663112a` |
| reviewer | `700388e1c0e27033` |
| editor | `4fa7cbc5e08ad1a0` |
| researcher-d1 | `34ef1a2d353eedb8` |
| researcher-d2 | `09ad18571429d6a5` |

以下命令仅供审查者在有授权的真实 API 环境执行。用与复现相同的 CLI 版本、账号和模型逐份请求，分别记录成功、格式拒绝或其他调用错误。本次未执行这一步。

```powershell
$schemaChecks = foreach ($role in 'surfer','host','reviewer','editor','researcher-d1','researcher-d2') {
  $schemaFile = Join-Path 'workspace/t05e-schemas' ($role + '.json')
  codex exec --ephemeral -s read-only --output-schema $schemaFile '使用合成数据按指定格式返回一个示例。不要调用工具。' | Out-Host
  [pscustomobject]@{ Role = $role; ExitCode = $LASTEXITCODE }
}
$schemaChecks | Format-Table
```

每个角色都得到符合该 schema 的最终 JSON 且退出码为 0，即可确认该环境接受了此次导出的格式。认证、配额或网络错误应单独记录，该角色的 schema 接纳情况仍待复核。
