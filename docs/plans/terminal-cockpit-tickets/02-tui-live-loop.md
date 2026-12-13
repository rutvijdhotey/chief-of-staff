# 02: Live daemon SSE client, alt-screen loop & CLI wiring

**Plan:** `D14` (`feat/terminal-cockpit`) · **D-rows:** D2, D3, D12, D13, D14 · **Status:** To do
**Blocked by:** 01
**Needs Rutvij:** No

## What to build
Create `src/cli/tui.ts` and wire `cos watch` / `cos tui` in `src/cli/index.ts`:
- Extract a shared `ensureDaemonAndRegister(repoPath)` helper in `src/cli/index.ts` reused by both `cos open` and `cos watch`/`cos tui` so both share D13 daemon startup + authenticated `POST /api/projects` registration and D12 loopback/bearer-token validation.
- Build `src/cli/tui.ts` with:
  - Fetch initial `GET /api/projects` and `GET /api/snapshot?repo=...` using the daemon bearer token, plus live `GET /api/events?repo=...` SSE stream parser (`event: snapshot` / `data: ...`) with automatic reconnect backoff when the stream drops.
  - Alt-screen buffer (`\x1b[?1049h` / `\x1b[?1049l`), cursor hide/show, raw-mode stdin handling, and guaranteed terminal restore on `q`, `Ctrl+C`, `SIGINT`, `SIGTERM`, or uncaught error.
  - `SIGWINCH` resize handler triggering immediate re-render at the new `stdout.columns` / `stdout.rows`.
  - Read-only keybindings: `p` cycle registered projects (re-subscribing SSE to the new repo), `o` open interactive browser cockpit (`http://127.0.0.1:<port>/?repo=...`) for the active project, `r` force snapshot refresh, `q` / `Ctrl+C` quit.
  - Non-TTY fallback: when `!process.stdout.isTTY`, fetch one snapshot, print a single rendered frame (`noColor` when `NO_COLOR` is set), and exit `0` without entering alt-screen or raw mode.
- Wire `cos watch` and `cos tui` (alias) in `src/cli/index.ts` and update usage text.

## Acceptance criteria
- [ ] `cos watch` and `cos tui` launch the read-only live terminal cockpit connected to the local daemon (auto-starting and registering `repoPath` per D13).
- [ ] Keys `p`, `o`, `r`, `q` / `Ctrl+C` work cleanly; terminal alt-screen and cursor are always restored on exit or error.
- [ ] Non-TTY stdout renders one clean frame and exits `0` without ANSI alt-screen sequences.
- [ ] Tests: `tests/cli/tui.test.ts` passes covering SSE chunked/partial frame parsing, malformed JSON resilience, project cycling, key dispatch, non-TTY one-shot rendering, and guaranteed terminal cleanup on exit.
- [ ] Failure cases: daemon unreachable/disconnects mid-session (shows reconnecting banner in header and retries with backoff, never crashes); malformed/truncated SSE `data:` line (skipped cleanly); non-TTY pipe (single frame + exit 0); invalid/non-loopback daemon state in `daemon.json` (rejected per D12).
- [ ] `security-reviewer` subagent run and findings fixed or reported (touches daemon bearer-token client, `daemon.json` validation, and terminal escape handling).
- [ ] Fresh `adversarial-reviewer` subagent run and findings fixed, rejected, or raised.
