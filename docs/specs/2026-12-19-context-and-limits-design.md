# Chief of Staff Dashboard — Chat Context & Session/Weekly Limits Design

**Date:** 2026-12-19  
**Branch:** `feat/context-and-limits`  
**Status:** Draft (awaiting approval)

## Intent & Why

While juggling multiple Claude Code and Antigravity chats in `cos://`, Rutvij wants to:
1. **Spot context-heavy chats immediately** — see how much of the context window each chat is using so bloated sessions can be compacted or split before quality degrades or cost spikes.
2. **Plan work around remaining capacity** — see current **session (5-hour)** and **weekly (7-day)** usage and how much headroom is left (plus reset countdowns where available).

## Goals, Non-Goals, and Anti-Goals

- **Goals:**
  - Show per-chat context occupancy (`used / window · pct%`) on every row in **Active Agents** in both `cos open` (web cockpit) and `cos watch` (terminal TUI), with amber (≥70%) and red (≥85%) warning states.
  - Capture and display exact account-wide Claude Code **5-hour session** and **7-day weekly** usage percentages + reset timers via passive `statusLine` capture (`~/.cos-dash/rate-limits.json`).
  - Compute true local **5-hour** and **7-day** rolling token/API-equiv burn across transcripts for Antigravity (and as a fallback for Claude before the first `statusLine` tick), with optional user-configured caps in `~/.cos-dash/limits.json`.
  - Surface capacity in a compact **Capacity & Limits** card in the left rail + top-bar pills in `cos open`, and a compact capacity line in `cos watch`.
- **Non-Goals:**
  - Polling Anthropic or Google cloud billing/usage endpoints directly or storing account credentials.
  - Auto-compacting, pausing, or killing chats when thresholds are exceeded (remains parked in `F3`).
- **Anti-Goals:**
  - Never invent fake quota percentages for Antigravity (or Claude when `statusLine` hasn't reported). If no official cap or user-configured budget exists, show raw rolling tokens + API-equiv spend instead of a guessed `%`.
  - Never break or overwrite an existing Claude Code `statusLine` command when running `cos init`.

## Constraints

- **Local-first & zero network calls** (NFR-LOC-01, D16): all data comes from local transcripts, passive `statusLine` stdin capture, and optional local JSON config (`~/.cos-dash/limits.json`).
- **Zero new runtime dependencies.**
- **Harness-agnostic model:** both `claude` and `agy` feed the same `AgentTask` context schema and `CapacityTelemetry` snapshot structure, with clean fallback when a harness doesn't emit official rate limits.
- **Security:** validate all JSON inputs (`rate-limits.json`, `limits.json`, `statusLine` stdin), atomic `0o600` writes in `~/.cos-dash/`, strict prototype-pollution guards, and safe escaping in web HTML and TUI ANSI rendering.

## Approaches Considered

1. **Approach A (Selected ★): Exact Transcript Context + Passive Claude `statusLine` Capture + Local Rolling Fallback**
   - Per-chat context from each chat's latest turn (`input + cacheRead + cacheWrite` ÷ model window) for both harnesses.
   - `cos init` wires a non-destructive `statusLine` capture (`cos statusline`, preserving/chaining any existing command) that writes Claude's exact `rate_limits.five_hour` and `rate_limits.seven_day` (`used_percentage`, `resets_at`) to `~/.cos-dash/rate-limits.json`.
   - Local 5h and 7d rolling rollups from transcripts for Antigravity (and Claude fallback), optionally compared against `~/.cos-dash/limits.json`.
   - *Tradeoff:* Requires one `cos init` run to enable exact Claude `%` + reset timers; Antigravity shows rolling burn (or % of a manual budget) since it doesn't expose quota locally.
2. **Approach B: Pure Transcript Rollups + Manual Local Caps Only**
   - Same per-chat context, no `statusLine` hook; 5h/7d bars for both harnesses rely solely on manual caps in `~/.cos-dash/limits.json`.
   - *Tradeoff:* Zero changes to `~/.claude/settings.json`, but Claude's real subscription limits are opaque/dynamic so manual caps drift from `/usage` and lack real reset timers.
3. **Approach C (Ruled Out): Live Provider API Polling**
   - Query Anthropic/Google account endpoints with local OAuth tokens/cookies.
   - *Tradeoff:* Violates local-first/zero-credential design and breaks on auth/API changes.

## Detailed Design

### 1. Per-Chat Context Size (`src/collectors/*`, `src/engine/pricing.ts`, `src/engine/rework.ts`)
- **Latest-turn occupancy:** For each session, take the last turn with `inputTokens + cacheReadTokens + cacheWriteTokens > 0`.
  - `contextTokens = latestTurn.inputTokens + latestTurn.cacheReadTokens + latestTurn.cacheWriteTokens`
- **Model context window lookup** (my call — easy to adjust): Add `contextWindow` to `BUILTIN_MODEL_RATES` (and optional `contextWindow` in `~/.cos-dash/pricing.json`):
  - Claude 4.x / 5.x / 3.5 / 3.7: `200_000` default (or `1_000_000` when model id includes `[1m]` / `-1m` or `context_window_size` is reported by `statusLine`).
  - Gemini 2.5 / 3.x / 4.x: `1_000_000`.
  - Fallback if model unknown: `200_000` (Claude), `1_000_000` (Antigravity).
- **Fields on `AgentTask`:**
  - `contextTokens?: number`
  - `contextWindow?: number`
  - `contextPct?: number` (clamped `0..100`, rounded integer)
  - `contextLabel?: string` (e.g. `142k/200k` or `52k/1M`)
- **Warning thresholds** (my call): normal `< 70%`, amber `70%–84%`, red `>= 85%`.

### 2. Passive Claude `statusLine` Capture (`src/cli/index.ts`, `src/cli/init.ts`, `src/collectors/limits.ts`)
- Add `cos statusline [--chain <existing-cmd>]` subcommand:
  - Reads JSON from stdin (bounded, e.g. 64 KB max, non-blocking fail-open).
  - Extracts `rate_limits.five_hour` (`used_percentage`, `resets_at`), `rate_limits.seven_day` (`used_percentage`, `resets_at`), and optional `session_id` + `context_window` (`context_window_size`, `used_percentage`).
  - Atomically writes `~/.cos-dash/rate-limits.json` (`0o600`) with `updatedAt` timestamp and per-session context window overrides (pruned to recent 50 sessions).
  - If `--chain` was preserved from an existing `statusLine`, forwards the exact stdin payload to the wrapped command and prints its stdout; otherwise prints a minimal status line (or empty) so Claude Code remains happy.
- Update `cos init` (`installClaudeConfig`) to idempotently configure `statusLine` in `~/.claude/settings.json` with a `# cos-statusline` marker, wrapping any pre-existing user `statusLine` command instead of clobbering it.
- Staleness guard: if a saved `resets_at` is in the past, mark that window stale/resetting rather than showing outdated high `%`.

### 3. Local 5h & 7d Rolling Telemetry + Optional Manual Caps (`src/collectors/limits.ts`, `src/engine/aggregator.ts`)
- Scan local Claude (`~/.claude/projects/*/*.jsonl`) and Antigravity (`~/.gemini/antigravity/brain/*/…/transcript.jsonl`) files modified within the last 7 days (cached briefly in memory inside `CosAggregator`, e.g. 30s TTL, so frequent refreshes stay fast) to compute true **account-wide** 5-hour and 7-day rolling token + API-equiv USD totals per harness.
- Support optional `~/.cos-dash/limits.json` for manual budget targets (e.g. `agy: { session5hTokens, weekly7dTokens, session5hUsd, weekly7dUsd }` and same for `claude` fallback).
- Expose `capacity: CapacityTelemetry` on `ProjectSnapshot` with:
  - `claude`: `{ source: 'statusline' | 'local-budget' | 'rollup', session5h: LimitWindow, weekly7d: LimitWindow, updatedAt?: string }`
  - `agy`: `{ source: 'local-budget' | 'rollup', session5h: LimitWindow, weekly7d: LimitWindow }`
  - Each `LimitWindow` carries `usedPct?`, `remainingPct?`, `resetsAt?`, `resetLabel?`, `tokens`, `usd`, `usdEstimated`, `label`, `stale?`.

### 4. UI Surfaces (`web/render.ts`, `web/styles.css`, `src/cli/tui-render.ts`)
- **Web (`cos open`):**
  - **Active Agents table:** Add `Ctx` column between `Task` and `Cost` showing `142k · 71%` (with full `142k / 200k tokens (model)` tooltip and amber/red class at ≥70% / ≥85%).
  - **Top bar:** Add compact capacity pills next to `24h $X.XX` — e.g. `5h 42% (2h14m)` and `7d 68%` (when percentages exist, color-coded amber ≥75% / red ≥90%; or `5h 640k · 7d 4.2M` rollup pill when no % is available).
  - **Left rail:** Add a compact **Capacity & Limits** block right above **Thrash & Burn** showing progress bars for Claude Session (5h) and Weekly (7d) with `% left` + reset countdown, and Antigravity 5h/7d rolling burn (or `% left` if manual targets are configured).
- **Terminal (`cos watch`):**
  - Header/summary strip includes compact `5h` / `7d` capacity readout.
  - Active Agents rows include compact `Ctx` badge (e.g. `71%`) colored amber/red at thresholds.

### 5. What's Left to the Builder
- Exact CSS spacing/column widths so Active Agents stays crisp on narrower viewports.
- Exact 30s cache invalidation and file-scan bounds (e.g. cap files scanned for 7d rollup so refresh latency stays <150ms).
- Recording decision `D17` in `docs/ARCHITECTURE.md` and `docs/TRACKER.md`.
