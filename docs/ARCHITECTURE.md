# Chief of Staff Dashboard: Architecture

## 1. Decision log

| ID | Decision | Status | Reason | Requirements |
|---|---|---|---|---|
| D1 | **Primary cadence: Fast triage & unblock hub (<5 min periodic check-in)** rather than an always-open monitor wall or passive daily digest. | Decided (2026-12-12) | Optimizes layout for action-first scannability, high signal-to-noise, and clean "all clear" empty states. | FR-TRIAGE-01, FR-COS-01 |
| D2 | **Single active project per view with quick project switcher** rather than a cross-project aggregated inbox. | Decided (2026-12-12) | Keeps cognitive load low and ensures every metric (tokens, PRs, collisions, progress %) is unambiguously about the active repo. | FR-TRIAGE-01, FR-PROG-01 |
| D3 | **Hybrid Architecture (Approach 1): Local TypeScript daemon + MCP server + live web cockpit + thin native entrypoints**, over Python/JS split or zero-daemon CLI. | Decided (2026-12-12) | Single language end-to-end (collectors, MCP, reply bridge, web UI), instant opens via file-watching, and supports Variant C's live docked terminal. | NFR-PORT-01, NFR-PERF-01 |
| D4 | **Winning UI layout: Variant C (Terminal Cockpit)** — high-density filterable table, left pulse rail (`Next 3 Moves`, `Project Altitude`, `Thrash & Burn`, `Shipped 24h`), and persistent docked bottom terminal/reply pane. | Decided (2026-12-12) | Selected by Rutvij after testing 3 structurally different variants in `prototype/cos-dashboard-prototype.html` (`A`, `B`, `C`). | FR-REPLY-01, FR-TRIAGE-01 |
| D5 | **Unified CEO Action Queue ("Needs Me") + collapsed `Auto-resolved (N)` audit tray with persistent Restore.** | Decided (2026-12-12) | Surfaces unanswered questions, plan approvals, thrash escalations, and permission prompts in one queue while ensuring smart deduplication is never a silent black box. | FR-TRIAGE-01, FR-TRIAGE-02 |
| D6 | **Fast one-click PR merge (minimal card) + 24h Shipped digest**; deep diff review stays on GitHub. | Decided (2026-12-12) | Keeps triage under 5 minutes without building a bloated inline code-review UI. | FR-PR-01, FR-PR-02 |
| D7 | **Zero-config tracker auto-detection** (`docs/TRACKER.md` → `docs/plans/*.md` → GitHub Milestones → live checklists → git/PR/session fallback). | Decided (2026-12-12) | Makes the plugin genuinely generic across any repo without forcing a proprietary manifest format. | FR-PROG-01 |
| D8 | **Executive Burn + Rework Callouts** (24h spend, cost/merged PR, `Efficiency %` vs `Rework %`, concrete thrash flags) rather than raw Grafana charts. | Decided (2026-12-12) | Connects token spend directly to shipped output and actionable agent loops. | FR-EFF-01 |
| D9 | **Proactive Chief of Staff v1 layer:** 30s Executive Brief ("Next 3 Moves"), Collision & Stall Detection (default 16h), and Auto-Resolved Cross-Chat Memory. | Decided (2026-12-12) | Delivers high-leverage CEO synthesis while deferring EOD digests (`F2`) and agent kill-switches (`F3`) to v2. | FR-COS-01, FR-COS-02 |
| D10 | **Install lightweight Claude Code lifecycle hooks (`PermissionRequest`, `Notification`, `Stop`) idempotently via `cos init`.** | Decided (2026-12-12) | Catches live blocked permission prompts and stopped sessions in real time without waiting for JSONL transcript flushes; `claude --resume` handles idle/waiting replies. | FR-TRIAGE-01, FR-CLI-01 |
| D11 | **v1 packaging & UI host:** `cos init` local CLI + localhost browser tab (`http://127.0.0.1:<port>`); defer embedded Antigravity MCP App side-pane (`F1`) to v2. | Decided (2026-12-12) | Ships one clean browser cockpit for both tools in v1 without side-pane CSP/iframe complexity. Antigravity `ConversationService` has no `SendMessage` on existing chats, so Antigravity replies use 1-click copy + `conversation://<id>` deep-link or `CreateConversation` follow-up. | FR-CLI-01, FR-REPLY-01, NFR-PORT-01 |
| D12 | **Local safety & synthesis auth defaults:** bind strictly to `127.0.0.1` + per-run bearer token + `Origin` check; failing-CI `force: true` runs plain `gh pr merge --squash` and **never** passes `--admin`; LLM synthesis uses direct Anthropic/Gemini API keys + deterministic degraded mode (no `claude -p` shelling). | Decided (2026-12-12, agent call confirmed by Rutvij) | Cost: zero extra infra. Second best: CLI-auth synthesis or `--admin` override (rejected for phantom-session pollution and branch-protection safety). Revisit if: users demand zero-API-key LLM synthesis via a dedicated non-logged CLI flag. | NFR-SEC-01, NFR-LOC-01, NFR-RES-01 |

## 2. System overview

Single local TypeScript package (`chief-of-staff` / `cos` binary):
- **Collectors (`src/collectors/`):** Read-only watchers/parsers for Claude Code JSONL + lifecycle hooks, Antigravity `ConversationService` + transcripts, `git`/`gh` 24h PRs, and zero-config repo trackers.
- **Intelligence Engine (`src/engine/`):** Deterministic collision, staleness (16h), and rework/thrash scorer (`rework.ts`); SHA-256 hash-cached cross-chat deduplication, `DecisionMemory`, persistent Restore overrides, and Executive Brief ranking (`dedup.ts`); live file-watching aggregator (`aggregator.ts`).
- **Reply Bridge & Server (`src/bridge/`, `src/server/`):** `claude --resume` reply bridge + Antigravity copy/deep-link/`CreateConversation` bridge; authenticated `127.0.0.1` HTTP + SSE server serving the production Variant C Terminal Cockpit (`web/`).
- **Tool Entrypoints (`src/mcp/`, `src/cli/`):** Thin MCP server (`cos_summary`, `cos_needs_me`, `cos_open_url`) and `cos` CLI (`cos`, `cos open`, `cos start`, `cos stop`, `cos init`, `cos mcp`).

Full approved design spec: `docs/specs/2026-12-12-chief-of-staff-dashboard-design.md`.

## Revision history

| Date | Change |
|---|---|
| 2026-12-12 | Initialized architecture document and recorded D1–D12 from `/grill-me`, `/prototype` (Variant C winner), and builder-check review. |
