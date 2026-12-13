# 02: Wire drift & blocked ticket alerts into aggregator & Next 3 Moves

**Plan:** D15 (`docs-progress`) · **D-rows:** D15 · **Status:** In progress
**Blocked by:** 01
**Needs Rutvij:** No

## What to build
Update `CosAggregator.getSnapshot()` in `src/engine/aggregator.ts` to merge `progress.alerts` (drift warnings and blocked tickets) into `ProjectSnapshot.alerts` alongside collision and stale alerts, deduplicating by alert ID and capping per-kind noise if needed. Update `computeNextMoves()` in `src/engine/dedup.ts` so `Blocked` and `Drift` alerts can surface in "Your Next 3 Moves" after `Needs Me`, green PRs, and `Collision` alerts without crowding out higher-priority items.

## Requirements covered
- `FR-PROG-01`, `FR-COS-01`, `FR-COS-02`

## Acceptance criteria
- [ ] `ProjectSnapshot.alerts` includes `Drift` and `Blocked` alerts produced by `detectProjectProgress()`.
- [ ] `computeNextMoves()` preserves existing priority (`Needs Me` → green PRs → `Collision` → `Blocked`/`Drift`/`Stale`) and still returns at most 3 moves.
- [ ] Tests: unit tests in `tests/aggregator.test.ts` (or dedicated test) verify drift/blocked alerts flow through `getSnapshot()` and rank properly in `moves`.
