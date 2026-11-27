# T05f 决策、整理员指标和调研偏好

在桌面 API 登记决策后，机会列表和详情都能读到最新状态、决策时间和完整历史。整理员工作单提供校验器接受的六个指标。每次运行在排定时记录实际使用的市场偏好，供该次运行的后续角色读取。

## 逐项验收

| 验收项 | 实现与验证 |
| --- | --- |
| 1．决策与重放 | 相邻两次动作相同时返回“已登记为批准 / 暂停 / 放弃”，修改原因也不能重复登记。批准要求该机会最近一次运行曾到达待决策阶段。暂停和放弃可在没有运行或运行尚在进行时登记。机会状态和 `updated_at` 跟随最新决策，后续运行仍可推进。若登记时最近一次运行正待决策，则该阶段和运行一并完成。测试写入四条历史放弃事件，核对每条的 `event_id`、`recorded_at` 和原始事件内容，再并发请求两次批准。只有一次成功，重开工作区后的详情与关闭前一致。另覆盖旧运行已完成、新运行尚未到达决策阶段的情形。[事件投影](../../packages/core/src/projection.ts) · [桌面测试](../../apps/desktop/test/host.test.ts) · [mock 测试](../../packages/mock-api/test/api.test.ts) |
| 2．整理员指标 | `allowed_metrics` 的每项包含 `metric`、中文 `meaning` 和 `unit_hint`。校验器使用的 `editorMetrics` 从同一份说明生成。调度测试取实际发给整理员的工作单，逐项比较指标名称，并检查名称唯一、两项说明均含中文。付费转化率仍须填为 `unavailable`。[指标定义](../../packages/contracts/src/roles/index.ts) · [校验器](../../packages/core/src/validation.ts) · [工作单测试](../../packages/core/test/scheduler.test.ts) |
| 3．调研偏好 | 工作区通过 `workspace` 流的 `MarketPreferenceSet` 事件设置或清空偏好，重新打开后可重放。地区、币种、语言和平台名沿用 `label`（最多 512 个字符），平台最多 12 个，备注沿用 `note`（最多 4096 个字符）。桌面测试核对了 `RunScheduled.run.config.market` 的继承值、覆盖值和显式空值，清空工作区默认后，已排定运行仍返回原值。协议测试检查冲浪员、主持人、审查员、整理员和 D1 收到的 JSON 工作单，核对 `market` 的值及其与 `untrusted_fields`、`developerInstructions` 的边界。D2 工作单省略该字段。[运行契约](../../packages/contracts/src/domain.ts) · [调度器](../../packages/core/src/scheduler.ts) · [协议测试](../../packages/codex-backend/test/backend.test.ts) |
| 4．mock 与渲染层兼容 | 桌面主进程、preload 和 mock-api 均提供 `getMarketPreference`、`setMarketPreference`。mock 支持工作区切换，使用与桌面端相同的决策规则和事件投影。IPC 测试验证偏好边界、拒绝调用方传入决策事件 ID，并验证详情可返回服务端生成的元数据。现有渲染层测试 8/8 通过。[IPC 测试](../../apps/desktop/test/ipc.test.ts) · [mock-api](../../packages/mock-api/src/index.ts) |
| 5．验收命令 | 见下表。 |

## 验收命令

| 命令 | 结果 |
| --- | --- |
| `npm test` | 前置构建通过，13 个文件、327/327 个测试通过，退出码 0（369.45 秒）；包含 0.169.1 和 0.172.0 两版固定协议的假 app-server 回归 |
| `npm run typecheck` | 通过，退出码 0 |
| `npm run lint` | 通过，退出码 0 |
| `npm run format:check` | 通过，退出码 0 |
| `npm run typecheck:renderer` | 通过，退出码 0 |
| `npm run test:renderer` | 通过，1 个文件，8/8，退出码 0 |

另用内存中的假启动器验证了排定后才修改默认值的恢复场景。同一工作区含两次排定记录，旧记录缺少 `market`，新记录继承当时的默认值。更换默认值、关闭并重开写入器和调度器后，分别核对两次运行的冲浪员、主持人、审查员、整理员、D1 共十份工作单。旧运行全部收到 `null`，新运行全部收到排定时的值，两次运行均到达待决策阶段。

## 渲染层交接

- **决策按钮与历史。** 顶栏和机会卡应取 `opportunity.latest_run_id` 对应的运行判断能否批准。正常流程中，决策阶段为 `running` 或 `completed` 均可批准，用户切换查看较早的运行也应按最近一次运行判断。禁用与 `detail.decisions.at(-1)?.action` 相同的动作，提交期间禁用重复点击。按事件顺序显示历史，用 `event_id` 作列表键，展示 `recorded_at`、动作和可选原因。[机会详情](../../apps/desktop/src/renderer/OpportunityView.tsx) · [机会卡](../../apps/desktop/src/renderer/tabs/Card.tsx)
- **列表与卡片状态。** 机会标签读取 `opportunity.status`，流水线读取运行的 `state` 和 `stages`。在登记成功或收到 `DecisionRecorded` 后刷新列表、详情和受影响的运行；为“已批准试验”“已暂停”“已放弃”核对标签样式。[侧栏](../../apps/desktop/src/renderer/Sidebar.tsx) · [标签](../../apps/desktop/src/renderer/labels.ts)
- **工作区默认与单次覆盖。** 设置页随工作区切换重新读取偏好，保存用 `setMarketPreference(p)`，清空用 `setMarketPreference(null)`。新建运行保留“沿用工作区默认”“本次自定义”“本次不限市场”三种选择，分别省略 `market`、传偏好对象、传 `null`。初始无默认值。运行详情从 `run.config.market` 展示排定时的值，兼容旧运行缺少此字段。[设置页](../../apps/desktop/src/renderer/SettingsView.tsx) · [新建运行](../../apps/desktop/src/renderer/NewRunDialog.tsx)

本次验证使用仓库已有依赖和合成数据。模型交互使用假启动器或假 app-server，未启动真实 Codex。未执行 git commit 或 push，未编辑渲染层或审查者维护的提示词。
