# Chief of Staff Agent Plugin Dashboard — Design Document

> **Status:** Ready for Approval (builder-check complete)  
> **Date:** 2026-12-12  
> **Primary Source Prototype:** [cos-dashboard-prototype.html](../../../prototype/cos-dashboard-prototype.html) — **Variant C (Terminal Cockpit)** won over Variant A (Command Stream) and Variant B (Executive War Room).  
> **Target Repo Location (Agent Call):** New standalone repository (e.g., `chief-of-staff`), keeping `Harness` strictly focused on harness engineering lessons per `MISSION.md`.

---

## 1. Intent & Why

An active, hands-on CEO building an Agentic AI company runs multiple parallel coding, planning, testing, and reviewing agents across both **Claude Code** and **Antigravity**. Context gets fragmented across terminal sessions, Antigravity conversations, GitHub PRs, and repo trackers.

The **Chief of Staff Dashboard** is a generic, portable plugin for both tools designed for a **<5-minute periodic triage & unblock check-in** (morning, between focus blocks, EOD). Instead of acting as a passive monitoring wall, it synthesizes what is blocking the fleet *right now*, suppresses duplicate questions already answered in another chat, lets the CEO unblock agents and merge PRs in seconds, and surfaces rework/thrash before tokens are wasted.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **<5-minute CEO triage:** Open the dashboard, clear blockers, merge green PRs, spot rework/collisions, check milestone momentum, and get back to building.
- **Cross-tool portability:** One shared engine and UI working identically across **Claude Code** and **Antigravity**.
- **Smart cross-chat deduplication:** Hide unresolved questions from Session A if the user already answered them in Session B, committed a decision, or merged the relevant PR — with an auditable tray to inspect and restore.
- **Zero-config generic plugin:** Works on any repository out of the box, auto-detecting repo-native trackers (`TRACKER.md`, `docs/plans/`, GitHub Issues/Milestones) and falling back gracefully to git/PR/session signals.
- **Actionable efficiency telemetry:** Connect token spend to output (`cost / merged PR`, `efficiency % vs rework %`) with concrete thrash callouts.

### Non-Goals (v1)
- **No multi-project aggregated inbox:** Scoped strictly to one active project/repo at a time (with a fast project switcher).
- **No full inline code review:** Unmerged PRs show a minimal executive card + fast one-click merge; deep diff review stays on GitHub.
- **No EOD Shipped Digest generator** (deferred to v2).
- **No direct agent Pause / Kill / Redirect controls** beyond replying in the session terminal (deferred to v2).
- **No cloud backend, telemetry server, or external SaaS dependencies:** 100% local.

### Anti-Goals (What Makes This a Failure Even If It Works)
- **Grafana-style vanity charts:** Raw token graphs with no tie to rework or shipped PRs.
- **Silent suppression:** Hiding a genuinely needed conversation without an inspectable "Auto-resolved" audit trail and Restore button.
- **Maintaining two full frontends:** Duplicating dashboard UI logic separately for Claude Code and Antigravity.
- **Slow cold opens:** Taking >3 seconds to render cached state when the CEO opens it for a quick check-in.

---

## 3. Constraints

- **Portable across Claude Code and Antigravity** from a single shared codebase.
- **100% local execution:** Binds strictly to `127.0.0.1`; uses local transcripts, local `git`, local `gh` CLI, and direct Anthropic/Gemini API keys for hash-cached synthesis (with a deterministic-only degraded mode when no API key is configured — *Agent Call: no shelling out to `claude`/`gemini` CLIs for synthesis in v1 to avoid phantom sessions and subprocess fragility*).
- **Personal project only:** No employer resources or proprietary infrastructure.
- **Read-only on agent internals:** Collectors read Claude Code and Antigravity transcripts defensively without mutating their internal storage files directly.
- **Safe mutations only:** Merging a PR or sending a reply to an agent requires explicit user action; red/failing CI requires a two-step confirmation click.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs |
|---|---|---|
| **Approach 1 (Picked): Local TypeScript Daemon + MCP Server + Live Variant C Cockpit** | One local TS package: background file-watcher & collectors, hash-cached LLM synthesis, live PTY/API reply bridge, Variant C web cockpit on `localhost`, plus thin native entrypoints (`/cos` CLI brief in Claude Code; MCP App / side-panel launcher in Antigravity). | Single language end-to-end; instant opens; true live docked bottom terminal; slightly more plumbing than an on-demand script. |
| **Approach 2: Python (FastAPI) Daemon + JS/TS Frontend** | Same local architecture split across a Python backend and JS/TS frontend. | Fits Python tooling well, but two toolchains to package as a generic plugin and clunkier PTY streaming / MCP App bundling. |
| **Approach 3: Zero-Daemon On-Demand CLI (`cos`)** | Scans transcripts and `gh` on demand and serves an ephemeral page with deep-links only. | Smallest v1 footprint, but loses the live interactive bottom terminal that defines Variant C and adds 3–5s cold-scan latency. |

**Why Approach 1 was picked:** It is the only approach that delivers Variant C's live docked bottom terminal/reply pane across both Claude Code and Antigravity inside one portable package with instant check-in latency.

---

## 5. Product & UX Specification (Variant C — Terminal Cockpit)

### 5.1 Layout & Visual Hierarchy
Validated in [cos-dashboard-prototype.html?variant=C](../../../prototype/cos-dashboard-prototype.html):

1. **Top Command Bar (`cos://`)**
   - Project switcher dropdown (switches active repo workspace; all panels scope strictly to the selected repo).
   - Instant filter input (`/` keyboard shortcut) filtering `Needs Me` and `Open PRs`.
   - Right-aligned live pulse pills: active milestone % (`M3 68% (11/16)`), rework %, and 24h spend.

2. **Left Pulse Rail**
   - **Next 3 Moves (30-Second Executive Brief):** Ranked top 3 highest-leverage CEO actions synthesized across `Needs Me`, green `Open PRs`, and `Collision/Thrash` alerts. Clicking a move focuses or triggers it directly.
   - **Project Altitude:** Milestone/phase progress bars (`M1` → `M2` → `M3 (Now)` → `M4`), overall %, ticket count, and pace ETA.
   - **Thrash & Burn:** 24h spend, cost/merged PR, efficiency %, and concrete thrash callouts (e.g., *"claude-auth-02 edited sync.test.ts 5× across 4 failed runs — 68k tok"*).
   - **Shipped 24h:** Crisp list of PRs merged in the last 24 hours with 1-line summaries.

3. **Center High-Density Tables**
   - **Collision & Stall Alert Strips (top, conditional):**
     - *Collision:* Flags when 2+ active agents/sessions are editing overlapping file paths.
     - *Stale:* Flags tickets or open PRs with no commits/activity beyond the staleness threshold (Agent call: default **16 hours**, configurable).
   - **Needs Me Table (Unified CEO Action Queue):**
     - Columns: `Type` (`Decision`, `Plan Approval`, `Thrash Escalation`, `Permission`), `Tool` (`Claude Code` / `Antigravity`), `Ticket`, `Question / Escalation`, `Age`, `Action` (`Dismiss`).
     - Clicking a row loads that session into the docked bottom terminal pane.
     - **Collapsed `Auto-resolved (N)` Audit Tray** directly underneath: lists every suppressed question, its source tool/ticket, the exact reason it was hidden (e.g., *"Answered 'Use sqlite-vec' in Claude Code sess_7b1c 2h ago"*), and a **Restore** button that moves it back into `Needs Me`.
   - **Split Bottom Tables (50/50):**
     - **Open PRs (24h):** Minimal executive card/row — `#PR`, title, `+/-` lines, AI 1-liner, `PASS`/`FAIL` CI badge, one-click **Merge** button (two-click confirm if CI is failing), and `GitHub ↗` link.
     - **Active Agents:** Tool badge, agent/session name, ticket + task summary, currently touched file (with collision warning icon if overlapping), work-type tag (`Planning`, `Coding`, `Testing`, `Reviewing`, `Blocked`), and progress bar %.

4. **Persistent Docked Bottom Terminal / Reply Pane**
   - Displays the selected `Needs Me` item's tool badge, session identifier, title, quick-reply chips (1-click suggested answers), recent transcript tail, and an interactive command/reply input (`cos:<ticket>>`).
   - Submitting a reply unblocks the agent session, moves the item into `Auto-resolved` / Cross-Chat Memory, and refreshes the Executive Brief.

5. **Keyboard Shortcuts**
   - `j` / `k`: Move selection down/up in `Needs Me`.
   - `r`: Focus the docked bottom reply input.
   - `/`: Focus the top command filter bar.
   - `Enter` (in reply input): Send reply to the active session.

### 5.2 Packaging & Thin Native Entrypoints (v1)
- **Installation (`cos init`):** Single local TypeScript CLI package (`cos`) that registers the MCP server, `/cos` skill/command, and lightweight Claude Code lifecycle hooks (`PermissionRequest`, `Notification`, `Stop`) in one step.
- **UI Host (v1):** Opens the Variant C cockpit in a localhost browser tab (`http://127.0.0.1:<port>`). Embedding inside an Antigravity MCP App side-pane is deferred to v2.
- **Claude Code:** Slash command `/cos` (and CLI `cos`) prints a 10-line terminal snapshot (Next 3 Moves, Needs Me count, Open PRs, Efficiency %) and opens/focuses the localhost cockpit (`cos open`).
- **Antigravity:** Thin MCP server + skill wrapper exposing read-only CoS summary tools and launching the same `http://127.0.0.1:<port>` cockpit.

---

## 6. Architecture & Data Flow

### 6.1 Collectors (Zero-Config, Local, Read-Only)
1. **Claude Code Collector + Lifecycle Hooks:**
   - Watches and parses local JSONL session logs for the active repo (`~/.claude/projects/<encoded-path>/*.jsonl`) to extract sessions, token usage, tool calls, edited files, and test failure streaks.
   - `cos init` installs lightweight Claude Code hooks (`PermissionRequest`, `Notification`, `Stop`) that post structured local events to the daemon (`127.0.0.1`) so live blocked permission prompts and stopped turns surface immediately in `Needs Me` without waiting for transcript flushes.
2. **Antigravity Collector:**
   - Uses Antigravity's local `ConversationService` (`http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/{ListConversations,GetConversation}` with `x-antigravity-csrf-token`) when available to list project conversations and read live `runState` (`RUN_STATE_IDLE` / `RUN_STATE_RUNNING` / `RUN_STATE_CANCELLING`), `summary`, and `updateTime`.
   - Watches and parses local conversation transcripts (`~/.gemini/antigravity/brain/<conv-id>/.system_generated/logs/transcript.jsonl`) matched to the active workspace to extract edited files, pending questions, and token usage (where present).
3. **Git & GitHub Collector:** Runs local `git` commands (branches, worktrees, recent commit churn) and `gh pr list` / `gh pr view` (past 24h open & merged PRs, CI status checks, diff stats). Merging executes plain `gh pr merge <num> --squash`.
4. **Tracker Auto-Detector:** Inspects the repo in priority order:
   1. `docs/TRACKER.md` + `docs/plans/*.md` (if present)
   2. GitHub Issues & Milestones via `gh` (if present)
   3. Live agent task checklists (`task.md` / Claude todo state)
   4. Zero-config fallback: infer active work and milestone progress from open branches, PRs, and active agent sessions.

### 6.2 Chief of Staff Intelligence Layer
- **Hash-Cached Synthesis:** Each conversation's tail is hashed; LLM synthesis only runs when new turns or commits arrive, caching structured results locally so dashboard opens are instant.
- **Cross-Chat Auto-Resolution:** Maintains a lightweight per-project **Decision & Answer Memory** extracted from recent user replies across all Claude Code and Antigravity sessions, recent `docs/ARCHITECTURE.md` / `TRACKER.md` commits, and merged PRs. Before placing a conversation in `Needs Me`, its open question is checked against this memory; matches are moved to `Auto-resolved` with a citation.
- **Rework & Thrash Detector (Deterministic First, LLM Second):**
  - Deterministic signals: same file edited ≥3× across consecutive failing test runs; same file rewritten across 2+ concurrent/recent sessions; token burn without git diff progress.
  - Computes `Efficiency % = useful_tokens / total_tokens` (excluding retry-loop and reverted-churn tokens) and generates concrete thrash callouts.
- **Collision Detector (Deterministic):** Compares recently modified file sets across active sessions/worktrees; flags any overlap immediately.

### 6.3 Interactive Reply / Terminal Bridge
- **Claude Code sessions:**
  - *Idle / waiting sessions:* Sends replies directly via `claude --resume <session-id>` (streaming output or tailing the updated JSONL transcript in the docked bottom pane).
  - *Live `PermissionRequest` prompts:* Surfaced in real time via the installed Claude Code hook; user can inspect the exact requested command/tool in the docked pane and either approve/jump to the active terminal (or resolve via hook IPC where supported).
- **Antigravity sessions:**
  - *Platform constraint:* Antigravity's local `ConversationService` supports `CreateConversation`, `ListConversations`, `GetConversation`, `UpdateConversation`, and `DeleteConversation`, but does **not** expose an endpoint to append a message to an existing conversation.
  - *v1 UX in docked bottom pane:* Displays the live transcript tail, `runState`, and quick-reply chips; clicking a reply or typing in the pane offers **1-click copy + deep-link** (`conversation://<id>`) to paste into the existing Antigravity chat, or **Spawn Follow-up** via `ConversationService/CreateConversation` with pre-populated context.

### 6.4 Security & Trust Boundaries
- Local HTTP/WebSocket server binds strictly to `127.0.0.1` (never `0.0.0.0`).
- Mutating endpoints (`POST /api/pr/:num/merge`, `POST /api/session/:id/reply`) require a per-session random bearer token / origin check so no random browser tab can trigger a PR merge or inject agent prompts.
- Failing CI PR merges require explicit two-click confirmation in the UI and a `force: true` flag on the API. *(Agent Call: `force: true` still runs plain `gh pr merge <num> --squash` and **never** passes `--admin` to bypass GitHub branch protection; if branch protection rejects the merge, the UI surfaces the error with a direct `GitHub ↗` link.)*

---

## 7. What's Left to the Builder

The builder has full discretion over:
- Frontend stack for Variant C (e.g., Vite + React/Preact + minimal CSS, or vanilla TS) and terminal rendering (`xterm.js` vs styled log + input).
- Local cache storage (SQLite vs JSON file under `~/.cos-dash/`).
- Default lightweight LLM model/provider configuration for the hash-cached synthesis pass (must support both Anthropic and Gemini API keys, plus a deterministic-only degraded mode when no API key is configured).
- Exact HTTP port selection (with auto-increment if busy) and daemon lifecycle management (`cos start` / `cos stop` / auto-start on `/cos`).
- Test suite structure and mock transcript fixtures for collectors, deduplication, and rework scoring.
