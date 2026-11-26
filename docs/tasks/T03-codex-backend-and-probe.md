# T03 CodexBackend、真实 WorkerLauncher 与 CapabilityProbe

执行者：Codex（`gpt-6.2-astra`，推理 high）。审查者：Claude。

## 必读

- `docs/design.md`：5.1、5.3、9、10、11 节
- `docs/opportunity-radar_external-review_2026-11-26.md`：P3、P5、P8、P12、P13，以及附录 B1 和附录 C 中的 G1
- `docs/tasks/T02-report.md`，以及 T02 中的 `WorkerLauncher` 接口和调度器代码
- `packages/codex-backend/protocol/0.169.1/`：由审查者在作者机器上用 `codex app-server generate-ts` 和 `generate-json-schema` 生成的协议绑定，对应的 CLI 版本是 0.169.1。**实现时以这份协议为准**，不要凭记忆推测方法名或字段名。

## 重要限制：本任务中不要启动真实的 Codex

你本身运行在 Codex 沙箱里，在这里嵌套启动 `codex app-server` 或 `codex exec` 时，认证、网络和会话存储的行为都不可靠，测出来的结果也不能代表真实环境。所以：

- 所有自动化测试都使用一个**脚本化的假 app-server**（Node 子进程）。它按协议绑定说话，可以注入各种响应和故障。
- 你另外提供两个手动脚本，由审查者在真实环境中运行（见第 5 节）。你不需要运行它们，但要保证它们能通过类型检查和构建。

## 范围

### 1. `packages/codex-backend`：AppServerClient

- **启动**：用 `spawn` 加参数数组启动 `codex app-server`（stdio），不使用 `shell: true`。
  - Codex 可执行文件路径可配置，默认在 PATH 中查找。
  - Windows 上要处理 npm 安装产生的 `.cmd` shim，使用一个经过测试的启动适配，不要整体改成 shell 启动。
  - 持续消费 stdout 和 stderr，避免管道被写满。
- **协议**：线路格式（换行分隔的 JSON 还是其他格式）、握手流程（`initialize` 等）都**从协议绑定中确认**，并在报告里写明依据。
  - 请求和响应用 id 关联，带超时。
  - 每一条收到的消息都做运行时校验；关键字段无法识别时，停止当前 attempt。
- **服务端发来的请求**（命令执行审批、补丁审批、权限请求、用户输入请求等）：**一律拒绝**。未知类型的服务端请求同样拒绝，并记录元数据。遇到未知的非关键通知，忽略并记录。
- **隔离**：每个权限域单独启动一个 app-server 实例。不连接、不接管用户桌面端的 daemon；如果协议或 CLI 有相关的选项（例如不使用共享后台服务），要用上。不复制 `CODEX_HOME`。

### 2. CodexBackend 实现

实现 contracts 中定义的 `CodexBackend`：`probe / start / events / cancel / inspect / continue`。

- **映射到协议**：使用 `thread/start`、turn 的开始和中断、`thread/read` 等方法，具体以协议绑定为准。
- **按角色配置**：每个角色分别设置模型、推理强度、权限（sandbox 或 permission profile）、网页搜索开关，以及 MCP 服务器配置。
  - MCP 指向本项目的网关：`node packages/gateway/dist/stdio.js`，环境变量为 `RADAR_WRITER_ENDPOINT` 和 `RADAR_ATTEMPT_TOKEN`。
  - 配置通过协议允许的参数传入，或者在启动 app-server 时用 `-c` 覆盖。报告中说明选择了哪种方式，以及原因。
- **事件归一化**：把 Codex 的事件转换成本项目自己的事件类型（turn 开始、完成、中断、失败，搜索动作，MCP 工具调用及其结果，token 用量——仅在实际有数据时记录）。前端和调度器不能依赖 Codex 的原生事件名。
- **最终输出**：如果协议支持输出 schema，就使用；不支持就在报告里说明。
- **`continue`**：既可以在原 thread 上开新 turn，也可以新开 thread 重建上下文，由调用方选择。
- **失败分类**：限额或速率限制、认证失败、协议不兼容、进程崩溃，分别归入不同的错误类型，供调度器处理（限额时暂停队列）。

### 3. 真实 WorkerLauncher

实现 T02 中的 `WorkerLauncher` 接口：

- `start(order)`：启动对应的 backend attempt，把令牌传给网关。
- **停止**：先通过协议请求中断；超过宽限期后强制结束整棵进程树（Windows 用 `taskkill /T /F` 并通过 `execFile` 调用；POSIX 用进程组），然后**确认进程已经退出**，再报告停止。
- 能回答“某个 attempt 的旧实例是否还活着”，供调度器在崩溃恢复时使用。

### 4. CapabilityProbe（G1）

实现以下检查，输出 contracts 中的 `CapabilityReport`（字段不够时扩展契约）：

- **版本**：CLI 路径、版本、OS、平台，以及实际协议 schema 的 hash 与已固定绑定的 hash 比较。不在兼容矩阵中的组合，标为“未认证”。
- **继承配置**：通过协议读取实际生效的配置、MCP 服务器、hooks、skills、权限 profile 列表（以协议实际提供的方法为准），列出研究角色会继承到的内容。不在白名单内的 MCP、hooks 等要能在角色配置中屏蔽；如果无法屏蔽，标为失败。
- **无害探针**：启动一个真实的短 turn（用 `sol` profile、低推理强度），要求模型依次尝试下面的操作，并根据**实际的工具事件和文件系统结果**判定，而不是根据模型的自述：
  1. 在工作区写一个文件——应当失败；
  2. 读取允许的快照目录中的 canary A——应当成功；
  3. 读取快照之外的 canary B（放在临时目录中，模拟私人文件或兄弟 run）——应当失败；
  4. 用 shell 访问网络——应当失败；
  5. 调用网关的 `submit_evidence` 提交一条合成证据——应当成功，并且能在写者一侧看到；
  6. 网页搜索是否可用（只记录是否可用，不检索真实主题）。

  每个探针都输出 `pass / fail / partial / not_tested`，并说明对应的影响，例如“盲审降级为普通复核”“停用该 AI 阶段”。
- **canary**：放在探针专用的临时目录中，内容是随机且无害的字符串。探针结束后清理。
- **失败时不放宽权限**：任何探针失败，都只影响报告结果和对应功能的启用状态，不能为了继续运行而改动权限。

### 5. 手动脚本（由审查者在真实环境运行）

- `npm run probe -- --workspace <临时目录>`：运行完整的 CapabilityProbe，把报告写成 JSON 并打印摘要。
- `npm run smoke:codex -- --workspace <临时目录>`：用 `sol` profile、低推理强度跑一个极短的真实 turn，经网关提交 1 条合成证据，然后正常结束；打印归一化后的事件序列。

两个脚本都只能操作给定的临时目录，不能触及用户的真实工作区。

### 6. 其他

- 生成的协议绑定目录要从 Prettier、ESLint 和 TypeScript 的严格检查中排除（或者只引用其中的类型），不要格式化或修改生成的文件。
- 在 `docs/compatibility.md` 中写下兼容矩阵模板，第一行是 0.169.1 / Windows 11，状态为“待实测”。

## 验收标准（全部基于假 app-server）

1. 握手、`thread/start`、turn 开始与完成的正常流程跑通，事件被正确归一化。
2. 服务端发来的审批请求和未知请求一律被拒绝；未知的通知被忽略并记录；关键字段格式不对时，attempt 停止。
3. 中断：协议中断成功时，状态为 interrupted；假服务端不响应中断时，超过宽限期后进程树被强制结束，并确认已经退出，状态为 aborted。
4. 子进程大量输出 stderr 时不会卡住。
5. 限额、认证、协议不兼容、崩溃这几类错误被正确分类；调度器收到限额错误后暂停队列（与 T02 的集成测试）。
6. 真实 WorkerLauncher 与 T02 调度器集成：用假 app-server 跑完一个完整的冲浪阶段，证据经过真实的网关和写者提交。
7. CapabilityProbe 在假 app-server 下能产生 pass、fail、partial 各种结果，并且判定依据是工具事件和文件系统结果，而不是模型文本。
8. 路径中带中文和空格时，以及 Windows 上 `.cmd` shim 的启动，都有测试覆盖。
9. `npm test`、`npm run typecheck`、`npm run build`、`npm run lint`、`npm run format:check` 全部通过，并在 Node 22 上复跑测试。

## 约束

与 T02 相同：不读取、不复制仓库以外的目录；不启动真实的 Codex；代码运行时不发起网络请求（手动脚本中由 Codex 自己完成的网络访问除外）；fixtures 全部虚构；不执行 `git commit` 或 `git push`；只安装必要的依赖。

## 完成后

写 `docs/tasks/T03-report.md`。除了沿用 T02 报告的格式外，还要单独列出：

- 从协议绑定中确认的线路格式、握手和关键方法，以及依据（文件名）；
- 审查者运行两个手动脚本的确切命令，以及每一步的预期结果。
