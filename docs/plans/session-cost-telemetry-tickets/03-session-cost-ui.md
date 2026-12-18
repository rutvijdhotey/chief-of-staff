# 03: Session-first cost UI across Web, TUI, CLI & MCP

**Plan:** D16 · **D-rows:** D16 (amends D8) · **Status:** To do
**Blocked by:** 02
**Needs Rutvij:** No

## What to build
Surface per-session `$` first across the dashboard UIs while keeping the secondary 24h project rollup clearly labeled:
- `web/render.ts`: add compact `Cost` column to Active Agents (`$0.42` / `~$0.42` with hover tooltip showing input/output/cache split, model, and `API-equiv`), show rework `$` on Thrash callouts, and label the top-bar pill `24h $X.XX` (or `24h ~$X.XX`).
- `src/cli/tui-render.ts`: show compact per-session `$` on Active Agents rows and rework `$` on thrash callouts.
- `src/cli/index.ts` and `src/mcp/server.ts`: reflect `spend24h` consistently (including `~` when estimated).

## Acceptance criteria
- [ ] Web Active Agents table renders compact per-session `$` (`~` only when `costEstimated` is true) with escaped hover tooltip containing token breakdown, primary model, and `API-equiv`
- [ ] Web top-bar pill is labeled `24h $X.XX` (or `24h ~$X.XX`) and Thrash callouts display rework `$`
- [ ] TUI Active Agents rows render compact per-session `$` cleanly within narrow and wide layouts
- [ ] Tests: full `pnpm test` and `pnpm build` pass (including updated `tests/web/smoke.test.ts`, `tests/cli/tui-render.test.ts`, `tests/cli/tui.test.ts`, `tests/server/http.test.ts`)
- [ ] Visual check: browser verification on `cos open` confirms clean alignment and tooltip rendering
