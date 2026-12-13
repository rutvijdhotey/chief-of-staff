Review & merge PR #2 (`feat/terminal-cockpit` → `main`) for the read-only live terminal cockpit (`cos watch` / `cos tui`, D14) and iterate from Rutvij's side-by-side dogfooding against `cos open`. Branch: `feat/terminal-cockpit`.

Read first:
- `python3 -I scripts/docs.py TRACKER 1 5 6`
- `python3 -I scripts/docs.py D14`
- `git log --oneline -5`

State: PR #1 merged into `main` (`05d4007`). PR #2 (`https://github.com/rutvijdhotey/chief-of-staff/pull/2`) is open on `feat/terminal-cockpit` (58/58 tests passing, `tsc` + `vite build` clean, `security-reviewer` + `adversarial-reviewer` findings all fixed, live PTY `cos watch` verified). Next decision `D15`, next idea `F6`.

Do, in order:
1. Gather Rutvij's dogfooding feedback from running `cos watch` vs `cos open` (polish any terminal layout/UX tweaks on `feat/terminal-cockpit` if requested).
2. Once Rutvij merges PR #2 (or approves merging), pull `main` and rebuild (`./node_modules/.bin/tsc -p tsconfig.json && ./node_modules/.bin/vite build`) so `/opt/homebrew/bin/cos` serves the merged build.
3. Pick the next slice from `docs/FUTURE-IDEAS.md` (`F1`–`F5`) or new dogfood feedback.

End by running the handoff skill.
