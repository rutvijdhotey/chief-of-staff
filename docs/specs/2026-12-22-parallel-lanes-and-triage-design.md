# Chief of Staff Dashboard — Parallel Workstream Lanes & NEEDS ME Triage Cleanup Design

**Date:** 2026-12-22  
**Branch:** `feat/parallel-lanes` (to be cut from `main`)  
**Status:** Approved (2026-12-22, Rutvij)

## Intent & Why

When running multiple parallel AI workstreams (e.g., separate git worktrees and nested handoff chains in Claude Desktop / Claude Code alongside Antigravity), two things currently break the `<5 min` executive triage loop in `cos://`:

1. **Parallel workstreams are invisible:** `collectClaudeSessions()` only scans `~/.claude/projects/<encoded-main-repo-path>/`, missing every session running in a git worktree (`.claude/worktrees/*` or sibling worktrees). Nested handoff chats also show up with raw boilerplate summaries (`Linked sessions now (status, not an instru…`) instead of their real task title, and aren't grouped into lanes.
2. **`NEEDS ME` is polluted by non-actionable noise:** Any session with `failedToolRuns >= 3` over its lifetime—even a 17-hour-old finished TDD session—generates a red `Thrash Escalation` in `NEEDS ME` and noisy `!` callouts in `BURN & REWORK`. Meanwhile, `isQuestionText()` promotes status updates that happen to mention words like `"approve"` or end with a rhetorical `?` into `Plan Approval` / `Decision` items.

## Goals, Non-Goals, and Anti-Goals

- **Goals:**
  - Discover sessions across the main repo **and** all its git worktrees (active worktrees via `git worktree list --porcelain` + recently active encoded worktree directories under `~/.claude/projects/` from the last 24h).
  - Group sessions into harness-agnostic **Workstream Lanes** (`lanes[]`), collapsing nested parent→child handoff chains into a single lane showing the latest active tip, current task, active file, context %, cost, branch/worktree, and handoff depth (`↳ N handoffs`).
  - Surface real human-readable task titles by reading standard JSONL title/summary/branch metadata and stripping handoff boilerplate preambles (`Linked sessions now (status, not an instruction): …`).
  - Render **Variant A — Vertical Road Lanes** (up to 4 side-by-side columns separated by dashed lane dividers `┆`, wrapping if >4 lanes) in **both** TUI (`cos watch`) and Web (`cos open`), sorted `Live → Waiting → Idle`, showing lanes active in the last 24h (or backed by an open worktree/unmerged branch), with a compact `Standalone chats` strip below for one-off chats.
  - Add TUI lane keyboard interactions: `[←/→]` / `[↑/↓]` select lane, `[↵]` open active tip chat, `[l]` toggle expanded handoff trail for the selected lane.
  - Remove `Thrash Escalation` from `NEEDS ME` completely and drop the noisy `!` thrash callout lines from `BURN` (keeping `24h spend`, `Eff %`, and `Rework %`).
  - Tighten `NEEDS ME` so only **active, un-superseded** sessions with a real direct question or live permission hook appear.
- **Non-Goals:**
  - Reading Claude Desktop's private Electron/SQLite application-support database (`~/Library/Application Support/Claude/`).
  - Adding automatic lane merging, worktree cleanup, or agent orchestration controls.
  - Changing the `PROGRESS` or `CAPACITY & LIMITS` data models.
- **Anti-Goals:**
  - Never show raw handoff boilerplate (`Linked sessions now (status, not an instruction): top = local_…`) as a lane or chat title.
  - Never resurface a finished or handoff-superseded parent session in `NEEDS ME`.
  - Never hardcode Notebound-specific folder names, branch prefixes, or single-harness assumptions into the lane grouping engine.

## Constraints

- **Local-first & zero network calls** (NFR-LOC-01): all worktree discovery and session parsing uses local git + local JSONL/transcript files.
- **Zero new runtime dependencies.**
- **Harness-agnostic model:** `src/engine/lanes.ts` operates purely on `RawSession[]` + `GitWorktreeInfo[]`, so both Claude Code/Desktop and Antigravity sessions flow through the same lane model.
- **Security & terminal hygiene:** sanitize all branch names, titles, and file paths before ANSI/OSC-8 TUI rendering (`sanitizeTerminalText`) and HTML escaping (`escapeHtml`); keep worktree path matching strictly canonicalized to prevent cross-repo session leakage.

## Approaches Considered

1. **Approach 1 (Selected ★) — Git-Worktree + JSONL Session-Graph Collector → Harness-Agnostic `lanes[]` Engine:**
   - Run `git worktree list --porcelain` to enumerate all worktrees and their branches, and scan `~/.claude/projects/<encoded-path>` for each worktree plus any encoded sibling/nested worktree directory under `~/.claude/projects/` sharing the repo prefix (mtime < 24h).
   - Extract `gitBranch`, `custom-title` / `summary` JSONL entries, handoff parent/chain tokens (`top = local_…`, `parentSessionId`, or referenced handoff `.md` path), and strip boilerplate preambles when deriving `summary`.
   - Group sessions into `WorkstreamLane[]` + `standaloneChats[]` in a new pure module `src/engine/lanes.ts`.
   - *Tradeoff:* Zero coupling to private app internals; works across Claude Desktop, Claude CLI, and Antigravity. If a chat was renamed *only* in Claude Desktop's private Electron UI DB (not written to JSONL), it falls back to the cleaned task/branch title.
2. **Approach 2 (Not Selected) — Claude Desktop Private App-State Reader + Worktree Collector:**
   - Additionally read `~/Library/Application Support/Claude/` to mirror Desktop's exact sidebar tree and UI-only renames.
   - *Tradeoff:* Exact Desktop sidebar parity, but couples `cos` to an undocumented private schema that breaks across app updates and doesn't benefit Claude CLI or Antigravity.

## Detailed Design

### 1. Worktree & Multi-Directory Session Collection (`src/collectors/git-gh.ts`, `src/collectors/claude.ts`)
- Add `collectGitWorktrees(repoPath)` in `src/collectors/git-gh.ts` using `git worktree list --porcelain` → returns `Array<{ path: string; branch: string; isMain: boolean }>`.
- Update `collectClaudeSessions(repoPath, opts)` to:
  1. Collect from the main repo's encoded directory **and** every discovered worktree's encoded directory in `~/.claude/projects/`.
  2. Also scan `~/.claude/projects/` for directories whose name starts with `${encodeClaudeProjectPath(repoPath)}-` (catching `.claude/worktrees/<name>` directories whose worktree was removed within the last 24h) — strictly bounded by prefix + `-` so sibling repos like `notebound-other` don't match unless under the repo path.
  3. Attach `worktreePath`, `branch` (from JSONL `gitBranch` or worktree metadata), `customTitle` (from JSONL `type: "custom-title"` / `summary` entries), and `handoffGroupKey` (extracted from `top = local_<id>`, `parentSessionId`, or handoff file path) onto `RawSession`.
  4. Update `CosAggregator.getWatchPaths()` to watch active worktree Claude project directories as well.
- **Title cleanup (`src/collectors/shared.ts`):**
  - Strip known handoff preamble lines (`Linked sessions now (status, not an instruction):…`, `top = …`, slash-command-only lines) before picking the first meaningful user line as fallback `summary`.
  - Priority order for session title (my call): `customTitle` → cleaned first meaningful user task line (skipping handoff preamble) → `ticket` + branch → edited file fallback.

### 2. Harness-Agnostic Workstream Lanes Engine (`src/engine/lanes.ts`, `src/types.ts`)
- Add `LaneStatus = 'live' | 'waiting' | 'idle'` and `WorkstreamLane` to `src/types.ts`:
  - `id`, `name` (short lane label from branch/worktree or chain root), `branch?`, `worktreePath?`, `tool` (`claude | agy`), `status` (`live | waiting | idle`), `statusLabel` (`Coding | Testing | Reviewing | Waiting | Idle`), `tip: AgentTask`, `activity` (latest assistant/tool action line), `handoffCount`, `trail: Array<{ id, title, updatedAt, active, costLabel }>`, `totalCostUsd`, `totalCostLabel`, `updatedAt`.
- Add `lanes: WorkstreamLane[]` and `standaloneAgents: AgentTask[]` onto `ProjectSnapshot` (keeping `agents: AgentTask[]` intact for backward compatibility with existing MCP/HTTP consumers).
- **Grouping rules (`buildWorkstreamLanes`):**
  1. Group sessions that share a non-default worktree path, a non-default feature branch (`branch !== main && branch !== master && branch !== defaultBranch`), OR a `handoffGroupKey` (linked handoff chain).
  2. Within each group, sort chronologically (`updatedAt` asc) to form `trail[]`; the most recent session is the **tip** (`tip`). Any earlier session in the same group is marked `superseded = true`.
  3. **Lane status (my call):**
     - `live`: tip updated `< 15m` ago and not waiting on user.
     - `waiting`: tip has a live permission hook or active direct question (waiting on user).
     - `idle`: tip updated `15m – 24h` ago (or backed by an active non-main worktree).
  4. **Visibility filter:** Keep lanes with `updatedAt` within 24h **or** backed by an active non-main worktree. Sort `live → waiting → idle`, then by `updatedAt` desc.
  5. Sessions on the main branch with `trail.length === 1` and no active worktree go to `standaloneAgents[]` (rendered as the compact `Standalone chats` strip).

### 3. NEEDS ME & Thrash Cleanup (`src/engine/dedup.ts`, `src/collectors/shared.ts`, `src/engine/rework.ts`)
- **Remove `Thrash Escalation` from `NEEDS ME`:** Delete the `else if (s.failedToolRuns >= 3)` branch in `DedupEngine.evaluate()` and remove `Thrash Escalation` from priority sorting. Keep `reworkPct` / `efficiencyPct` in `EfficiencyTelemetry`, and drop the noisy `! claude-xxxx: edited …` thrash callout lines from the TUI `BURN & REWORK` and Web `Thrash & Burn` rails.
- **Suppress superseded & stale sessions in `NEEDS ME`:**
  - Skip any session whose `id` is superseded by a newer handoff child in the same lane.
  - Skip transcript-inferred questions for sessions inactive longer than **2 hours** (my call — live hooks already expire after 15m).
- **Tighten `isQuestionText()` (`src/collectors/shared.ts`):**
  - Only flag as a pending question when the final non-empty paragraph/line actually asks the user for a decision or confirmation (ends with `?` and is not a rhetorical/code/markdown heading like `**What's in …?**`, OR starts/contains an explicit prompt like `should I/we`, `would you like`, `do you want`, `please confirm`, `which option`, `ready to …?`). Remove bare `"approve"` matching so status updates mentioning `"approve check"` or `"approved"` never trigger `Plan Approval`.

### 4. Variant A — Vertical Road Lanes UI (`src/cli/tui-render.ts`, `src/cli/tui.ts`, `web/render.ts`, `web/styles.css`, `web/main.ts`)
- **TUI (`cos watch`):**
  - Replace `ACTIVE AGENTS` with `PARALLEL LANES (N workstreams · M live)`.
  - When `lanes.length >= 2` and pane width allows, render **up to 4 side-by-side columns** separated by dashed vertical dividers (`┆`), wrapping into a second row if >4 lanes (auto-degrading to 2 columns on medium widths `< 110` cols and 1 column on narrow terminals).
  - Each column shows: status dot + `LANE k · <name>`, workType + `ctx%` + `$cost`, 2-line wrapped current task title, active file, and `↳ N handoffs · <age>`.
  - Pressing `[←/→]` (or `[↑/↓]`) moves selection across `ALERTS`, `NEEDS ME`, and `PARALLEL LANES`; `[↵]` opens the lane's active tip chat; `[l]` toggles an inline expanded handoff trail directly beneath the selected lane row.
  - Below the road, render a 1-line `Standalone (K done): …` summary strip when `standaloneAgents.length > 0`.
- **Web (`cos open`):**
  - Replace the Active Agents table with a CSS Grid `.road-grid` (up to 4 columns with `border-right: 2px dashed` lane markings, responsive 2-col/1-col breakpoints), matching Variant A from `prototype/parallel-lanes-prototype.html`, with a `<details>` expandable handoff trail inside each lane card and a compact `.standalone-strip` below.

## What's Left to the Builder

- Exact column-width breakpoints in `tui-render.ts` (e.g. 4 cols ≥ 120 chars, 3 cols ≥ 90, 2 cols ≥ 60, 1 col below).
- Unit test fixtures covering multi-worktree Claude dirs, nested handoff chains, boilerplate title stripping, tightened `isQuestionText()`, removed `Thrash Escalation`, and TUI/Web Variant A rendering.
- Recording Decision `D18` in `docs/ARCHITECTURE.md` and `docs/TRACKER.md` once approved.
