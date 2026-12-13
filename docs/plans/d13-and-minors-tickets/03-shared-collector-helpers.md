# 03: Extract shared collector helpers

**Plan:** v1 deferred minors (`docs/TRACKER.md` §6) · **D-rows:** D3 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
- Create `src/collectors/shared.ts` exporting `normalizeFilePath`, `extractTicket`, `isQuestionText`, and `inferWorkType`.
- Update `src/collectors/claude.ts` and `src/collectors/antigravity.ts` to import these helpers from `./shared.js` with zero behavior change.

## Acceptance criteria
- [ ] Duplicated helper definitions removed from `src/collectors/claude.ts` and `src/collectors/antigravity.ts`.
- [ ] `src/collectors/shared.ts` exports all four helpers with clean TypeScript types.
- [ ] Tests: `tests/collectors/claude.test.ts`, `tests/collectors/antigravity.test.ts`, and `npx tsc --noEmit` pass.
