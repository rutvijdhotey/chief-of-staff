# 02: Sync `?repo=` URL parameter on project switch

**Plan:** [Post-Dogfood Polish Handoff](../../handoffs/2026-12-12-dogfood-polish-and-remote.md) · **D-rows:** D13 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
Update `web/main.ts` so switching projects via `#projectSelect` (and initial boot when falling back to a default project) updates the browser URL's `?repo=<repoPath>` query parameter via `window.history.replaceState` without triggering a page reload. Extract a pure helper (e.g., `buildProjectUrl`) so the URL-sync logic is directly unit-tested.

## Acceptance criteria
- [ ] Switching projects updates `?repo=` in the browser URL via `history.replaceState` without reloading or losing other unrelated query params/hash.
- [ ] Reloading the browser after switching stays on the selected project.
- [ ] Tests: unit test in `tests/web/` verifies `?repo=` synchronization; full `pnpm test` passes.
