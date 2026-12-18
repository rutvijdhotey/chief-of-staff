# 02: Per-turn bucketed usage & session-first / true-24h telemetry

**Plan:** D16 · **D-rows:** D16 (amends D8) · **Status:** To do
**Blocked by:** 01
**Needs Rutvij:** No

## What to build
Extend `RawSession`, `AgentTask`, `ThrashCallout`, and `EfficiencyTelemetry` in `src/types.ts` to carry per-turn usage buckets (`model`, `timestampMs`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `rework`) and computed per-session cost (`costUsd`, `costLabel`, `costEstimated`, `tokenBreakdown`, `primaryModel`) plus `reworkUsd` on `ThrashCallout`. Update `src/collectors/claude.ts` and `src/collectors/antigravity.ts` to extract per-turn model and bucketed tokens. Update `src/engine/rework.ts` and `src/engine/aggregator.ts` so every `AgentTask` carries its full-lifetime session cost, thrash callouts carry rework `$`, and `spend24h` / `tokens24h` / `claudeSpend` / `agySpend` filter strictly by per-turn timestamp (`>= now - 24h`) instead of whole-session `updatedAt`.

## Acceptance criteria
- [ ] Claude and Antigravity collectors preserve per-turn `model`, `timestampMs`, and `input`/`output`/`cacheRead`/`cacheWrite` token counts (while remaining defensive on malformed lines per `NFR-SEC-02`)
- [ ] `buildAgentTasks` attaches full-lifetime per-session `costUsd`, `costLabel` (`$X.XX` or `~$X.XX`), `costEstimated`, `primaryModel`, and `tokenBreakdown` to every `AgentTask`
- [ ] `computeEfficiency` computes `spend24h` and `tokens24h` strictly from turns within the last 24h (a 3-day-old session with 1 turn today only counts today's turn in 24h spend, while its `AgentTask` still shows full session lifetime cost)
- [ ] `ThrashCallout` includes `reworkUsd` and formatted `$` wasted in `detail`
- [ ] Tests: `tests/collectors/claude.test.ts`, `tests/collectors/antigravity.test.ts`, and `tests/engine/rework.test.ts` pass (including multi-day session bleed regression test)
