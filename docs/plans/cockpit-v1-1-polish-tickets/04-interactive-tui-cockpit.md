# 04: Interactive Terminal TUI: filters, arrow nav, dismiss, open chat & layout polish

**Plan:** [Cockpit v1.1 Polish Design](../../specs/2026-12-15-cockpit-v1-1-polish-design.md) · **D-rows:** D14, D15 · **Status:** To do
**Blocked by:** 01, 02, 03
**Needs Rutvij:** No

## What to build
- Update `src/cli/tui-render.ts`:
  - Remove `NEXT 3 MOVES` section.
  - Render Overall progress bar + Main mini-projects sub-bar (when `mainProgress` is present), show active/incomplete phases at top (with optional `(branch)` tag) and completed phases below, without truncating active phases behind completed ones.
  - Hide raw chat hashes (`agy-...` / `claude-...`) in `NEEDS ME` and `ACTIVE AGENTS`, displaying clean chat briefs.
  - Render selection cursor (`▸`) across selectable rows in `ALERTS`, `NEEDS ME`, and `ACTIVE AGENTS`, OSC-8 links where supported, active harness/feature filter badges in header, and updated interactive footer keybindings.
- Update `src/cli/tui.ts` and `src/cli/index.ts`:
  - Add `--harness <all|claude|agy>` and `--feature <name>` CLI flags and in-TUI `[h]` / `[f]` filter cycling.
  - Handle `↑`/`↓` (and `j`/`k`) navigation, `d`/`Backspace` to dismiss selected Alert or Needs Me item via daemon API, `u` to restore dismissed alerts, and `Enter` to open the selected chat:
    - Claude Code: open a new macOS Terminal window/tab running `claude --resume <id>` in `repoPath` (strictly validated session ID + safe argv/AppleScript escaping, zero shell injection).
    - Antigravity: open `conversation://<id>` via `open` (with `pbcopy` clipboard fallback and status toast).

## Acceptance criteria
- [ ] `NEXT 3 MOVES` is removed; dual Overall + Main bars render when `mainProgress` exists; active phases appear first.
- [ ] Raw session hashes are hidden in `NEEDS ME` and `ACTIVE AGENTS` when a brief exists.
- [ ] `↑`/`↓`, `d`/`Backspace`, `u`, `Enter`, `h`, `f` work cleanly without crashing or leaking terminal state on exit.
- [ ] `--harness` and `--feature` flags scope the TUI cleanly for side-by-side terminal workflows.
- [ ] Failure cases: invalid session IDs or unsafe repo paths are rejected before invoking `osascript`/`open`; daemon API errors on dismiss/restore surface a non-fatal status banner; empty lists clamp selection safely.
- [ ] Tests: `tests/cli/tui-render.test.ts` and `tests/cli/tui.test.ts` pass with full coverage.
- [ ] `security-reviewer` subagent run and findings fixed or reported.
- [ ] Fresh `adversarial-reviewer` subagent run and findings fixed, rejected, or raised.
