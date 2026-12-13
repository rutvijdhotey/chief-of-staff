Merge `feat/dogfood-polish` into `main` and optionally configure a private GitHub remote for Chief of Staff Dashboard. Branch: `feat/dogfood-polish`.

Read first:
- `python3 -I scripts/docs.py TRACKER 1 5 6`
- `git log --oneline -6`

State: `feat/dogfood-polish` has Tickets 01–03 done (42/42 tests passing, `tsc` + `vite build` clean, `security-reviewer` + `adversarial-reviewer` findings fixed, live browser verified at `http://127.0.0.1:4848`). Next decision `D14`, next idea `F6`. No git remote configured yet.

Do, in order:
1. With Rutvij's approval, merge `feat/dogfood-polish` into `main` and rebuild (`tsc && vite build`) so `/opt/homebrew/bin/cos` serves the merged build.
2. Optionally create a private GitHub remote (`gh repo create`) to verify live 24h PR Command & `ghMilestones`.
3. Optionally tighten Active Agents table word-wrap (`web/styles.css`) for narrow (~790px) viewports.

Skills/Agents: `browser`.
End by running the handoff skill.
