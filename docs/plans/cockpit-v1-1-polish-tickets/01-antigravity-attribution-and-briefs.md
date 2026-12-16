# 01: Accurate Antigravity repo attribution & human-readable chat briefs

**Plan:** [Cockpit v1.1 Polish Design](../../specs/2026-12-15-cockpit-v1-1-polish-design.md) · **D-rows:** D11, D14 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
- Fix `parseAntigravityTranscript()` in `src/collectors/antigravity.ts` to count in-repo vs other-repo edits and reads and attribute a conversation to `repoPath` only when `repoPath` is the primary repo (strict majority of edits, or majority of reads when no edits occurred, falling back to first-user-input match only when no file paths were touched).
- Improve chat brief extraction in `src/collectors/antigravity.ts` and `src/collectors/claude.ts` (strip leading slash commands/XML tags/markdown boilerplate, prefer `latestFocus` / `meta.summary` / cleaned first user prompt) and ensure `AgentTask` in `src/types.ts` & `src/engine/rework.ts` carries `deepLink` and `sessionId` so UIs never have to fall back to raw hashes like `agy-9fc224d0`.

## Acceptance criteria
- [ ] A conversation that edits 5 files in `chief-of-staff` and reads/edits 1 file in `notebound-v2` is attributed to `chief-of-staff` and NOT `notebound-v2`.
- [ ] `NeedsMeItem.sessionSummary` and `AgentTask.summary` produce clean human-readable briefs without raw `agy-<hash>` / `claude-<hash>` IDs whenever user prompt, focus, or metadata exists.
- [ ] `AgentTask` exposes `deepLink` (for Antigravity) and `id` (session ID) for direct chat opening.
- [ ] Tests: `tests/collectors/antigravity.test.ts`, `tests/collectors/claude.test.ts`, `tests/engine/rework.test.ts` pass with new coverage.
