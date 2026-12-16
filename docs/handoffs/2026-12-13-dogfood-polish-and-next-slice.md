Pick and build the next slice for Chief of Staff Dashboard (or address any new dogfooding feedback from Notebound/Claude Code). Branch: `main` (create a feature branch before coding).

Read first:
- `python3 -I scripts/docs.py TRACKER 1 5 6`
- `docs/FUTURE-IDEAS.md`
- `python3 -I scripts/docs.py D14 D15`

State: `main` at `69503bf` (+1 local handoff/tracker commit); PRs #3–#6 all merged, 0 open PRs, 79/79 tests passing, `tsc` + `vite build` clean, `/opt/homebrew/bin/cos` live on `main` (daemon pid `69591`). Next decision `D16`, next idea `F6`.

Do, in order:
1. Ask Rutvij for any new dogfooding feedback from using `cos watch` / `cos open` / `/cos` in Notebound + Claude Code.
2. Pick the next slice from `docs/FUTURE-IDEAS.md` (`F1`–`F5`, e.g. `F4` cross-project portfolio view, or weekly Claude quota bar as `F6`), record any architecture decision (`decision-row`), draft tickets (`to-tickets`), and build via TDD on a feature branch.

Skills/Agents: `decision-row`, `to-tickets`, `test-driven-development`, `render-check`, `security-reviewer`, `adversarial-reviewer`.
End by running the handoff skill.
