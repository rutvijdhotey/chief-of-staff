# 01: Enrich Antigravity transcript parser for real JSONL schema

**Plan:** [Post-Dogfood Polish Handoff](../../handoffs/2026-12-12-dogfood-polish-and-remote.md) · **D-rows:** None · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
Update `src/collectors/antigravity.ts` so `parseAntigravityTranscript` supports real Antigravity `transcript.jsonl` entries alongside the existing legacy schema:
- Parse `created_at` timestamps and top-level `input_tokens` / `output_tokens` / `cache_read_tokens` fields.
- Parse `type === "USER_INPUT"` (or `source === "USER_EXPLICIT"`) `content`, stripping `<USER_REQUEST>...</USER_REQUEST>` wrappers to derive a clean conversation title/summary and ticket ID.
- Parse `type === "PLANNER_RESPONSE"` `tool_calls` arrays (unquoting JSON-encoded string values in `args`) to collect active edited files, work type (`inferWorkType`), `update_focus` live summaries, and `update_steps` progress percentages.
- Detect `status === "ERROR"` for failed tool runs / rework tokens.

## Acceptance criteria
- [ ] Real Antigravity `transcript.jsonl` entries populate meaningful `summary`, `ticket`, `editedFiles`, `workType`, `progressPct`, `totalTokens`, and `updatedAt` instead of generic `GENERAL Antigravity <id>`.
- [ ] Legacy `{ role, text, toolCall, timestamp }` transcript format remains backward-compatible.
- [ ] Malformed JSON, truncated lines, or non-JSON string args do not throw and increment `parseWarnings` cleanly.
- [ ] Tests: `tests/collectors/antigravity.test.ts` covers real schema, `<USER_REQUEST>` stripping, `tool_calls` unquoting, `update_focus`/`update_steps`, and legacy compatibility; full `pnpm test` passes.
- [ ] `security-reviewer` subagent run and findings fixed or reported.
- [ ] Fresh `adversarial-reviewer` subagent run and findings fixed, rejected, or raised.
