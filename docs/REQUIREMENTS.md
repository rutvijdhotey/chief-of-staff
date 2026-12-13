# Chief of Staff Dashboard: Requirements

## Functional requirements

| ID | Requirement | Notes |
|---|---|---|
| FR-TRIAGE-01 | Unified CEO Action Queue ("Needs Me") surfacing unanswered questions, plan approvals, thrash escalations, and live permission prompts across Claude Code and Antigravity | Single active project scoped per view with quick project switcher |
| FR-TRIAGE-02 | Smart cross-chat deduplication suppressing questions already answered in another chat, committed as a decision, or resolved by a merged PR | Must include collapsed `Auto-resolved (N)` audit tray with citation and persistent **Restore** button |
| FR-PR-01 | Past-24h PR Command showing open PRs with minimal executive card (title, `+/-` lines, CI badge, AI 1-liner, `GitHub ↗`) and fast one-click Squash & Merge | Failing CI requires two-click confirmation (`force: true`); never passes `--admin` |
| FR-PR-02 | Past-24h Shipped Digest summarizing already-merged PRs | Crisp 1-line impact summary per merged PR |
| FR-AGENTS-01 | Active Agents & Tasks panel showing which agent is on which ticket, tool badge (`Claude Code` / `Antigravity`), work type (`Planning`, `Coding`, `Testing`, `Reviewing`, `Blocked`), active file, and progress bar % | Flags overlapping files across 2+ active agents |
| FR-EFF-01 | Token usage and rework/efficiency telemetry: 24h spend, cost/merged PR, `Efficiency %` vs `Rework %`, and concrete thrash callouts | Deterministic signals first (repeated edits across failed test runs, multi-session file churn) |
| FR-PROG-01 | Whole-project altitude showing milestone/phase progress bars, ticket counts, overall %, and pace ETA | Zero-config priority auto-detector (`TRACKER.md` → `docs/plans/` → GitHub Milestones → checklists → git/PR/session fallback) |
| FR-COS-01 | 30-second Executive Brief ("Your Next 3 Moves") ranked across Needs Me, green PRs, and Collision/Thrash alerts | Clicking a move focuses or triggers it directly |
| FR-COS-02 | Collision & Stall Detection flagging overlapping active file edits and tickets/PRs idle past threshold (default 16h) | Surfaces as top alert strips in center pane |
| FR-REPLY-01 | Persistent docked bottom terminal/reply pane (Variant C) for unblocking sessions inline | Claude Code idle sessions via `claude --resume`; Antigravity via transcript tail + 1-click copy/`conversation://<id>` deep-link or `CreateConversation` follow-up |
| FR-CLI-01 | `cos` CLI and thin MCP server (`cos`, `cos open`, `cos start`, `cos stop`, `cos init`, `cos mcp`) | `cos init` idempotently registers MCP + `/cos` + Claude Code hooks (`PermissionRequest`, `Notification`, `Stop`) |

## Non-functional requirements

| ID | Requirement | Notes |
|---|---|---|
| NFR-PORT-01 | Cross-tool portability across Claude Code and Antigravity from one TypeScript codebase | Zero duplicated frontend logic |
| NFR-LOC-01 | 100% local execution with zero cloud backends or external SaaS dependencies | Reads local transcripts, local `git`, local `gh` |
| NFR-SEC-01 | HTTP/SSE server binds strictly to `127.0.0.1`; mutating endpoints require per-run random bearer token + same-origin `Origin` check | Never exposes mutations to arbitrary browser tabs or LAN |
| NFR-SEC-02 | Read-only collectors never mutate Claude Code JSONL or Antigravity transcript internals | Defensive line-by-line JSONL parsing skips truncated/malformed lines cleanly |
| NFR-PERF-01 | Instant dashboard opens (<3s) via background file watching (`chokidar`) and SHA-256 hash-cached LLM synthesis | Deterministic-only degraded mode when no API key is set |
| NFR-RES-01 | Graceful degradation when `gh` auth, Antigravity `ConversationService`, or LLM API keys are absent | Never crashes snapshot rendering |
