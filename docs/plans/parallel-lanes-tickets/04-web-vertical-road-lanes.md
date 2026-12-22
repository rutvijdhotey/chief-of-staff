# 04: Web Variant A vertical road lanes & clean Burn/Needs Me UI

**Design:** [2026-12-22-parallel-lanes-and-triage-design.md](../../specs/2026-12-22-parallel-lanes-and-triage-design.md) · **D-rows:** D18 · **Status:** To do
**Blocked by:** 02
**Needs Rutvij:** No

## What to build
Update `web/render.ts` and `web/styles.css` to replace the Active Agents table with Variant A vertical road lanes (`.road-grid` with up to 4 columns and dashed lane dividers, responsive 2-col/1-col breakpoints, expandable `<details>` handoff trail per lane, and `.standalone-strip` below), and clean up the left-rail Burn card by removing noisy thrash callout cards.

## Acceptance criteria
- [ ] `renderCockpitHtml` renders `.road-grid` with lane cards (status pill, branch badge, current task, activity, file, context %, cost, expandable handoff trail) and `.standalone-strip`.
- [ ] All rendered lane fields are escaped via `escapeHtml` / `safeHref`.
- [ ] Left-rail Burn section shows 24h spend, $/PR, and Eff%/Rework% without noisy thrash callout cards.
- [ ] Tests: updated `tests/web/smoke.test.ts` passes and `pnpm build` succeeds.
- [ ] Visual check: inspect rendered Web UI via `browser` subagent or live `cos open` screenshot.
