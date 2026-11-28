# CLAUDE.md

This file is the working agreement for Claude Code sessions in this repository. The current state, verified facts and backlog are in [docs/handoff/](docs/handoff/); read the latest file there before starting work.

## Language

Reply to the user in Simplified Chinese. Code, identifiers and commit messages are in English. Design and task documents are written in Chinese.

## Division of labour (decided by the user)

- **Backend** (`packages/*`, plus the Electron main and preload processes): designed and implemented by **Codex**, not by Claude. Since 2026-11-27 the task spec under `docs/tasks/` states the symptoms, the evidence, the constraints that must hold and the acceptance criteria, and **leaves the root-cause analysis and the design to Codex** (its report starts with both). Claude runs Codex, then reviews the result, re-runs every check, commits and pushes. Prompt text in `packages/core/prompts/` is still written by Claude.
- **Frontend** (`apps/desktop/src/renderer`): implemented by Claude, following the mockups in `docs/ui/mockups/`. For new UI, Claude first writes image-generation prompts (see `docs/ui/image-prompts.md`); the user generates the images in the GPT web app and brings them back.
- **Hard design problems**: Claude writes a self-contained review brief; the user takes it to GPT‑6‑pro and brings the answer back as a file in `docs/`.
- Small, mechanical fixes found during review still go to Codex as a short follow-up task (`T0Xa`, `T0Xb`, …) with the exact diagnosis and expected behaviour.

## Running a Codex task

Run it in the background from PowerShell. Keep logs in the session scratchpad, not in the repo.

```powershell
$prompt = '请完整执行 docs/tasks/<TASK>.md 中的任务。先读完其中列出的必读文档和相关代码，再动手。不要启动真实的 codex 进程，不要 git commit 或 push，不要访问仓库以外的目录。完成后按要求写报告，测试结果如实报告。'
$prompt | codex exec -C E:\codex-opportunity-radar -m gpt-6.2-astra -c 'model_reasoning_effort="high"' -s workspace-write --json -o "<scratchpad>\<task>-last.md" - > "<scratchpad>\<task>-events.jsonl" 2> "<scratchpad>\<task>-stderr.log"
```

- Model `gpt-6.2-astra` at reasoning `high`. The user's global default is `ultra`, so always override it explicitly.
- Add `-c 'sandbox_workspace_write.network_access=true'` only when the task must install dependencies.
- Codex cannot meaningfully run the real Codex CLI from inside its own sandbox. Real-environment checks (`npm run probe`, `npm run smoke:codex`) are run by Claude during review.
- An error about the user's own MCP server on stderr (`HTTP 502`) is harmless.

## Review checklist after every Codex task

1. Read the report, then look at the diff of the security-relevant code yourself.
2. Run `npm run check:architecture` (dependency direction, cycles, browser boundary; see `docs/architecture/map.md`), `npm run build`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run typecheck:renderer` and `npm run test:renderer`.
3. If anything under `packages/codex-backend` changed, run the real probe and smoke test. Use a workspace directory **outside `%TEMP%`**, then delete it afterwards:
   ```powershell
   npm run build
   $d = 'E:\radar-checks\probe-' + [guid]::NewGuid(); npm run probe -- --workspace "$d"
   $s = 'E:\radar-checks\smoke-' + [guid]::NewGuid(); npm run smoke:codex -- --workspace "$s"
   ```
   Expected result: `research`, `analysis` and `independent_review` are all `true`, and the smoke test ends with `One synthetic submission verified`.
4. If a role output schema or the model-facing schema conversion changed, export the six model-facing schemas and send each one to the real API with `codex exec --output-schema` (commands in `docs/tasks/T05e-report.md`, section 审查者复核六份 schema). Fake app-servers never validate schemas; a rejected schema shows up only as an instant `failed` attempt with `invalid_json_schema`.
5. If anything under `apps/desktop` (main, preload or renderer) changed, run the window self-test: `npm run start -w @radar/desktop -- --test-smoke` must print `RADAR_RENDERER_READY` and exit 0.
6. Commit with the attribution trailer, then push.

## Git and environment

- Push to GitHub over a **direct connection**. The global git proxy (`127.0.0.1:7897`) is often down: `git -c http.proxy= -c https.proxy= push`.
- Never stage the untracked Chinese-named mockups in `docs/ui/mockups/`. The ASCII-named copies (`01-workbench.webp` and so on) are the tracked ones.
- Use the noreply commit identity that is already configured in this repo.
- Windows tooling pitfalls that have caused wrong conclusions before:
  - Bash heredocs and `sed` can silently strip backslashes from Windows paths, which makes "access denied" results meaningless. Write test scripts with the Write tool and build paths with `path.win32`.
  - PowerShell 5.1 mangles embedded quotes in arguments to native programs. Spawn from Node with an argument array instead.
  - Read JSON and Chinese text with explicit UTF-8.
- Never put snapshots, canaries or other sensitive data in `%TEMP%`: Codex's sandbox group has Modify access there.

## Non-negotiable product constraints

- AI roles never publish, contact anyone, trade or pay. They have **no shell and no `view_image`**, and the runtime guard enforces an event allow-list.
- Do not bypass login walls or captchas, and do not store passwords, cookies or payment credentials.
- Unknown values stay unknown. No invented numbers, probabilities or sources.
- Never relax a permission because a check failed. Disable the affected stage instead.
- Keep the repository free of personal data. User workspaces live outside the repo.
