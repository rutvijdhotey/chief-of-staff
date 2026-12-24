# Chief of Staff Dashboard: Project Tracker

## 1. Current phase

**Phase:** v1 + D13/D14/D15 + Dogfood Polish Live on `main` · Ready for Next Slice
**Next free IDs:** Decision `D20`, Idea `F6`

## 2. Documents

- `docs/ARCHITECTURE.md` — architecture decisions (`D1`–`D15`) and system overview
- `docs/REQUIREMENTS.md` — functional (`FR-*`) and non-functional (`NFR-*`) requirements
- `docs/FUTURE-IDEAS.md` — parked out-of-scope ideas (`F1`–`F5`)
- `docs/specs/2026-12-12-chief-of-staff-dashboard-design.md` — approved full design spec
- `docs/plans/2026-12-12-chief-of-staff-dashboard.md` — 8-task TDD implementation plan
- `prototype/cos-dashboard-prototype.html` — throwaway 3-variant UI prototype (Variant C won; primary source reference only)
- `docs/handoffs/` — session handoff prompts

## 3. Open decisions

None.

## 4. Decided

Decided: D1, D2, D3, D4, D5, D6, D7, D8, D9, D10, D11, D12, D13, D14, D15, D16, D17, D18, D19. See `docs/ARCHITECTURE.md` §1 for full details.

## 5. Plans

| Plan | Branch | Status | Tickets |
|---|---|---|---|
| `docs/plans/2026-12-12-chief-of-staff-dashboard.md` | `main` (merged from `build/cos-v1`) | Done (Tasks 1–8, browser verified, security + adversarial reviews fixed) | Executed inline (`executing-plans`) |
| `docs/plans/d13-and-minors-tickets/README.md` | `main` (merged from `feat/d13-and-minors`) | Done (Tickets 01–04, 37/37 tests passing, security + adversarial reviews passed) | 4/4 Done |
| `docs/plans/dogfood-polish-tickets/README.md` | `main` (merged from `feat/dogfood-polish`) | Done (Tickets 01–03, 42/42 tests passing, security + adversarial reviews fixed, browser verified) | 3/3 Done |
| `docs/plans/terminal-cockpit-tickets/README.md` | `main` (merged from `feat/terminal-cockpit`, PR #2) | Done (Tickets 01–02, 58/58 tests passing, security + adversarial reviews fixed, live PTY verified) | 2/2 Done |
| `docs/plans/docs-progress-tickets/README.md` | `main` (merged from `feat/docs-progress`, PR #3) | Done (Tickets 01–03, 70/70 tests passing, security + adversarial reviews fixed, browser + live `cos watch` verified) | 3/3 Done |

## 6. Next actions

- [ ] Review and merge PR #16, then `fix/lane-lifecycle` (D19, stacked on it); restart `cos watch` to load it.
- [ ] Next slice: lane controls (mark done, snooze, reopen).
- [ ] Review & merge PR #12 (`fix/context-limits-dogfood` → `main`: https://github.com/rutvijdhotey/chief-of-staff/pull/12 — unblocks 1M Claude context display in `cos watch`/`cos open` on `main`), rebuild `/opt/homebrew/bin/cos` on `main`, and optionally verify a Claude Code CLI turn populates `~/.cos-dash/rate-limits.json` (handoff: `docs/handoffs/2026-12-19-post-pr12-next-slice.md`).

## Changelog

| Date | Summary |
|---|---|
| 2026-12-12 | Initialized project docs, recorded D1–D12, copied winning Variant C prototype, approved design spec, and 8-task implementation plan; saved handoff for implementation chat. |
| 2026-12-12 | Implemented Chief of Staff v1 (Tasks 1–8) on `build/cos-v1`, visually verified Variant C cockpit in browser, ran `security-reviewer` and `adversarial-reviewer`, fixed all Critical/High/Important/Medium findings via TDD (29/29 tests passing, `tsc` + `vite build` clean). |
| 2026-12-12 | D13: multi-repo registration via authenticated `POST /api/projects` + `~/.cos-dash/projects.json`. |
| 2026-12-12 | Merged `build/cos-v1` and `feat/d13-and-minors` (Tickets 01–04: D13 registry + `/api/projects`, `ghMilestones` + Antigravity brain watcher, shared collector helpers, `/cos` Claude Code slash command) into `main` (37/37 tests, security + adversarial reviews passed); linked `/opt/homebrew/bin/cos`, ran `cos init`, and browser-dogfooded multi-repo switching (`Harness` ↔ `chief-of-staff`). |
| 2026-12-13 | Completed Post-Dogfood Polish Tickets 01–03 on `feat/dogfood-polish`: parsed real Antigravity `transcript.jsonl` schema (`USER_INPUT`, `PLANNER_RESPONSE`, `tool_calls`, `update_focus`, `update_steps`, retry `reworkTokens`) and fixed all 3 security + 7 adversarial review findings; synced `?repo=` via `history.replaceState`; compacted empty docked reply pane to 40px (42/42 tests passing, `tsc` + `vite build` clean, live browser verified at `http://127.0.0.1:4848`). |
| 2026-12-13 | Merged `feat/dogfood-polish` into `main`, rebuilt `/opt/homebrew/bin/cos` (42/42 tests passing), created private GitHub remote `rutvijdhotey/chief-of-staff` (`origin/main`), and opened `fix/narrow-table-wrap` to prevent narrow-viewport Active Agents table overflow (`web/styles.css`). |
| 2026-12-13 | D14: Decided read-only live terminal cockpit (cos watch / cos tui) with zero new deps alongside interactive browser cockpit (cos open). |
| 2026-12-13 | Implemented D14 Tickets 01–02 on `feat/terminal-cockpit` (`src/cli/tui-render.ts`, `src/cli/tui.ts`, `src/cli/index.ts`), fixed all 2 security + 6 adversarial review findings, verified 58/58 tests + live PTY `cos watch`, and opened PR #2. |
| 2026-12-13 | D15: adopted native TS parser for docs.py ticket-table progress and drift/blocked alerts in cos open + cos watch. |
| 2026-12-13 | Implemented D15 Tickets 01–03 on `feat/docs-progress` (`src/types.ts`, `src/collectors/tracker.ts`, `src/engine/aggregator.ts`, `src/engine/dedup.ts`, `web/render.ts`, `web/main.ts`, `web/styles.css`, `src/cli/tui-render.ts`), fixed all 6 security + 4 adversarial review findings, verified 70/70 tests + `cos open` browser UI + live `cos watch` output, and opened PR. |
| 2026-12-13 | Merged PR #3 (D15) and shipped 3 dogfooding polish PRs into `main`: PR #4 (10m collision window, active-only agent counts + dimmed `Done` rows, live `update_focus` for active Antigravity sessions), PR #5 (clear `Stop`/stale/superseded Claude hooks, show conversation summary in `NEEDS ME`, rename `ALTITUDE` → `PROGRESS`), and PR #6 (`/learn`: deterministic Antigravity repo ownership from file-tool paths to prevent cross-repo leakage). Rebuilt `/opt/homebrew/bin/cos` on `main` (79/79 tests passing). |
| 2026-12-18 | D16: session-first model-aware bucketed cost telemetry (amends D8). |
| 2026-12-19 | D17: per-chat context occupancy, passive Claude statusLine capture, and account-wide 5h/7d capacity limits (`feat/context-and-limits`). |
| 2026-12-19 | PR #12 (`fix/context-limits-dogfood`): inferred 1M Claude context window when observed turn tokens exceed 200k (`src/engine/pricing.ts`, `src/engine/rework.ts`); verified `~/.claude/settings.json` `statusLine` wiring and confirmed active Claude Desktop sessions do not invoke CLI `statusLine` or write local numeric quota state (119/119 tests, live `cos watch` + `cos open` verified). |
| 2026-12-22 | D18: Parallel workstream road lanes (Variant A), multi-worktree/handoff grouping, and NEEDS ME / Thrash cleanup (`feat/parallel-lanes`). |
| 2026-12-23 | D19: lane lifecycle and correct project remote on `fix/lane-lifecycle` (172/172 tests, checked against live Notebound data). |
| 2026-12-23 | Lanes in `cos watch` show full names, titles, messages, reasons and file paths by wrapping; the latest message keeps whole sentences up to 280 characters (`fix/lane-full-text`, on top of `fix/lane-lifecycle`; 176/176 tests, checked against live Notebound data). |
