# 01: Pure ANSI/Unicode terminal cockpit renderer

**Plan:** `D14` (`feat/terminal-cockpit`) · **D-rows:** D1, D2, D4, D5, D6, D8, D9, D14 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
Create `src/cli/tui-render.ts`, a stateless, zero-dependency ANSI/Unicode renderer `renderCockpit(snapshot, opts)` mirroring Variant C (read-only) with no interactive reply/merge controls:
- Header bar: `cos:// <project> (<branch>)`, live/reconnecting status badge, project index indicator (`[1/N]`), and last updated time.
- Pulse section: Project Altitude progress bar + ticket count + source of truth, Burn & Rework (`spend24h`, `efficiencyPct`/`reworkPct`, thrash callouts), and **Next 3 Moves**.
- Main sections: Alerts (Collision/Stale), **Needs Me** queue (kind, tool badge, ticket/session, title, age) with clean "All clear" empty state, **Active Agents** table (tool, name/ticket, workType, file/collision, progress %), **Open PRs** (num, CI badge, title, diff, OSC 8 clickable link when enabled), and **Shipped 24h**.
- Read-only footer keybar: `p` switch project · `o` open browser · `r` refresh · `q` quit.
- Responsive layout: 2-column (left pulse rail + right main pane) when `width >= 110`, clean stacked 1-column layout when `width < 110`. All rendered lines must be ANSI-safe truncated so visible column width never exceeds `width` (no horizontal terminal wrap corruption), and control/escape characters in untrusted snapshot fields (PR titles, session titles, file names, URLs) must be sanitized before rendering to prevent terminal escape injection.

## Acceptance criteria
- [ ] `src/cli/tui-render.ts` exports `renderCockpit(snapshot, opts)` and `stripAnsi` / `sanitizeTerminalText` helpers with zero new dependencies.
- [ ] Wide (`>= 110` cols) renders a 2-column cockpit and narrow (`< 110` cols) renders a stacked 1-column layout; no line's visible width exceeds `opts.width`.
- [ ] Untrusted snapshot strings containing ANSI/OSC/C0 control sequences are stripped/sanitized; OSC 8 links only emit for `http:`/`https:` URLs with no control chars.
- [ ] Clean "All clear" empty states when `needsMe`, `alerts`, `prsOpen`, and `agents` are empty.
- [ ] Tests: `tests/cli/tui-render.test.ts` passes covering wide/narrow layouts, visible width clamping, empty states, thrash/alerts/PRs, OSC 8 link formatting, and ANSI escape-injection sanitization.
