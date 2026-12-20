Debug and polish D17 Claude capacity limits (`5h`/`7d` %) and `ctx 100%` display in `chief-of-staff`. Branch: `fix/context-limits-dogfood`.

Read first: `python3 -I scripts/docs.py D17`, `src/collectors/limits.ts`, `src/cli/init.ts`, `src/cli/index.ts`, `src/engine/pricing.ts`, `src/engine/rework.ts`.
State: last commit `587e1df`, next decision `D18`, next idea `F6` (PR #11 merged; 0 open PRs).

Context from live dogfooding (`cos watch` on Notebound):
- `CAPACITY & LIMITS` shows raw rollups (`5h: 208.5M ($52.72)`, `7d: 1089.5M ($386.76)`) instead of `% left` + reset timer because `~/.cos-dash/rate-limits.json` has not received a Claude `statusLine` tick yet (either `cos init` wasn't run/restarted or Claude hit its limit before a turn fired `statusLine`).
- All 4 active Claude sessions show `ctx 100%` — likely 1M-context Claude sessions whose JSONL `model` lacks `[1m]` and defaulted to `200k` before `statusLine` reported `context_window_size`.

Do, in order:
1. Check `~/.claude/settings.json` and `~/.cos-dash/rate-limits.json` to verify `cos init` / `cos statusline` capture; check if Claude writes rate-limit/quota state anywhere else locally when at 0% left.
2. Fix 1M context window inference when `contextTokens > 200_000` (avoid clamping 1M sessions to `100%`).
3. Verify in live `cos watch` + `cos open`, run tests, and open PR.

End by running the handoff skill.
