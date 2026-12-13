Merge PR #3 (D15 native `docs.py` ticket-table progress & drift/blocked alerts), dogfood `cos watch` vs `cos open`, and pick the next slice for Chief of Staff Dashboard. Branch: `feat/docs-progress` (PR #3 → `main`).

Read first:
- `python3 -I scripts/docs.py TRACKER 1 5 6`
- `python3 -I scripts/docs.py D14 D15`
- `docs/FUTURE-IDEAS.md`

State: PR #3 (`https://github.com/rutvijdhotey/chief-of-staff/pull/3`) open on `feat/docs-progress` (70/70 tests passing, `tsc` + `vite build` clean, security + adversarial reviews fixed, browser + live `cos watch` verified). Next decision `D16`, next idea `F6`.

Do, in order:
1. Confirm PR #3 is merged into `main`, switch to `main`, pull, and rebuild (`tsc && vite build`) + restart `cos` daemon so `/opt/homebrew/bin/cos` runs D15.
2. Review Rutvij's dogfooding feedback on `cos watch` vs `cos open` (including the new Project Altitude ticket view) and polish any requested tweaks.
3. Pick the next slice from `docs/FUTURE-IDEAS.md` (`F1`–`F5`) or new feedback, draft tickets (`to-tickets`), and build on a feature branch.

End by running the handoff skill.
