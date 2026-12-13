Merge PR #1 (`fix/narrow-table-wrap` → `main`) for Chief of Staff Dashboard after Rutvij's review and pick the next feature/polish slice. Branch: `fix/narrow-table-wrap`.

Read first:
- `python3 -I scripts/docs.py TRACKER 1 5 6`
- `git log --oneline -5`

State: `feat/dogfood-polish` merged into `main` and pushed to private remote `rutvijdhotey/chief-of-staff`. PR #1 (`https://github.com/rutvijdhotey/chief-of-staff/pull/1`) is open on `fix/narrow-table-wrap` (42/42 tests passing, `tsc` + `vite build` clean, browser verified at 1280px & 790px with live PR #1 visible). Next decision `D14`, next idea `F6`.

Do, in order:
1. Once Rutvij merges PR #1 (or approves merging), pull `main` and rebuild (`tsc && vite build`) so `/opt/homebrew/bin/cos` serves the merged build.
2. Review `docs/FUTURE-IDEAS.md` (`F1`–`F5`) or new dogfood feedback with Rutvij to pick the next slice.

End by running the handoff skill.
