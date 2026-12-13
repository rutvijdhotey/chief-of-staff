# 02: Wire ghMilestones & Antigravity brain watcher

**Plan:** v1 deferred minors (`docs/TRACKER.md` §6) · **D-rows:** D7 · **Status:** Done
**Blocked by:** None
**Needs Rutvij:** No

## What to build
- Add `collectGhMilestones(repoPath, execFn)` in `src/collectors/git-gh.ts` using `gh api repos/{owner}/{repo}/milestones` (gracefully returning `[]` when `gh` is unavailable, unauthenticated, or has no milestones).
- Wire `ghMilestones` into `detectProjectProgress` inside `CosAggregator.getSnapshot` in `src/engine/aggregator.ts`.
- Watch `~/.gemini/antigravity/brain` (when present, depth-capped) in `CosAggregator.watch` in `src/engine/aggregator.ts` so live Antigravity transcript updates trigger SSE snapshot broadcasts.

## Acceptance criteria
- [x] `collectGhMilestones` parses GitHub milestones into `GhMilestone[]` and returns `[]` on error / missing `gh`.
- [x] `CosAggregator.getSnapshot` passes `ghMilestones` to `detectProjectProgress`.
- [x] `CosAggregator.watch` includes `~/.gemini/antigravity/brain` when it exists (configurable via option for tests).
- [x] Tests: unit tests in `tests/collectors/git-gh.test.ts` and watcher test pass (`pnpm test`).
