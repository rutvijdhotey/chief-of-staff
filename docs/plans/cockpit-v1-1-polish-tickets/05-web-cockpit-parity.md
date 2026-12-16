# 05: Browser Cockpit parity: dual progress pills, brief-only rows, filters & alert dismiss

**Plan:** [Cockpit v1.1 Polish Design](../../specs/2026-12-15-cockpit-v1-1-polish-design.md) · **D-rows:** D9, D13, D15 · **Status:** To do
**Blocked by:** 01, 02, 03
**Needs Rutvij:** No

## What to build
- Update `web/render.ts`, `web/main.ts`, and `web/styles.css` for full parity with the v1.1 TUI:
  - Remove `Next 3 Moves` from the left rail.
  - Display Overall + Main mini-projects progress pills in the top header and a Main sub-bar in the Progress rail when `mainProgress` is present; show `sourceBranch` badge on overlaid phases.
  - Replace raw chat hashes (`ag.name`, `selected.sessionId`) with clean briefs in `Needs Me`, `Active Agents`, and the docked reply header.
  - Add Harness (`All` / `Claude` / `AGY`) and Feature filter controls in the top bar.
  - Add `Dismiss` button on each Alert strip and a `Restore alerts` button when needed, wired to `POST /api/alerts/dismiss` and `POST /api/alerts/restore-all`.

## Acceptance criteria
- [ ] `Next 3 Moves` is removed; dual Overall + Main pills and sub-bar render when `mainProgress` is present.
- [ ] Harness & feature filters filter `Needs Me`, `Active Agents`, and `Progress` cleanly.
- [ ] Alert `Dismiss` calls `POST /api/alerts/dismiss` with `{ repo, id, fingerprint }` and updates live.
- [ ] Tests: `tests/web/smoke.test.ts` passes with new coverage.
- [ ] Visual verification via `browser` subagent on the running local web build.
