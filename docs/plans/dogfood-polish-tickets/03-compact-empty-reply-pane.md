# 03: Compact empty docked reply pane height

**Plan:** [Post-Dogfood Polish Handoff](../../handoffs/2026-12-12-dogfood-polish-and-remote.md) · **D-rows:** None · **Status:** Done
**Blocked by:** None
**Needs Rutvij:** No

## What to build
Update `web/render.ts` and `web/styles.css` so `.vc-shell` applies a `.term-empty` modifier class when no Needs Me item is selected, collapsing the docked bottom reply pane from `220px` to a compact single-line bar (`40px`) so Active Agents rows have vertical breathing room and are not clipped. Keep the full `220px` docked reply pane whenever a Needs Me item is selected.

## Acceptance criteria
- [x] `.vc-shell` includes `term-empty` when `selected` is `null` and omits it when an item is selected.
- [x] `.vc-shell.term-empty` collapses the bottom grid row to `40px` in `web/styles.css`.
- [x] Tests: `tests/web/smoke.test.ts` asserts `term-empty` class presence/absence; full `pnpm test`, `tsc`, and `vite build` pass.
- [x] Live `browser` verification on `http://127.0.0.1:4848` confirms Active Agents rows are unclipped, real Antigravity titles/files appear, and `?repo=` syncs on project switch.
