# 04: Idempotent /cos Claude Code slash command in cos init

**Plan:** `FR-CLI-01` (`docs/REQUIREMENTS.md`) · **D-rows:** D10, D11 · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
- Add `installClaudeSlashCommand(commandPath, cosBin)` in `src/cli/init.ts` that idempotently writes `~/.claude/commands/cos.md` (atomic write, `0600` or existing mode, `SAFE_BIN_RE` validated) instructing Claude Code to run `cos brief` or call the `cos_get_brief` MCP tool and optionally `cos open`.
- Invoke `installClaudeSlashCommand` from `cos init` in `src/cli/index.ts` and report the installed path.

## Acceptance criteria
- [ ] `cos init` creates/updates `~/.claude/commands/cos.md` idempotently without clobbering unrelated files.
- [ ] Unsafe `cosBin` values are rejected by `SAFE_BIN_RE`.
- [ ] Tests: `tests/cli/init.test.ts` covers creation, idempotency, and unsafe-binary rejection.
- [ ] `security-reviewer` subagent run on the final branch diff.
