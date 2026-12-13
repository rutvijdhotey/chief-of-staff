Merge Chief of Staff Dashboard v1 (`build/cos-v1` -> `main`), decide D13 (multi-repo registration), and dogfood `cos init` + `cos open`. Branch: `build/cos-v1`.

Read first:
- `python3 -I scripts/docs.py TRACKER 1 3 5 6`
- `git log --oneline main..build/cos-v1`

State: last commit on `build/cos-v1` (see `git rev-parse --short HEAD`), next decision D13, next idea F6. All Tasks 1–8 + security/adversarial TDD fixes complete (29/29 tests passing, `tsc` + `vite build` green, Variant C browser-verified). No git remote configured yet.

Do, in order:
1. Confirm merge of `build/cos-v1` into `main` (and optional GitHub remote setup).
2. Decide D13: register extra repos via authenticated `POST /api/projects` + `~/.cos-dash/projects.json` (recommended) vs repeatable `--repo` flags on `cos start`. Record with `decision-row`.
3. Optionally implement D13 + deferred minors (`ghMilestones` wiring, Antigravity brain dir watcher, shared collector helpers).
4. Dogfood `cos init` and `cos open` on an active repo.

Skills/Agents: `decision-row`, `to-tickets`, `security-reviewer`, `browser`.
End by running the handoff skill.
