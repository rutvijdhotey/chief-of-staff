Polish Chief of Staff Dashboard after live dogfooding and optionally configure a GitHub remote. Branch: `main`.

Read first:
- `python3 -I scripts/docs.py TRACKER 1 5 6`
- `git log --oneline -8`

State: `main` has v1 + D13 + minors merged (37/37 tests, `cos` linked at `/opt/homebrew/bin/cos`, `cos init` installed, live dogfood verified in browser with `chief-of-staff` + `Harness`). Next decision `D14`, next idea `F6`. No git remote configured yet.

Do, in order:
1. On a feature branch (`feat/dogfood-polish`), implement 3 dogfood polish items (use `to-tickets` if non-trivial):
   - Sync `?repo=` in browser URL via `history.replaceState` when switching projects (`web/main.ts`).
   - Enrich Antigravity session titles/work-type/progress (`src/collectors/antigravity.ts`) so Active Agents show real conversation titles & active files instead of generic `GENERAL Antigravity <id>`.
   - Compact empty docked reply pane height (`web/styles.css`) so Active Agents rows aren't clipped.
2. Verify with tests, `tsc` + `vite build`, and live `browser` check on `http://127.0.0.1:4848`.
3. Optionally create a private GitHub remote (`gh repo create`) and verify live 24h PRs + `ghMilestones`.

Skills/Agents: `to-tickets`, `browser`, `security-reviewer`.
End by running the handoff skill.
