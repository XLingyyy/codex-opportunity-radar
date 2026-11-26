# Codex app-server 兼容矩阵

| CLI 版本 | OS / 平台 | 状态 | CLI 路径 / 安装方式 | 实际 schema SHA-256 | 有效沙箱 / 工具集 | 写隔离 / 允许读 / 越界读 / shell 网络 | 网页搜索 / 网关提交 | 取消 / 强停 / 恢复 | 检查日期 / 报告 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.169.1 | Windows 11 | 主控制：工具最小化（已实测通过）；沙箱读取隔离：弱（见实测记录 F3）。 | 待填 | 待填 | 待填 | 待填 | 待填 | 待填 | 待填 |

每行记录一次真实 CLI、操作系统和安装方式的组合。用 `npm run probe -- --workspace <系统临时目录以外的空目录>` 生成 `capability-report.json`，并将取消、恢复和端到端 smoke 的独立记录附在同一行。记录 PATH 解析得到的路径、架构和实际沙箱后端。按 T04 的分项条件计算研究、分析和独立盲审开关。Windows 沙箱的临时目录访问权限、工具开关及命令策略继承见[审查者实测 F1–F12](research/2026-11-26-windows-sandbox-findings.md)。

固定绑定为 `packages/codex-backend/protocol/0.169.1`。报告中的 SHA-256 覆盖全部 JSON schema 的相对路径和仅统一换行后的 JSON 原文。当前没有经真实 CLI 认证的组合。自动化测试中的合成服务端结果单独记录在 [T03 实施报告](tasks/T03-report.md)。
