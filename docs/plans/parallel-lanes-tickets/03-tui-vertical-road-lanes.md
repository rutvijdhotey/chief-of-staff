# 03: TUI Variant A vertical road lanes & keyboard navigation

**Design:** [2026-12-22-parallel-lanes-and-triage-design.md](../../specs/2026-12-22-parallel-lanes-and-triage-design.md) · **D-rows:** D18 · **Status:** To do
**Blocked by:** 02
**Needs Rutvij:** No

## What to build
Update `src/cli/tui-render.ts` and `src/cli/tui.ts` to replace `ACTIVE AGENTS` with `PARALLEL LANES` rendered as Variant A vertical road lanes (up to 4 side-by-side columns with dashed `┆` dividers, wrapping when >4 lanes, responsive column count on narrow widths), a 1-line `Standalone` summary strip below, and removal of noisy `!` thrash callouts from `BURN & REWORK`. Add keyboard support for `[←/→]` / `[↑/↓]` lane selection, `[↵]` open tip chat, and `[l]` toggle expanded handoff trail inline beneath the selected lane.

## Acceptance criteria
- [ ] `renderCockpit` renders up to 4 side-by-side lanes with `┆` dividers, status glyphs, workType, ctx%, cost, wrapped task title, active file, and `↳ N handoffs · age`.
- [ ] Pressing `[l]` expands/collapses the selected lane's handoff trail inline; `[←/→]` moves across lanes; `[↵]` opens the tip session.
- [ ] `BURN & REWORK` no longer prints noisy `! claude-xxxx: edited …` callout lines.
- [ ] All lane strings are sanitized via `sanitizeTerminalText` and ANSI-safe truncated cleanly.
- [ ] Tests: updated `tests/cli/tui-render.test.ts` and `tests/cli/tui.test.ts` pass.
