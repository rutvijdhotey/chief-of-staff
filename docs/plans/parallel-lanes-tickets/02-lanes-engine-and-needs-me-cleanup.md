# 02: Harness-agnostic Workstream Lanes engine & NEEDS ME cleanup

**Design:** [2026-12-22-parallel-lanes-and-triage-design.md](../../specs/2026-12-22-parallel-lanes-and-triage-design.md) · **D-rows:** D18 · **Status:** To do
**Blocked by:** 01
**Needs Rutvij:** No

## What to build
Add `LaneStatus`, `LaneTrailItem`, and `WorkstreamLane` types to `src/types.ts` and `lanes` / `standaloneAgents` to `ProjectSnapshot`. Create `src/engine/lanes.ts` (`buildWorkstreamLanes`) to group Claude and Antigravity sessions by worktree/non-main branch/handoff chain, collapse nested handoffs into the latest active tip with trail & depth, mark superseded parent sessions, sort `live → waiting → idle`, keep lanes active within 24h or backed by an open worktree, and route ungrouped main-branch chats to `standaloneAgents`. Clean up `NEEDS ME` and `BURN` in `src/engine/dedup.ts`, `src/collectors/shared.ts`, and `src/engine/aggregator.ts`: remove `Thrash Escalation`, suppress superseded & >2h inactive transcript questions, and tighten `isQuestionText()`.

## Acceptance criteria
- [ ] `buildWorkstreamLanes` collapses nested handoff chains into 1 lane with accurate `tip`, `handoffCount`, `trail`, `status`, and `totalCostLabel`, and separates one-off main-branch chats into `standaloneAgents`.
- [ ] `Thrash Escalation` is no longer emitted by `DedupEngine.evaluate()`.
- [ ] Superseded parent sessions and sessions inactive >2h do not surface transcript-inferred items in `NEEDS ME`.
- [ ] `isQuestionText()` rejects status updates mentioning `"approve"` or markdown headings like `**What's in …?**` while still catching direct user questions.
- [ ] Tests: new `tests/engine/lanes.test.ts` and updated `tests/engine/dedup.test.ts` / `tests/engine/aggregator-alerts.test.ts` pass.
