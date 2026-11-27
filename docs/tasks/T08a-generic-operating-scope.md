# T08a 经营参数的“计价范围”改为通用字段

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。这是 T08 验收中发现的小修，诊断和期望行为已经确定。

## 问题

T08 的 `ParameterSnapshot.scope` 是 `{ worksheets, total_rows, deliverable, observation_days }`。其中 `worksheets`（工作表数量）和 `total_rows`（总行数）只对“Excel 跨表匹配服务”这一个机会有意义；对海报、短片、文案等其他机会，用户无从填写，界面也没法给出通用标签。经营参数是按机会保存的通用功能，范围字段不能绑定某一个服务的形态。

## 期望行为

1. `scope` 改为 `{ pricing_unit, deliverable, observation_days }`，三项均可为 `null`：
   - `pricing_unit`：报价对应的计价单位，用户自由文本（例如“每单”“每张海报”“每千行”），规则同现有 `deliverable`（去除首尾空白后 1 至 512 字符）；
   - `deliverable`、`observation_days`：保持 T08 的定义和校验不变。
2. 删除 `worksheets`、`total_rows`。T08 尚未提交、也没有任何真实工作区写过 `OperatingParametersSaved`，**直接修改该事件的载荷形状即可，不需要兼容旧载荷**。
3. `pricing_unit` 与 `deliverable` 一样属于用户自由文本：在 D2 工作单的 `operating_scope` 中出现，`operating_scope` 继续列入 `untrusted_fields`；不出现在其他角色的工作单、日志或诊断中。
4. 同步更新契约、IPC 边界校验、`packages/mock-api`（含合成数据和测试）、`fixtures/` 中的合成夹具、`docs/tasks/T08-report.md` 中渲染层接口一节对 `scope` 的描述。

## 验收

- 旧字段在仓库源码、夹具、测试中不再出现（`dist/` 由构建生成，不算）。
- IPC 测试覆盖：`pricing_unit` 超长、空白、多余字段（包括传入 `worksheets`）被拒绝。
- `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run typecheck:renderer`、`npm run test:renderer` 全部通过。审查者同时在改渲染层，如果 `typecheck:renderer` 或 `test:renderer` 的失败只来自 `apps/desktop/src/renderer` 中对 `scope` 的用法，在报告里写明即可，不要改渲染层。

## 约束（执行）

不启动真实的 Codex，不执行 `git commit` 或 `git push`，不访问仓库以外的目录，不安装新依赖，不改渲染层，不改 `packages/core/prompts/`。

## 完成后

在 `docs/tasks/T08-report.md` 末尾追加“T08a 修订”一节，说明改了哪些文件和测试结果。
