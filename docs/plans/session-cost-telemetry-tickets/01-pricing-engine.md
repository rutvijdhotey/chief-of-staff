# 01: Local model-aware pricing engine & optional override

**Plan:** D16 · **D-rows:** D16 (amends D8) · **Status:** To do
**Blocked by:** None
**Needs Rutvij:** No

## What to build
Create `src/engine/pricing.ts` implementing per-turn bucketed API-equivalent pricing (`input`, `output`, `cacheRead`, `cacheWrite` per 1M tokens) matched by model prefix (Claude Opus/Sonnet/Haiku 4.5–5.5, Gemini 2.5/3.x/4 tiers) with per-tool fallbacks (`estimated: true` when falling back or matching an internal/preview tier) and an optional local override file at `~/.cos-dash/pricing.json` (zero network calls, defensive JSON validation).

## Acceptance criteria
- [ ] `src/engine/pricing.ts` exports `resolveModelRate`, `computeTurnCost`, `formatCostUsd`, and `loadPricingOverrides`
- [ ] Exact published model prefixes resolve with `estimated: false`; unknown/internal models resolve via per-tool fallback or tier estimate with `estimated: true`
- [ ] `~/.cos-dash/pricing.json` overrides are validated defensively (finite non-negative numbers only; malformed/missing file degrades cleanly without throwing)
- [ ] Tests: `tests/engine/pricing.test.ts` passes covering prefix matching, cache read/write math, fallback flagging, and malformed/valid override files
