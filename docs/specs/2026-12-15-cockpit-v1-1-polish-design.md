# Chief of Staff Dashboard v1.1 — Cockpit Polish Design

**Date:** 2026-12-15  
**Branch:** `feat/cockpit-v1-1-polish`  
**Status:** Approved

## Intent & Why

Daily dogfooding of `cos://` on Notebound surfaced nine concrete ergonomics and accuracy gaps:
1. Ticket progress only reflected the checked-out branch (`v2`), hiding active feature progress on local worktrees/branches.
2. `NEEDS ME` and `ACTIVE AGENTS` displayed raw session hashes (`agy-9fc224d0`) instead of a human-readable brief of what the chat is doing.
3. Antigravity conversations that read/edited even one file in another repo leaked into that repo's dashboard.
4. No way to filter by harness (Claude Code vs Antigravity) or feature/plan, or launch scoped side-by-side terminals.
5. No way to open the exact chat directly from the terminal dashboard.
6. `NEXT 3 MOVES` added vertical clutter without being used.
7. Terminal TUI was read-only — stale alerts and Needs Me items couldn't be navigated with arrow keys and cleared.
8. `PROGRESS` listed completed phases ahead of active work (and could hide active work past row 4).
9. No root `README.md` with a screenshot and architecture diagram for GitHub.
10. Progress needed **two** bars/pills when a repo has both Main mini-projects and Tooling & other: **Overall (all tickets)** + **Main mini-projects**.

## Approach

Extend the existing local daemon (`CosAggregator`, `DedupEngine`, `http.ts`), collectors (`antigravity.ts`, `claude.ts`, `tracker.ts`), Terminal TUI (`src/cli/tui*.ts`), and Browser Cockpit (`web/`) with zero new runtime dependencies:

- **Primary-repo attribution:** Count in-repo vs other-repo edits and reads in `parseAntigravityTranscript()`. Attribute a transcript to `repoPath` only when `repoPath` owns a strict majority (or tie-break via explicit `workspacePath` / first user mention) of edits (or reads if no edits), preventing cross-repo dogfooding leaks.
- **Brief-first labels:** Never surface raw `agy-<hash>` / `claude-<hash>` as primary UI labels when a conversation summary, latest focus, or cleaned first user request is available. Expose `deepLink` and `sessionId` on `AgentTask`.
- **Multi-branch/worktree ticket overlay + active-first sort + dual bars:** In `tracker.ts`, read the checked-out working tree as baseline, then inspect local git worktrees and local branches (`git worktree list --porcelain` / `git show <ref>:docs/plans/<folder>/README.md`) to overlay any plan that has strictly more progress (`done`, `in progress`, `in review`) than the baseline, annotating `sourceBranch`. Sort incomplete phases (`pct < 100`) above completed phases. Tag phases listed in `docs/plans/README.md`'s primary roadmap table as `group: 'main'` and others as `group: 'other'`, computing `mainProgress` alongside overall progress when both groups exist.
- **Persistent fingerprint-based alert dismissal:** Attach a stable `fingerprint` to every `AlertItem` (using `lastCommitIso` for stale-branch alerts so `52h → 53h` does not re-trigger dismissal). Store dismissed fingerprints in `DedupEngine`'s per-repo JSON cache (`~/.cos-dash/dedup-<hash>.json`) with atomic writes. Expose `POST /api/alerts/dismiss` and `POST /api/alerts/restore-all` behind existing loopback Host + Bearer token + Origin checks.
- **Interactive TUI + Browser parity:** Remove `NEXT 3 MOVES` from both UIs. Add `↑`/`↓` row selection in the TUI across `ALERTS`, `NEEDS ME`, and `ACTIVE AGENTS`, with `d`/`Backspace` to dismiss, `u` to restore alerts, `Enter` to open the chat (`claude --resume <id>` in a new macOS Terminal tab/window via safe AppleScript/argv passing with strict session-ID validation, or `open conversation://<id>` + OSC-8 links + clipboard fallback for Antigravity), and `[h]`/`[f]` + `--harness`/`--feature` filters. Mirror layout, dual progress pills, filters, and alert dismissal in `web/`.
- **Root `README.md`:** Add quickstart, CLI flags, keybindings, fresh cockpit screenshot, and a Mermaid architecture diagram verified with `render-check`.

## Non-Goals

- Changing the single-daemon architecture or adding remote/cloud sync.
- Adding agent pause/kill controls (remains parked in `F3`).
- Inferring ticket completion solely from commit messages when `README.md` was never updated on any branch.
