# 03: Persistent fingerprint-based alert dismissal API

**Plan:** [Cockpit v1.1 Polish Design](../../specs/2026-12-15-cockpit-v1-1-polish-design.md) · **D-rows:** D4, D13 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
- Add optional `fingerprint?: string` to `AlertItem` in `src/types.ts`, populated by `detectStaleWork` (using `lastCommitIso` for stale-branch alerts so `52h → 53h` keeps the same fingerprint), `detectCollisions`, and `tracker.ts` alerts (`id + detail`).
- Extend `DedupEngine` in `src/engine/dedup.ts` to persist `dismissedAlerts: Record<string, string>` (alert ID -> dismissed fingerprint) in `~/.cos-dash/dedup-<hash>.json`, filter dismissed alerts in `CosAggregator.getSnapshot()`, and expose `dismissAlert(id, fingerprint)` and `restoreAllAlerts()`.
- Add `POST /api/alerts/dismiss` and `POST /api/alerts/restore-all` to `src/server/http.ts` behind `checkMutationAuth`, broadcasting updated SSE snapshots.

## Acceptance criteria
- [ ] Dismissing an alert removes it from subsequent snapshots and persists across daemon restarts.
- [ ] A stale-branch alert stays dismissed as hours tick up (`52h → 53h`), and automatically reappears if `lastCommitIso` changes and becomes stale again (or if a blocked/drift alert's detail changes).
- [ ] `POST /api/alerts/restore-all` clears dismissed alerts for the repo and broadcasts an updated snapshot.
- [ ] Failure cases: atomic temp-file + rename write on crash mid-write; corrupt/missing cache JSON degrades cleanly to empty dismissed map; unauthorized / cross-origin / unregistered-repo requests return 401/403/400.
- [ ] Tests: `tests/engine/dedup.test.ts`, `tests/engine/aggregator-alerts.test.ts`, `tests/server/http.test.ts` pass.
- [ ] `security-reviewer` subagent run and findings fixed or reported.
- [ ] Fresh `adversarial-reviewer` subagent run and findings fixed, rejected, or raised.
