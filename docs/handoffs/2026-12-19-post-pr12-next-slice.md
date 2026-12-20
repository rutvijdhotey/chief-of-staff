Merge PR #12, rebuild `cos` on `main`, and verify live Claude CLI `statusLine` capture (or pick next slice) in `chief-of-staff`. Branch: `main` (after merging PR #12 from `fix/context-limits-dogfood`).

Read first: `python3 -I scripts/docs.py TRACKER 1 6`, `python3 -I scripts/docs.py D17`.
State: last commit `887b100` on `fix/context-limits-dogfood` (PR #12 open: https://github.com/rutvijdhotey/chief-of-staff/pull/12), next decision `D18`, next idea `F6`.

Do, in order:
1. Confirm PR #12 is merged into `main`, switch to `main`, `git pull`, and run `npm run build:server && npm run build:web` so `/opt/homebrew/bin/cos` runs the merged build.
2. Optionally run one Claude Code terminal CLI turn (not Claude Desktop, which does not invoke CLI `statusLine`) and confirm `~/.cos-dash/rate-limits.json` populates `5h`/`7d` `%` + reset timers in `cos watch` and `cos open`.
3. Pick the next slice or polish item (e.g. narrow-viewport top-bar wrapping in `web/styles.css` or next `docs/FUTURE-IDEAS.md` item).

End by running the handoff skill.
