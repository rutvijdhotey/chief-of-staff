# 01: Multi-repo registry + POST/DELETE /api/projects + cos open auto-register

**Plan:** D13 (`docs/ARCHITECTURE.md` §1) · **D-rows:** D2, D12, D13 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
- Add atomic `~/.cos-dash/projects.json` (`0600`) persistence (`loadRegisteredProjects`, `saveRegisteredProjects`, `resolveCanonicalDir`) with realpath canonicalization, deduplication, and existing-directory validation.
- Add `CosAggregator.registerProject(repoPath)` and `CosAggregator.unregisterProject(repoPath)` in `src/engine/aggregator.ts` (persisting via an optional `projectsFile` path).
- Add authenticated `POST /api/projects` and `DELETE /api/projects` in `src/server/http.ts` guarded by per-run bearer token + same-origin `Origin` check + loopback `Host` check.
- Update `cos start` in `src/cli/index.ts` to load persisted projects merged with `--repo`, and `cos open` to register `repoPath` with a live daemon via `POST /api/projects` and open `http://127.0.0.1:<port>/?repo=<encoded>`.
- Update `web/main.ts` to honor `?repo=` on initial load when present in `projects`.

## Acceptance criteria
- [ ] `POST /api/projects` registers a valid directory (canonical realpath), persists to `projects.json` (`0600`), and returns `{ ok: true, repoPath, projects }`.
- [ ] `DELETE /api/projects` unregisters a repo path (refusing to remove the last remaining project or handling empty cleanly) and updates `projects.json`.
- [ ] `cos start` restores persisted projects (filtering out deleted directories) and merges the initial `--repo`.
- [ ] `cos open` registers the current repo with an already-running daemon without restarting it and opens `/?repo=<encoded>`.
- [ ] `web/main.ts` selects the `?repo=` query parameter on load if it is in the project list.
- [ ] Tests: `tests/server/http.test.ts` + registry unit tests pass (`pnpm test`).
- [ ] Failure cases:
  - Missing/invalid bearer token or cross-origin `Origin` on `POST`/`DELETE /api/projects` -> 401/403, no state change.
  - Non-existent path or regular file (not directory) on `POST /api/projects` -> 400, no state change.
  - Corrupt or missing `projects.json` -> recovers cleanly to `[]` without crashing daemon startup.
  - Atomic temp-file write (`0600` + rename) prevents partial `projects.json` on mid-write crash.
- [ ] `security-reviewer` subagent run and findings fixed or reported.
- [ ] Fresh `adversarial-reviewer` subagent run and findings fixed, rejected, or raised.
