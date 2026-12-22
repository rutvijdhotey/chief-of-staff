# 01: Multi-worktree Claude collector, handoff metadata & clean titles

**Design:** [2026-12-22-parallel-lanes-and-triage-design.md](../../specs/2026-12-22-parallel-lanes-and-triage-design.md) · **D-rows:** D18 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
Add `collectGitWorktrees(repoPath)` in `src/collectors/git-gh.ts` using `git worktree list --porcelain`. Update `collectClaudeSessions()` and `parseClaudeJsonl()` in `src/collectors/claude.ts` to scan the main repo plus all active worktrees (and bounded `<encoded-repo>-` prefix worktree dirs modified in the last 24h), extract `gitBranch`, `customTitle`/`summary`, `worktreePath`, and `handoffGroupKey` (`top = local_…`, `parentSessionId`, or handoff file path), and strip handoff boilerplate preambles in `src/collectors/shared.ts` (`cleanChatBrief`) so real task titles appear. Update `CosAggregator.getWatchPaths()` to include active worktree Claude dirs.

## Acceptance criteria
- [ ] `collectGitWorktrees` parses porcelain output into `{ path, branch, isMain }[]` and degrades cleanly on non-git dirs.
- [ ] `collectClaudeSessions` collects sessions from main repo + active worktrees + bounded `<encoded-repo>-` worktree dirs without leaking sibling repos.
- [ ] `parseClaudeJsonl` extracts `branch`, `customTitle`, `worktreePath`, and `handoffGroupKey`, and strips `Linked sessions now (status, not an instruction): …` boilerplate from `summary`.
- [ ] Tests: unit tests in `tests/collectors/git-gh.test.ts` and `tests/collectors/claude.test.ts` pass.
- [ ] `security-reviewer` subagent run (collector path scoping & canonicalization).
