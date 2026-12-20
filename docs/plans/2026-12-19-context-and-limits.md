# Chat Context & Session/Weekly Limits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show per-chat context occupancy on every Active Agents row and account-wide 5-hour session + 7-day weekly capacity/limits in `cos open`, `cos watch`, and `cos brief`.

**Architecture:** Extend `src/engine/pricing.ts` and `src/engine/rework.ts` to compute latest-turn context occupancy against model context windows; add `src/collectors/limits.ts` plus a non-destructive `cos statusline` capture hook in `src/cli/init.ts`/`src/cli/index.ts` for exact Claude 5h/7d percentages and reset timers, paired with bounded 30s-cached account-wide 5h/7d local transcript rollups and optional `~/.cos-dash/limits.json` targets; surface the telemetry across `web/render.ts`, `web/styles.css`, and `src/cli/tui-render.ts`.

**Tech Stack:** TypeScript (ESM), Node.js built-ins (`node:fs/promises`, `node:os`, `node:path`, `node:child_process`), Vitest. Zero new runtime dependencies.

**Spec:** [docs/specs/2026-12-19-context-and-limits-design.md](../specs/2026-12-19-context-and-limits-design.md)

## Global Constraints

- Local-first and zero network calls (NFR-LOC-01, D16).
- Zero new runtime dependencies.
- Never invent fake quota percentages: show `usedPct` / `remainingPct` only from official Claude `statusLine` data or explicit `~/.cos-dash/limits.json` budgets; otherwise show raw 5h/7d token + API-equiv USD rollups.
- Context warning thresholds: amber `>= 70%`, red `>= 85%`. Limit warning thresholds: amber `>= 75%`, red `>= 90%`.
- Atomic `0o600` file writes in `~/.cos-dash/`, strict prototype-pollution guards (`__proto__`, `constructor`, `prototype`), bounded stdin reads (64 KB max), and safe HTML/ANSI escaping.
- `cos init` must never overwrite or break an existing user `statusLine` command in `~/.claude/settings.json`.

## Review Focus

- **Stale `resets_at` timestamp in `~/.cos-dash/rate-limits.json`**: If Claude hasn't run a turn since the 5h or 7d window reset (`resets_at <= now`), mark the window `stale: true` and show `resetting` rather than displaying an old high percentage as current.
- **Malformed, truncated, or oversized (>64 KB) stdin to `cos statusline`**: Must fail open (exit 0 without throwing or corrupting existing `rate-limits.json`) so Claude Code's status bar never breaks.
- **Pre-existing user `statusLine` in `~/.claude/settings.json` + repeated `cos init` runs**: Running `cos init` once wraps the existing command with `--chain`; running `cos init` a second time must be idempotent and never double-wrap.
- **Missing or zero-token turns on a session**: Sessions with no turns or zero input/cache tokens must produce `contextTokens: undefined`, `contextPct: undefined`, and render `—` cleanly (no `NaN%` or `0/200k` noise).
- **1M-context Claude models (`[1m]` / `-1m` suffix or `statusLine` `context_window_size`)**: Must resolve to `1_000_000` instead of `200_000` so a 250k-token 1M chat shows `25%` rather than clamping to `100%`.

---

### Task 1: Context Window Resolution & Per-Chat Context Telemetry

**Files:**
- Modify: `src/types.ts`
- Modify: `src/engine/pricing.ts`
- Modify: `src/engine/rework.ts`
- Test: `tests/engine/pricing.test.ts`
- Test: `tests/engine/rework.test.ts`

**Interfaces:**
- Produces in `src/types.ts`:
  - `AgentTask` additions: `contextTokens?: number`, `contextWindow?: number`, `contextPct?: number`, `contextLabel?: string`
  - `LimitWindow`: `{ usedPct?: number; remainingPct?: number; resetsAt?: string; resetLabel?: string; tokens: number; usd: number; usdEstimated: boolean; label: string; stale?: boolean }`
  - `HarnessCapacity`: `{ source: 'statusline' | 'local-budget' | 'rollup'; session5h: LimitWindow; weekly7d: LimitWindow; updatedAt?: string }`
  - `CapacityTelemetry`: `{ claude: HarnessCapacity; agy: HarnessCapacity }`
  - `ProjectSnapshot` addition: `capacity?: CapacityTelemetry`
- Produces in `src/engine/pricing.ts`:
  - `ModelRate` addition: `contextWindow?: number`
  - `resolveContextWindow(model: string | undefined, tool: ToolKind, overrides?: PricingOverrides, explicitWindow?: number): number`
- Produces in `src/engine/rework.ts`:
  - `computeSessionContext(session: RawSession, overrides?: PricingOverrides, explicitWindow?: number): { contextTokens?: number; contextWindow?: number; contextPct?: number; contextLabel?: string }`
  - `buildAgentTasks(sessions, collidingFiles, collidingSessionIds?, overrides?, sessionContextWindows?: Record<string, number>): AgentTask[]`

- [ ] **Step 1: Write failing tests for context window resolution and session context computation**

In `tests/engine/pricing.test.ts`:
```ts
it('resolves model context windows including 1m suffix, overrides, and explicit window', () => {
  expect(resolveContextWindow('claude-sonnet-4-20250514', 'claude')).toBe(200_000);
  expect(resolveContextWindow('claude-opus-4-6[1m]', 'claude')).toBe(1_000_000);
  expect(resolveContextWindow('gemini-4-neon-medium', 'agy')).toBe(1_000_000);
  expect(resolveContextWindow(undefined, 'claude')).toBe(200_000);
  expect(resolveContextWindow(undefined, 'agy')).toBe(1_000_000);
  expect(resolveContextWindow('claude-sonnet-4', 'claude', undefined, 1_000_000)).toBe(1_000_000);
});
```

In `tests/engine/rework.test.ts`:
```ts
it('computes latest-turn context occupancy and handles zero-token sessions cleanly', () => {
  const ctx = computeSessionContext({
    id: 's1', name: 'claude-1', tool: 'claude', active: true, editedFiles: [],
    totalTokens: 200_000, failedToolRuns: 0, log: [], parseWarnings: 0,
    updatedAt: '2026-12-19T23:00:00Z',
    turns: [
      { model: 'claude-sonnet-4', inputTokens: 10_000, outputTokens: 500, cacheReadTokens: 20_000, cacheWriteTokens: 0 },
      { model: 'claude-sonnet-4', inputTokens: 4_000, outputTokens: 800, cacheReadTokens: 138_000, cacheWriteTokens: 0 },
    ],
  });
  expect(ctx.contextTokens).toBe(142_000);
  expect(ctx.contextWindow).toBe(200_000);
  expect(ctx.contextPct).toBe(71);
  expect(ctx.contextLabel).toBe('142k/200k');

  const emptyCtx = computeSessionContext({
    id: 's2', name: 'agy-2', tool: 'agy', active: true, editedFiles: [],
    totalTokens: 0, failedToolRuns: 0, log: [], parseWarnings: 0,
    updatedAt: '2026-12-19T23:00:00Z', turns: [],
  });
  expect(emptyCtx.contextTokens).toBeUndefined();
  expect(emptyCtx.contextPct).toBeUndefined();
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd chief-of-staff && pnpm test tests/engine/pricing.test.ts tests/engine/rework.test.ts`
Expected: FAIL (`resolveContextWindow` / `computeSessionContext` not exported).

- [ ] **Step 3: Implement types, `resolveContextWindow`, `computeSessionContext`, and `buildAgentTasks` wiring**

- Update `src/types.ts` with `AgentTask` context fields, `LimitWindow`, `HarnessCapacity`, `CapacityTelemetry`, and `ProjectSnapshot.capacity`.
- Update `src/engine/pricing.ts`: add `contextWindow` support to `ModelRate`, `loadPricingOverrides` (clamped to positive finite integer `1_000..10_000_000`), and `resolveContextWindow`:
  1. If `explicitWindow` is a valid integer in `[1_000, 10_000_000]`, return it.
  2. If `model` matches `/(\[1m\]|-1m\b)/i`, return `1_000_000`.
  3. Match `overrides` then `SORTED_BUILTIN_RATES` for `contextWindow`.
  4. Default `200_000` for `claude`, `1_000_000` for `agy`.
- Update `src/engine/rework.ts`: implement `computeSessionContext` using the last turn in `session.turns` where `inputTokens + cacheReadTokens + cacheWriteTokens > 0`, format compact label (`142k/200k`, `52k/1M`), clamp `contextPct` to `0..100`, and populate `AgentTask` fields in `buildAgentTasks`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd chief-of-staff && pnpm test tests/engine/pricing.test.ts tests/engine/rework.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/engine/pricing.ts src/engine/rework.ts tests/engine/pricing.test.ts tests/engine/rework.test.ts
git commit -m "feat(telemetry): add model context window resolution and per-chat context occupancy"
```

---

### Task 2: Passive Claude `statusLine` Capture, Account-Wide 5h/7d Rollups & Aggregator Wiring

**Files:**
- Create: `src/collectors/limits.ts`
- Modify: `src/cli/init.ts`
- Modify: `src/cli/index.ts`
- Modify: `src/engine/aggregator.ts`
- Test: `tests/collectors/limits.test.ts`
- Test: `tests/cli/init.test.ts`

**Interfaces:**
- Consumes: `computeTurnCost`, `formatCostUsd`, `PricingOverrides` from `src/engine/pricing.ts`; `parseClaudeJsonl` from `src/collectors/claude.ts`; `parseAntigravityTranscript` from `src/collectors/antigravity.ts`.
- Produces in `src/collectors/limits.ts`:
  - `CapturedRateLimitsFile`, `ManualLimitsConfig`, `RollingHarnessUsage`
  - `defaultRateLimitsPath(): string` (`~/.cos-dash/rate-limits.json`)
  - `defaultManualLimitsPath(): string` (`~/.cos-dash/limits.json`)
  - `captureClaudeStatusLinePayload(rawJson: string, filePath?: string, now?: Date): Promise<CapturedRateLimitsFile | null>`
  - `loadCapturedRateLimits(filePath?: string): Promise<CapturedRateLimitsFile | null>`
  - `loadManualLimits(filePath?: string): Promise<ManualLimitsConfig>`
  - `collectAccountRollingUsage(opts?: { nowMs?: number; claudeProjectsRoot?: string; antigravityBrainDir?: string; pricingOverrides?: PricingOverrides; maxFilesPerHarness?: number }): Promise<{ claude: RollingHarnessUsage; agy: RollingHarnessUsage }>`
  - `computeCapacityTelemetry(opts: { nowMs?: number; captured?: CapturedRateLimitsFile | null; manualLimits?: ManualLimitsConfig; rolling: { claude: RollingHarnessUsage; agy: RollingHarnessUsage } }): CapacityTelemetry`
- Produces in `src/cli/init.ts`:
  - Updated `installClaudeConfig(settingsPath, hookEndpoint, cosBin?)` that also idempotently configures `settings.statusLine` with `# cos-statusline` and preserves any existing non-cos `statusLine.command` via `--chain`.
- Produces in `src/cli/index.ts`:
  - `cos statusline [--chain <cmd>]` CLI subcommand.

- [ ] **Step 1: Write failing tests for `limits.ts` and `init.ts` `statusLine` wrapping**

In `tests/collectors/limits.test.ts`:
- Test `captureClaudeStatusLinePayload` writes `0o600` JSON with `five_hour` (`used_percentage`, `resets_at`), `seven_day`, and `sessionContextWindows[session_id]`, pruning to 50 sessions.
- Test malformed JSON and >64 KB payload return `null` without throwing or overwriting an existing valid file.
- Test `computeCapacityTelemetry` with fresh `statusLine` data computes `usedPct`, `remainingPct = 100 - usedPct`, and `resetLabel` (`2h14m`); with expired `resets_at <= now` sets `stale: true` and `resetLabel: 'resetting'`.
- Test `computeCapacityTelemetry` fallback: without `statusLine`, uses `manualLimits` (`source: 'local-budget'`) when configured, and otherwise returns `source: 'rollup'` with `usedPct: undefined` (never fake `%`).
- Test `collectAccountRollingUsage` across multiple project directories in a temp dir accurately separates 5h vs 7d turns and excludes turns older than 7d.

In `tests/cli/init.test.ts`:
- Test `installClaudeConfig` adds `statusLine` with `# cos-statusline` when none exists.
- Test `installClaudeConfig` wraps an existing user `statusLine.command` via `--chain` and is idempotent when called twice (no double-wrapping).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd chief-of-staff && pnpm test tests/collectors/limits.test.ts tests/cli/init.test.ts`
Expected: FAIL (`src/collectors/limits.ts` not found / `statusLine` assertions fail).

- [ ] **Step 3: Implement `src/collectors/limits.ts`, `src/cli/init.ts`, `src/cli/index.ts`, and `src/engine/aggregator.ts`**

- Implement `src/collectors/limits.ts`:
  - Bound `captureClaudeStatusLinePayload` input at 64 KB; validate finite numbers (`0..100` for percentages, valid ISO or epoch-seconds/ms for `resets_at`); atomic `0o600` write.
  - `collectAccountRollingUsage`: scan `~/.claude/projects/*/*.jsonl` and `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` with `mtimeMs >= nowMs - 7 * 86_400_000`, sort newest first, cap at `maxFilesPerHarness` (default 120), sum turns with `timestampMs >= nowMs - 5 * 3_600_000` (5h) and `>= nowMs - 7 * 86_400_000` (7d) using `computeTurnCost`.
  - `computeCapacityTelemetry`: build `CapacityTelemetry` with `formatResetCountdown(resetsAtMs, nowMs)`.
- Update `src/cli/init.ts`:
  - Add `COS_STATUSLINE_MARKER = '# cos-statusline'`.
  - If existing `settings.statusLine?.command` does not contain `COS_STATUSLINE_MARKER`, preserve it as base64-encoded `--chain-b64 <b64>` (avoids all shell quoting/injection issues) and set `settings.statusLine = { type: 'command', command: `${cosBin} statusline --chain-b64 <b64> ${COS_STATUSLINE_MARKER}` }`. If already wrapped, preserve its existing `--chain-b64` idempotently.
- Update `src/cli/index.ts`:
  - Handle `cos statusline [--chain-b64 <b64>]`: read up to 64 KB from `process.stdin`, call `captureClaudeStatusLinePayload(raw)`, and if `--chain-b64` is present, decode and spawn `sh -c <cmd>` piping the exact stdin bytes and forwarding stdout/stderr; fail open (exit 0) on any capture error.
- Update `src/engine/aggregator.ts`:
  - Cache `collectAccountRollingUsage` for 30 seconds in `CosAggregator`.
  - Load `loadCapturedRateLimits()` and `loadManualLimits()`, compute `capacity = computeCapacityTelemetry(...)`, pass `captured?.sessionContextWindows` into `buildAgentTasks`, and attach `capacity` to `ProjectSnapshot`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd chief-of-staff && pnpm test tests/collectors/limits.test.ts tests/cli/init.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/collectors/limits.ts src/cli/init.ts src/cli/index.ts src/engine/aggregator.ts tests/collectors/limits.test.ts tests/cli/init.test.ts
git commit -m "feat(limits): passive Claude statusLine capture and account-wide 5h/7d rollups"
```

---

### Task 3: Web Cockpit, Terminal TUI, CLI Brief & Decision D17

**Files:**
- Modify: `web/render.ts`
- Modify: `web/styles.css`
- Modify: `src/cli/tui-render.ts`
- Modify: `src/cli/index.ts`
- Modify: `docs/ARCHITECTURE.md`
- Modify: `docs/TRACKER.md`
- Test: `tests/web/render.test.ts`
- Test: `tests/cli/tui-render.test.ts`

**Interfaces:**
- Consumes: `AgentTask.contextTokens/contextWindow/contextPct/contextLabel` and `ProjectSnapshot.capacity` from Task 1 & Task 2.

- [ ] **Step 1: Write failing tests for Web and TUI rendering of context & capacity**

In `tests/web/render.test.ts`:
- Assert Active Agents table renders `Ctx` column header, displays `142k · 71%` with `ctx-amber` class at 71%, `ctx-red` at 88%, and `—` when context is absent.
- Assert top bar renders `5h 42% (2h14m)` and `7d 68%` pills when Claude `statusLine` capacity is present, with amber/red badge classes at ≥75% / ≥90%.
- Assert left rail renders `Capacity & Limits` card showing Claude Session + Weekly bars with `% left` + reset countdown, and Antigravity 5h/7d rollup (`5h 640k` / `7d 4.2M`) without fake percentages.

In `tests/cli/tui-render.test.ts`:
- Assert left pulse rail includes `CAPACITY & LIMITS` with Claude 5h/7d percentages and reset countdown, and Antigravity 5h/7d rollup.
- Assert Active Agents row renders compact `Ctx` percentage (`71%`) and omits it cleanly when undefined.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd chief-of-staff && pnpm test tests/web/render.test.ts tests/cli/tui-render.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement Web UI, CSS, TUI, CLI brief, and record D17**

- `web/render.ts` & `web/styles.css`:
  - Add `Ctx` column to Active Agents table (`<td class="mono ctx-cell ${cls}" title="...">${label}</td>`), styling `.ctx-amber` (`var(--amber)`) for `>= 70%` and `.ctx-red` (`var(--red)`) for `>= 85%`.
  - Add top-bar capacity pills next to `24h $X.XX` (Claude `5h XX% (reset)` and `7d XX%` when `usedPct` present, or compact rollup pill).
  - Add **Capacity & Limits** section in left rail above **Thrash & Burn** with progress bars, `% left`, reset label, and Antigravity 5h/7d rollup (or `% left` if `source === 'local-budget'`).
- `src/cli/tui-render.ts`:
  - Add `CAPACITY & LIMITS` block in `renderPulseLines` above `BURN & REWORK`.
  - Append compact context tag (`71%`, amber ≥70%, red ≥85%) to Active Agents rows when `ag.contextPct !== undefined`.
- `src/cli/index.ts`:
  - Add `Capacity` line in `printBrief` when `snap.capacity` is present.
- `docs/ARCHITECTURE.md` & `docs/TRACKER.md`:
  - Record decision `D17` (chat context occupancy + passive Claude `statusLine` capture + account-wide 5h/7d rollups) and bump next free ID to `D18`.

- [ ] **Step 4: Run full test suite and typecheck/build**

Run: `cd chief-of-staff && pnpm test && pnpm build`
Expected: All tests PASS, build succeeds with 0 errors.

- [ ] **Step 5: Commit**

```bash
git add web/render.ts web/styles.css src/cli/tui-render.ts src/cli/index.ts docs/ARCHITECTURE.md docs/TRACKER.md tests/web/render.test.ts tests/cli/tui-render.test.ts
git commit -m "feat(ui): surface per-chat context size and 5h/7d capacity limits across web, TUI, and CLI"
```
