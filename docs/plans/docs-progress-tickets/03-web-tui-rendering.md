# 03: Render plan/ticket progress & drift/blocked alerts in `cos open` and `cos watch`

**Plan:** D15 (`docs-progress`) · **D-rows:** D15, D14 · **Status:** Done (`7b5d39d`)
**Blocked by:** 01, 02
**Needs Rutvij:** No

## What to build
1. Browser cockpit (`web/render.ts`, `web/main.ts`, `web/styles.css`): upgrade the Progress panel to render per-plan state badges (`done`, `next: NN`, `1 in progress · 1 blocked`, etc.) and expandable `<details>` ticket lists (`✓` / `◐` / `✗` / `○`, plus `ready` badge) when `phase.tickets` is present, preserving open `<details>` state across SSE refreshes in `web/main.ts`. Ensure `[DRIFT]` and `[BLOCKED]` alerts render cleanly in the Alerts strip with clear severity styling.
2. Terminal cockpit (`src/cli/tui-render.ts`): upgrade the `ALTITUDE` section to render compact per-plan progress lines (`done/total` + state badge) under the overall bar when plans exist, and render `[DRIFT]` / `[BLOCKED]` alerts cleanly in `ALERTS` with full terminal control-char sanitization.
3. Visually verify `cos open` via the `browser` subagent and `cos watch` via live PTY/snapshot check.

## Requirements covered
- `FR-PROG-01`, `FR-COS-02`, `NFR-PORT-01`, `NFR-PERF-01`

## Acceptance criteria
- [x] `cos open` renders per-plan progress bars, state badges, expandable ticket lists (preserving expanded state across SSE refresh), and `[DRIFT]`/`[BLOCKED]` alerts with all strings HTML-escaped.
- [x] `cos watch` renders compact per-plan progress lines in `ALTITUDE` and `[DRIFT]`/`[BLOCKED]` alerts in `ALERTS` with ANSI sanitization and clean truncation at narrow widths.
- [x] Tests: `tests/tui-render.test.ts` and web render tests verify plan/ticket progress and drift/blocked alert rendering.
- [x] Visual check: `cos open` inspected in `browser` subagent; `cos watch` verified in live output; `tsc` + `vite build` + full `vitest` suite green.
