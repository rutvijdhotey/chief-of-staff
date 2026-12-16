# 02: Multi-branch/worktree ticket overlay, active-first phase sort & dual progress bars

**Plan:** [Cockpit v1.1 Polish Design](../../specs/2026-12-15-cockpit-v1-1-polish-design.md) · **D-rows:** D15 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
- Extend `src/types.ts` (`PhaseProgress.group`, `PhaseProgress.sourceBranch`, `ProjectProgress.mainProgress`) and `src/collectors/tracker.ts`:
  1. Distinguish `group: 'main'` (plans listed in `docs/plans/README.md`'s primary roadmap table) vs `group: 'other'` (additional `*-tickets` folders). When both groups exist, populate `mainProgress: { overallPct, ticketsDone, ticketsTotal }`.
  2. Overlay newer ticket-table progress from active local git worktrees and local branches (`git worktree list --porcelain` and local branch refs via `git show <ref>:docs/plans/<folder>/README.md`), adopting a branch's table for a plan when it shows strictly more ticket progress (more `done`, or equal `done` and more `in progress`/`in review`) and recording `sourceBranch`.
  3. Sort `phases` so incomplete/active phases (`pct < 100`) appear first (preserving roadmap order within each group), followed by completed phases (`pct === 100`).

## Acceptance criteria
- [ ] Ticket progress on an unmerged local feature branch or git worktree overlays the checked-out baseline and sets `sourceBranch` on that phase.
- [ ] Incomplete phases sort ahead of completed phases; `current` marks the first incomplete phase.
- [ ] Repos with both Main roadmap plans and Tooling & other plans populate `progress.mainProgress`; repos with only one group leave `mainProgress` undefined.
- [ ] Safe git invocations (`execFile` with `--no-pager`, `--no-optional-locks`, strict ref validation, timeouts, graceful fallback if not a git repo).
- [ ] Tests: `tests/collectors/tracker.test.ts` covers worktree/branch overlay, active-first sorting, and dual Overall + Main progress counts.
