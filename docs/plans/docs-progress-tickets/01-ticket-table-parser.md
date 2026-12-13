# 01: Native `docs/plans/*-tickets/README.md` & roadmap parser + drift/blocked detector

**Plan:** D15 (`docs-progress`) · **D-rows:** D15, D7 · **Status:** Done (`cb396e8`)
**Blocked by:** None
**Needs Rutvij:** No

## What to build
Extend `PhaseProgress`, `ProjectProgress`, and `AlertItem` in `src/types.ts` (adding optional per-plan `state`, `tickets` array with `num`, `title`, `state`, `ref`, `ready`, `blockers`, plus `AlertItem['kind']` values `'Drift' | 'Blocked'`).
In `src/collectors/tracker.ts`, insert Priority-1 parsing of `docs/plans/*-tickets/README.md` (with optional `docs/plans/README.md` roadmap ordering) matching `scripts/docs.py`'s Markdown table schema (`Ticket`, `Status`, `Blocked by`, optional `Commit tag:`). Compute per-plan progress, state (`done`, `N in progress · M blocked`, `next: NN`, `waiting`), ticket `ready` flags, README-vs-ticket-file `**Status:**` drift, README-vs-`git log` `(tag-NN)` commit drift, and blocked ticket alerts. Enforce strict repo-path containment before reading any ticket file referenced by a Markdown link. Preserve the existing fallback chain (`docs/TRACKER.md` checkboxes → `docs/plans/*.md` → GitHub Milestones → `task.md` → git/PR fallback).

## Requirements covered
- `FR-PROG-01`, `FR-COS-02`, `NFR-LOC-01`, `NFR-PERF-01`, `NFR-SEC-02`, `NFR-RES-01`

## Acceptance criteria
- [x] Parses `docs/plans/*-tickets/README.md` tables and optional `docs/plans/README.md` roadmap ordering as Priority 1 in `detectProjectProgress()`.
- [x] Computes accurate per-plan `done`/`total`/`pct`/`state`, per-ticket `ready` flags (including range blockers like `1–3` / `1-3`), and overall totals.
- [x] Detects README-vs-ticket-file `**Status:**` drift and README-vs-`git log` `(tag-NN)` commit drift, emitting `Drift` alerts; emits `Blocked` alerts for tickets with `Blocked` status.
- [x] Preserves fallback chain when no valid `docs/plans/*-tickets/README.md` tables exist.
- [x] Failure cases: (1) malformed/empty tables or unknown statuses are skipped without crashing (`NFR-RES-01`); (2) path-traversal or symlink-escape ticket links (e.g. `../../etc/passwd`) are rejected and never read outside the repo root (`NFR-SEC-02`); (3) missing `git` or non-git directory degrades gracefully without failing progress parsing (`NFR-RES-01`); each covered by a test.
- [x] Tests: `tests/collectors/tracker.test.ts` covers all parser paths, drift modes, blocked alerts, fallback chain, and failure cases.
- [x] `security-reviewer` subagent run and findings fixed or reported.
- [x] Fresh `adversarial-reviewer` subagent run and findings fixed, rejected, or raised.
