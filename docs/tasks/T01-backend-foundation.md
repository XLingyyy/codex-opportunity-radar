# T01 后端基础：契约、事件存储、提交网关、模拟 API

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 必读

开工前读完下面三份文档。它们是本任务的依据，本文只规定范围和验收标准。

- `docs/design.md`：重点是第 4.7、5.3、9、10、11 节
- `docs/opportunity-radar_external-review_2026-11-26.md`：重点是 P1、P2、P4、P8、P10、P14 和附录 B
- `docs/ui/image-prompts.md`：模拟数据要能支撑这些界面

## 目标

搭好 monorepo，实现闸门 G2（增量提交）所需的后端基础，并为前端提供一个可以独立开发的模拟 API。

**本任务不做：**

- 不接入真实 Codex 会话。CodexBackend 和 CapabilityProbe 只定义接口和类型。
- 不写 Electron 外壳和界面。
- 不做公开采集器。

## 范围

### 1. Monorepo 脚手架

- 用 npm workspaces，结构按 `docs/design.md` 第 11 节。本任务只创建 `packages/contracts`、`packages/core`、`packages/gateway`、`packages/mock-api` 和 `fixtures/`。
- TypeScript strict，ESM，目标 Node 22+（Electron 内置的 Node 版本可能低于本机的 Node 24，不要用 24 独有的 API）。
- 测试用 vitest。根目录提供 `npm test`、`npm run typecheck`、`npm run build`。
- 依赖尽量少，每个依赖在 PR 说明里写明用途。运行时校验可以用 zod。MCP 使用官方的 `@modelcontextprotocol/sdk`。

### 2. `packages/contracts`

运行时 schema 和 TS 类型，覆盖以下对象：

- **事件 envelope**：`event_id / stream_id / seq / event_type / event_version / recorded_at / causation_id / idempotency_key / payload`。
- **工作区 manifest**：格式版本、最低读写版本、最后提交序号、投影版本。
- **`SourceObservation` / `EvidenceAssessment` / `Claim`**：字段归属按审阅附录 B2。模型提出的字段与程序产生的字段在结构上分开；核验状态是多维的，按 L0–L4 分项（`schema_status / capture_status / quote_match_status / semantic_status / provenance_status`），不能用单个 `verified` 布尔值代替。
- **数字记录**：按审阅附录 B3，`kind` 取 `observed / scenario / empirical_estimate / unavailable`。
- **身份**：机会使用不可变 UUID，另有展示短码；run、stage、worker、attempt 的标识；租约代次。
- **阶段状态机的状态枚举**，以及冲浪结束状态 `covered / exhausted / blocked / cancelled / failed` 加上 `coverage_met`。
- **`RadarApi` 接口**：渲染进程能调用的全部方法，至少包括：
  - 列出机会、获取机会详情、获取 run；
  - 新建 run（参数对应 `image-prompts.md` 05 中的所有字段）、取消 run；
  - 订阅 run 事件（返回取消订阅函数）；
  - 列出人工补料待办、提交人工材料；
  - 获取能力检查报告；
  - 记录决策（批准 / 暂停 / 放弃，只是登记一个事件，不执行任何对外动作）。

  所有返回值都是可序列化的纯数据，可以经过 Electron IPC 传输。

### 3. `packages/core`：EventStore

- **接口**：`append`、`readFrom(seq)`、`replay`、`getByIdempotencyKey`。先实现追加式 JSONL 版本。
- **单写者**：用锁文件保证同一工作区只有一个写入者；第二个写入者打开时明确报错。锁可能是陈旧的（持有进程已经不存在），给出处理方式并写测试。
- **持久化**：写入后 fsync，然后才返回成功，并分配单调递增的 seq。
- **幂等**：同一个 idempotency key、同样的载荷，返回原记录；同一个 key、不同载荷，报冲突。幂等范围至少包含 `workspace / run / role / attempt`。
- **尾部损坏**：末尾的半条记录要隔离保存到单独的文件，不能当作业务事实，也不能静默丢弃。
- **投影**：从事件重建机会列表、run 状态、各阶段状态，至少覆盖模拟 API 需要的视图。
- **路径**：使用 `path` 处理，兼容 Windows 和 POSIX；路径中可以有中文和空格。文本一律 UTF-8。

### 4. `packages/gateway`：SubmissionGateway（stdio MCP server）

- **工具**：`submit_evidence`、`report_gap`、`request_finish`、`read_evidence(id)`。工具描述要如实说明“本地追加操作”，不能谎报 `readOnlyHint`。
- **身份绑定**：调用者的 `workspace / run / role / attempt / lease_generation` 由启动参数或环境变量绑定，由编排器在启动时传入。模型不能在参数里指定或覆盖这些值。
- **网关的职责**：分配 `evidence_id`、`received_at`、`committed_at`、`commit_seq`；模型提交的 `observed_at` 只能存为“模型声称”，或者拒绝。
- **校验**：schema、字段长度和总大小上限、当前阶段是否允许该工具、引用是否存在、幂等、提交速率。拒绝的情况包括：含凭据的 URL（`user:pass@`、常见 token 参数）、`file:` / `javascript:` / `data:` 等协议、私网和本机地址。
- **ACK**：只有持久提交完成后才返回，格式为 `{ submission_status: "committed", evidence_id, verification_status: "pending", commit_seq }`。
- **`request_finish`**：只登记一个“完成申请”事件，不推进阶段。
- **不提供**：任意写文件、联网、执行命令。
- 网关的核心逻辑要写成可以单测的函数，与 MCP 传输层分开。另外提供一个启动入口，供以后由编排器 spawn。

### 5. `packages/mock-api`

- 一个实现 `RadarApi` 的内存版本，数据来自 `fixtures/`，内容与 `docs/ui/image-prompts.md` 01–07 的示例一致。数据全部虚构，并在 fixtures 中标注 synthetic。
- 提供一个能“演播”的 run：调用订阅接口后，按定时器推送冲浪进度、证据提交、阶段切换事件，前端借此可以看到实时变化。

## 验收标准（G2 相关测试必须有，且全部通过）

1. 提交两条证据，返回 ACK，重新打开存储后两条仍可读。
2. 同一个 key、同样的载荷重复提交，返回原回执，不新增记录；同一个 key、不同载荷，报冲突。
3. 伪造归属被拒绝：参数里夹带 run / role，或者使用旧的租约代次。
4. 超长输入、非法 URL（含凭据、私网地址、`file:` 协议）被拒绝。
5. 模拟“已落盘、ACK 丢失”后客户端重试：不产生重复记录。
6. JSONL 末尾有半条记录时，打开存储后损坏部分被隔离，有效记录正常重放。
7. 第二个写入者被锁拒绝；陈旧的锁按约定的方式处理。
8. 投影重建结果与预期一致（用 fixture 对照）。
9. `mock-api` 的每个方法都至少有一个冒烟测试。
10. `npm test`、`npm run typecheck`、`npm run build` 全部通过。

## 约束

- 不读取、不复制任何仓库之外的目录，不访问用户主目录中的配置或凭据。
- 代码在运行时不发起网络请求（MCP 走 stdio，不算网络）。
- 不写入任何真实的个人数据、商机或账号信息，fixtures 全部虚构。
- 不执行 `git commit` 或 `git push`，由审查者提交。
- 安装依赖可以联网，但只装本文需要的包。

## 完成后

在仓库根目录写 `docs/tasks/T01-report.md`，内容包括：

- 实际完成的内容，以及与本文的偏差和原因；
- 新增的依赖清单及各自用途；
- 测试命令和结果摘要（如实写，失败的也要写）；
- 已知问题、后续建议，以及需要审查者决定的事项。
