# Chief of Staff Agent Plugin Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `chief-of-staff` (`cos`), a local, zero-config Chief of Staff plugin and Variant C Terminal Cockpit dashboard for both Claude Code and Antigravity.

**Architecture:** A single local TypeScript package (`chief-of-staff/`) combining read-only collectors (Claude Code JSONL + lifecycle hooks, Antigravity `ConversationService` + transcripts, `git`/`gh`, and zero-config repo trackers), a deterministic rework/collision engine, a hash-cached cross-chat deduplication engine, an interactive reply bridge, an authenticated `127.0.0.1` HTTP/SSE server hosting the Variant C Terminal Cockpit, a thin MCP server, and a `cos` CLI (`cos init`, `cos`, `cos open`, `cos mcp`).

**Tech Stack:** Node.js 22+ (verified on v25.8.1), TypeScript 5 (ESM), `pnpm`, `vitest`, `chokidar`, `@modelcontextprotocol/sdk`, `vite` (Variant C web bundle), native `node:http` & `node:child_process`.

**Spec:** [2026-12-12-chief-of-staff-dashboard-design.md](../specs/2026-12-12-chief-of-staff-dashboard-design.md)  
**Target Repo:** `/Users/rutvijdhotey/Documents/Antigravity Projects/chief-of-staff` (new standalone git repository).

## Global Constraints

- **100% local:** HTTP server binds strictly to `127.0.0.1` (never `0.0.0.0`); zero cloud backends or external SaaS dependencies.
- **Cross-tool portability:** Works identically across Claude Code and Antigravity from one TypeScript codebase.
- **Single active project per view:** All panels scope strictly to the selected repo workspace, with a project switcher.
- **Read-only on agent internals:** Collectors never mutate Claude Code JSONL files or Antigravity transcript files.
- **Safe mutations:** Mutating HTTP endpoints require a per-run random bearer token and same-origin check; failing-CI PR merges require `force: true` (two-click UI confirm) and **never** pass `--admin` to `gh pr merge`.
- **LLM synthesis auth:** Direct Anthropic/Gemini API keys with hash-cached results and deterministic-only degraded mode when no API key is configured (no shelling out to `claude`/`gemini` CLIs for synthesis).
- **Staleness threshold:** Default `16` hours without commits/activity (configurable).
- **Personal project only:** No employer resources.

## Review Focus

1. **Mid-write / truncated JSONL lines** in Claude Code or Antigravity transcripts must be skipped cleanly without dropping the rest of the session or crashing the collector *(pinned in Tasks 1 & 2)*.
2. **Unauthorized or cross-origin mutations** (`POST /api/pr/:num/merge`, `POST /api/session/:id/reply`) must return `401`/`403`; failing-CI merge without `force: true` must return `409`; `force: true` must never pass `--admin` *(pinned in Tasks 3 & 6)*.
3. **Missing external services** (`ANTIGRAVITY_LS_ADDRESS` unset, `gh` not authenticated, no Anthropic/Gemini API key) must degrade gracefully into deterministic/partial mode rather than failing the snapshot *(pinned in Tasks 2, 3 & 5)*.
4. **Restored auto-resolved items** must persist an explicit override in cache so the next poll/refresh does not immediately re-suppress them *(pinned in Task 5)*.
5. **Idempotent `cos init`** must merge hooks (`PermissionRequest`, `Notification`, `Stop`) and MCP config into existing Claude Code / Antigravity settings without overwriting or duplicating existing user entries *(pinned in Task 8)*.

---

## File Structure

- `package.json`, `tsconfig.json`, `vitest.config.ts` — Project config, `cos` bin, build & test scripts.
- `src/types.ts` — Shared canonical types for snapshots, items, PRs, agents, telemetry, and hook events.
- `src/collectors/claude.ts` — Claude Code JSONL parser & session scanner.
- `src/collectors/antigravity.ts` — Antigravity `ConversationService` client & transcript parser.
- `src/collectors/git-gh.ts` — Local `git` churn/branch/worktree scanner + `gh` 24h PR collector & safe squash-merge.
- `src/collectors/tracker.ts` — Zero-config priority auto-detector (`TRACKER.md` → `docs/plans/` → GitHub Milestones → checklists → git fallback).
- `src/engine/rework.ts` — Deterministic collision, staleness (16h default), and rework/thrash efficiency scorer.
- `src/engine/dedup.ts` — Hash-cached cross-chat deduplication, `DecisionMemory`, Restore override persistence, LLM client (Anthropic/Gemini + degraded mode), and `computeNextMoves()`.
- `src/bridge/reply.ts` — Claude Code `claude --resume` reply executor & Antigravity copy/deep-link/follow-up builder.
- `src/engine/aggregator.ts` — Combines collectors, hook event buffer, rework, and dedup into a live `ProjectSnapshot` with `chokidar` watching.
- `src/server/http.ts` — `127.0.0.1` HTTP + SSE server with bearer token + Origin guard + static web asset serving.
- `web/index.html`, `web/styles.css`, `web/main.ts` — Production Variant C Terminal Cockpit UI.
- `src/mcp/server.ts` — Thin MCP server (`cos_summary`, `cos_needs_me`, `cos_open_url`).
- `src/cli/init.ts`, `src/cli/index.ts` — `cos` CLI (`cos`, `cos open`, `cos start`, `cos stop`, `cos init`, `cos mcp`).

---

### Task 1: Standalone Repo Scaffold, Canonical Types, and Claude Code JSONL Collector

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Create: `src/types.ts`
- Create: `src/collectors/claude.ts`
- Test: `tests/collectors/claude.test.ts`

**Interfaces:**
- Produces (`src/types.ts`): `ToolKind`, `NeedsMeKind`, `NeedsMeItem`, `AutoResolvedItem`, `PrItem`, `MergedPrItem`, `AgentTask`, `ThrashCallout`, `EfficiencyTelemetry`, `AlertItem`, `PhaseProgress`, `ProjectProgress`, `HookEvent`, `RawSession`, `ProjectSnapshot`.
- Produces (`src/collectors/claude.ts`):
  - `encodeClaudeProjectPath(repoPath: string): string`
  - `parseClaudeJsonl(content: string, sessionId: string, filePath: string): RawSession`
  - `collectClaudeSessions(repoPath: string, claudeProjectsDir?: string): Promise<RawSession[]>`

- [ ] **Step 1: Initialize standalone repo and install dev/runtime dependencies**

Initialize git repo at `/Users/rutvijdhotey/Documents/Antigravity Projects/chief-of-staff`, create `package.json` (`"type": "module"`, `"bin": { "cos": "./dist/cli/index.js" }`, scripts `build`, `test`, `dev`), `tsconfig.json`, `vitest.config.ts`, `.gitignore`, and run `pnpm add chokidar @modelcontextprotocol/sdk && pnpm add -D typescript vitest tsx vite @types/node`.

- [ ] **Step 2: Define canonical domain types in `src/types.ts`**

Export all interfaces listed in Interfaces above matching the spec's exact field names (`tool: 'claude' | 'agy'`, `kind: 'Decision' | 'Plan Approval' | 'Thrash Escalation' | 'Permission' | 'Restored'`, `ci: 'pass' | 'fail' | 'pending'`, `efficiencyPct`, `reworkPct`, etc.).

- [ ] **Step 3: Write failing tests for Claude Code collector in `tests/collectors/claude.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { encodeClaudeProjectPath, parseClaudeJsonl } from '../../src/collectors/claude.js';

describe('claude collector', () => {
  it('encodes repo path matching Claude Code convention', () => {
    expect(encodeClaudeProjectPath('/Users/alice/my-app')).toBe('-Users-alice-my-app');
  });

  it('extracts tokens, edited files, failed test runs, and trailing assistant question', () => {
    const jsonl = [
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-12T10:00:00Z', message: { usage: { input_tokens: 1200, output_tokens: 300 }, content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/auth/refresh.ts' } }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-12T10:01:00Z', message: { content: [{ type: 'tool_result', is_error: true, content: 'FAIL src/auth/sync.test.ts' }] } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-12T10:02:00Z', message: { usage: { input_tokens: 800, output_tokens: 200 }, content: [{ type: 'text', text: 'Should we use silent mutex retry or force re-auth?' }] } }),
    ].join('\n');
    const session = parseClaudeJsonl(jsonl, 'sess_9a4f', '/tmp/sess_9a4f.jsonl');
    expect(session.tool).toBe('claude');
    expect(session.totalTokens).toBe(2500);
    expect(session.editedFiles).toContain('src/auth/refresh.ts');
    expect(session.failedToolRuns).toBe(1);
    expect(session.pendingQuestion).toContain('silent mutex retry');
  });

  it('skips malformed or mid-write truncated JSONL lines without crashing', () => {
    const jsonl = [
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-12T10:00:00Z', message: { usage: { input_tokens: 500, output_tokens: 100 }, content: [{ type: 'text', text: 'Done.' }] } }),
      '{"type":"assistant","message":{"content":[{"type":"text","text":"truncated',
    ].join('\n');
    const session = parseClaudeJsonl(jsonl, 'sess_trunc', '/tmp/sess_trunc.jsonl');
    expect(session.totalTokens).toBe(600);
    expect(session.parseWarnings).toBe(1);
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `pnpm vitest run tests/collectors/claude.test.ts`
Expected: FAIL with module not found for `src/collectors/claude.js`.

- [ ] **Step 5: Implement `src/collectors/claude.ts`**

Implement `encodeClaudeProjectPath`, `parseClaudeJsonl` (line-by-line `try { JSON.parse } catch` incrementing `parseWarnings`, tracking `Edit`/`Write` file paths, `is_error` tool results, token sums, last N log lines, and detecting trailing assistant turn ending in `?` or explicit question), and `collectClaudeSessions` (reads `*.jsonl` under `claudeProjectsDir ?? ~/.claude/projects/<encoded>`, returning `[]` cleanly if directory does not exist).

- [ ] **Step 6: Run tests and commit**

Run: `pnpm vitest run tests/collectors/claude.test.ts`
Expected: PASS (3/3).
Commit: `git add -A && git commit -m "feat: scaffold chief-of-staff repo, types, and Claude Code JSONL collector"`

---

### Task 2: Antigravity `ConversationService` & Transcript Collector

**Files:**
- Create: `src/collectors/antigravity.ts`
- Test: `tests/collectors/antigravity.test.ts`

**Interfaces:**
- Consumes: `RawSession` from `src/types.ts`.
- Produces (`src/collectors/antigravity.ts`):
  - `parseAntigravityTranscript(content: string, convId: string, repoPath: string): RawSession | null`
  - `fetchAntigravityConversations(opts: { lsAddress?: string; csrfToken?: string; projectId?: string; fetchFn?: typeof fetch }): Promise<AntigravityConversationMeta[]>`
  - `collectAntigravitySessions(repoPath: string, opts?: { brainDir?: string; lsAddress?: string; csrfToken?: string; projectId?: string; fetchFn?: typeof fetch }): Promise<RawSession[]>`

- [ ] **Step 1: Write failing tests in `tests/collectors/antigravity.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { parseAntigravityTranscript, fetchAntigravityConversations } from '../../src/collectors/antigravity.js';

describe('antigravity collector', () => {
  it('parses workspace-matched transcript and skips truncated lines', () => {
    const jsonl = [
      JSON.stringify({ role: 'user', text: 'Working in /Users/alice/my-app', timestamp: '2026-12-12T11:00:00Z' }),
      JSON.stringify({ role: 'model', toolCall: { name: 'edit_file', args: { Path: '/Users/alice/my-app/src/sync/resolver.ts' } }, timestamp: '2026-12-12T11:01:00Z' }),
      JSON.stringify({ role: 'model', text: 'Approve 4-ticket breakdown for Offline Queue v2?', timestamp: '2026-12-12T11:02:00Z' }),
      '{"role":"model","text":"half-written',
    ].join('\n');
    const session = parseAntigravityTranscript(jsonl, 'conv-123', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.tool).toBe('agy');
    expect(session!.editedFiles).toContain('src/sync/resolver.ts');
    expect(session!.pendingQuestion).toContain('Approve 4-ticket breakdown');
    expect(session!.parseWarnings).toBe(1);
  });

  it('returns empty array gracefully when ANTIGRAVITY_LS_ADDRESS is unset or unreachable', async () => {
    const res1 = await fetchAntigravityConversations({});
    expect(res1).toEqual([]);
    const res2 = await fetchAntigravityConversations({
      lsAddress: '127.0.0.1:9999',
      csrfToken: 'tok',
      fetchFn: async () => { throw new Error('ECONNREFUSED'); },
    });
    expect(res2).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/collectors/antigravity.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/collectors/antigravity.ts`**

Implement `fetchAntigravityConversations` calling `POST http://${lsAddress}/product.v1.ConversationService/ListConversations` with `Connect-Protocol-Version: 1` and `x-antigravity-csrf-token` (catching network/non-200 errors cleanly), `parseAntigravityTranscript` matching `repoPath` references and normalizing paths relative to `repoPath`, and `collectAntigravitySessions` merging `ConversationService` `runState`/`summary` with `~/.gemini/antigravity/brain/<conv-id>/.system_generated/logs/transcript.jsonl`.

- [ ] **Step 4: Run tests and commit**

Run: `pnpm vitest run tests/collectors/antigravity.test.ts`
Expected: PASS (2/2).
Commit: `git add src/collectors/antigravity.ts tests/collectors/antigravity.test.ts && git commit -m "feat: add Antigravity ConversationService and transcript collector"`

---

### Task 3: Git/GitHub 24h PR Collector, Safe Squash-Merge, and Zero-Config Tracker Auto-Detector

**Files:**
- Create: `src/collectors/git-gh.ts`
- Create: `src/collectors/tracker.ts`
- Test: `tests/collectors/git-gh.test.ts`
- Test: `tests/collectors/tracker.test.ts`

**Interfaces:**
- Consumes: `PrItem`, `MergedPrItem`, `ProjectProgress`, `RawSession` from `src/types.ts`.
- Produces (`src/collectors/git-gh.ts`):
  - `collectGitState(repoPath: string, execFn?: ExecFn): Promise<{ branch: string; dirtyFiles: string[]; lastCommitIso: string | null; recentChurnFiles: Record<string, number> }>`
  - `collectPrs24h(repoPath: string, execFn?: ExecFn, now?: Date): Promise<{ open: PrItem[]; merged: MergedPrItem[]; ghAvailable: boolean }>`
  - `mergePullRequest(repoPath: string, prNumber: number, opts: { ciStatus: 'pass' | 'fail' | 'pending'; force: boolean; execFn?: ExecFn }): Promise<{ ok: boolean; status: number; message: string }>`
- Produces (`src/collectors/tracker.ts`):
  - `detectProjectProgress(repoPath: string, ctx: { openPrs: PrItem[]; mergedPrs: MergedPrItem[]; sessions: RawSession[]; ghMilestones?: GhMilestone[] }): Promise<ProjectProgress>`

- [ ] **Step 1: Write failing tests in `tests/collectors/git-gh.test.ts` and `tests/collectors/tracker.test.ts`**

```ts
// tests/collectors/git-gh.test.ts
import { describe, it, expect } from 'vitest';
import { collectPrs24h, mergePullRequest } from '../../src/collectors/git-gh.js';

describe('git-gh collector', () => {
  it('degrades gracefully when gh is unavailable or unauthenticated', async () => {
    const res = await collectPrs24h('/repo', async () => { throw new Error('gh not logged in'); });
    expect(res.ghAvailable).toBe(false);
    expect(res.open).toEqual([]);
    expect(res.merged).toEqual([]);
  });

  it('rejects failing-CI merge with 409 unless force=true, and NEVER passes --admin', async () => {
    const calls: string[][] = [];
    const exec = async (_cmd: string, args: string[]) => { calls.push(args); return { stdout: '', stderr: '' }; };

    const blocked = await mergePullRequest('/repo', 109, { ciStatus: 'fail', force: false, execFn: exec });
    expect(blocked.ok).toBe(false);
    expect(blocked.status).toBe(409);
    expect(calls.length).toBe(0);

    const forced = await mergePullRequest('/repo', 109, { ciStatus: 'fail', force: true, execFn: exec });
    expect(forced.ok).toBe(true);
    expect(calls[0]).toEqual(['pr', 'merge', '109', '--squash']);
    expect(calls[0]).not.toContain('--admin');
  });
});
```

```ts
// tests/collectors/tracker.test.ts
import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectProjectProgress } from '../../src/collectors/tracker.js';

describe('tracker auto-detector', () => {
  it('parses docs/TRACKER.md checkboxes/status rows when present', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-tracker-'));
    await mkdir(join(dir, 'docs'));
    await writeFile(join(dir, 'docs/TRACKER.md'), '# Tracker\n- [x] T-1 Setup\n- [x] T-2 Auth\n- [ ] T-3 Sync\n- [ ] T-4 Tests\n');
    const prog = await detectProjectProgress(dir, { openPrs: [], mergedPrs: [], sessions: [] });
    expect(prog.sourceOfTruth).toContain('TRACKER.md');
    expect(prog.overallPct).toBe(50);
    expect(prog.ticketsDone).toBe(2);
    expect(prog.ticketsTotal).toBe(4);
  });

  it('falls back to PRs and sessions when repo has no tracker files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-notracker-'));
    const prog = await detectProjectProgress(dir, {
      openPrs: [{ id: 'pr-1', num: 1, title: 'WIP', branch: 'b', diff: '+1/-0', ci: 'pass', ciText: 'CI pass', summary: '', age: '1h', url: '#' }],
      mergedPrs: [{ id: 'pr-0', num: 0, title: 'Init', mergedAt: '2h', summary: '' }],
      sessions: [],
    });
    expect(prog.sourceOfTruth).toContain('fallback');
    expect(prog.overallPct).toBe(50);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run tests/collectors/git-gh.test.ts tests/collectors/tracker.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `src/collectors/git-gh.ts` and `src/collectors/tracker.ts`**

- `src/collectors/git-gh.ts`: use `execFile` (never shell string interpolation) for `git` and `gh`; filter merged PRs to last 24h; `mergePullRequest` returns `409` on `ciStatus === 'fail' && !force`, runs `['pr', 'merge', String(prNumber), '--squash']` only (never `--admin`), and surfaces stderr cleanly on branch-protection failure.
- `src/collectors/tracker.ts`: priority chain `docs/TRACKER.md` → `docs/plans/*.md` → `ghMilestones` → `task.md` checklists → PR/session fallback.

- [ ] **Step 4: Run tests and commit**

Run: `pnpm vitest run tests/collectors/git-gh.test.ts tests/collectors/tracker.test.ts`
Expected: PASS (4/4).
Commit: `git add src/collectors/git-gh.ts src/collectors/tracker.ts tests/collectors/ && git commit -m "feat: add git/gh 24h PR collector, safe merge, and zero-config tracker detector"`

---

### Task 4: Deterministic Rework, Collision, and Staleness Engine

**Files:**
- Create: `src/engine/rework.ts`
- Test: `tests/engine/rework.test.ts`

**Interfaces:**
- Consumes: `RawSession`, `PrItem`, `MergedPrItem`, `AlertItem`, `EfficiencyTelemetry`, `AgentTask` from `src/types.ts`.
- Produces (`src/engine/rework.ts`):
  - `detectCollisions(sessions: RawSession[]): { alerts: AlertItem[]; collidingFiles: Set<string> }`
  - `detectStaleWork(opts: { openPrs: PrItem[]; lastCommitIso: string | null; staleHours?: number; now?: Date }): AlertItem[]`
  - `computeEfficiency(sessions: RawSession[], mergedCount24h: number): EfficiencyTelemetry`
  - `buildAgentTasks(sessions: RawSession[], collidingFiles: Set<string>): AgentTask[]`

- [ ] **Step 1: Write failing tests in `tests/engine/rework.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { detectCollisions, detectStaleWork, computeEfficiency } from '../../src/engine/rework.js';

describe('rework & collision engine', () => {
  it('flags file collision when 2 active sessions edit the same file', () => {
    const s1 = { id: 'a', name: 'claude-1', tool: 'claude' as const, active: true, editedFiles: ['src/sync/resolver.ts'], totalTokens: 10000, failedToolRuns: 0, log: [], parseWarnings: 0, updatedAt: new Date().toISOString() };
    const s2 = { id: 'b', name: 'agy-1', tool: 'agy' as const, active: true, editedFiles: ['src/sync/resolver.ts'], totalTokens: 8000, failedToolRuns: 0, log: [], parseWarnings: 0, updatedAt: new Date().toISOString() };
    const { alerts, collidingFiles } = detectCollisions([s1, s2]);
    expect(collidingFiles.has('src/sync/resolver.ts')).toBe(true);
    expect(alerts[0].kind).toBe('Collision');
    expect(alerts[0].severity).toBe('red');
  });

  it('flags thrash callout and lowers efficiencyPct when a session has >=3 failed tool runs', () => {
    const s = { id: 'a', name: 'claude-auth', tool: 'claude' as const, active: true, editedFiles: ['src/auth/sync.test.ts'], totalTokens: 100000, failedToolRuns: 4, reworkTokens: 40000, log: [], parseWarnings: 0, updatedAt: new Date().toISOString() };
    const tel = computeEfficiency([s], 2);
    expect(tel.efficiencyPct).toBe(60);
    expect(tel.reworkPct).toBe(40);
    expect(tel.thrashCallouts.length).toBeGreaterThan(0);
  });

  it('flags stale open PRs past default 16h threshold', () => {
    const now = new Date('2026-12-12T20:00:00Z');
    const alerts = detectStaleWork({
      openPrs: [{ id: 'pr-1', num: 1, title: 'Old PR', branch: 'b', diff: '+1/-0', ci: 'pass', ciText: 'pass', summary: '', age: '19h ago', updatedAt: '2026-12-12T01:00:00Z', url: '#' }],
      lastCommitIso: '2026-12-12T19:00:00Z',
      now,
    });
    expect(alerts.some(a => a.kind === 'Stale')).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/engine/rework.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/engine/rework.ts`**

Implement deterministic file overlap detection across active sessions, staleness checks (default `staleHours = 16`), token/cost estimation + `Efficiency % = Math.round(((total - rework) / total) * 100)` + thrash callouts (`failedToolRuns >= 3` or multi-session churn), and `buildAgentTasks` mapping sessions to work types (`Planning`/`Coding`/`Testing`/`Reviewing`/`Blocked`).

- [ ] **Step 4: Run tests and commit**

Run: `pnpm vitest run tests/engine/rework.test.ts`
Expected: PASS (3/3).
Commit: `git add src/engine/rework.ts tests/engine/rework.test.ts && git commit -m "feat: add deterministic rework, collision, and staleness engine"`

---

### Task 5: Hash-Cached Cross-Chat Deduplication, Decision Memory, Restore Overrides, and Executive Brief

**Files:**
- Create: `src/engine/dedup.ts`
- Test: `tests/engine/dedup.test.ts`

**Interfaces:**
- Consumes: `RawSession`, `NeedsMeItem`, `AutoResolvedItem`, `PrItem`, `MergedPrItem`, `AlertItem`, `HookEvent` from `src/types.ts`.
- Produces (`src/engine/dedup.ts`):
  - `class DedupEngine`:
    - `constructor(opts: { cachePath: string; llmCompare?: LlmCompareFn })`
    - `evaluate(input: { sessions: RawSession[]; mergedPrs: MergedPrItem[]; hookEvents: HookEvent[] }): Promise<{ needsMe: NeedsMeItem[]; autoResolved: AutoResolvedItem[] }>`
    - `recordUserAnswer(itemId: string, question: string, answer: string, ticket?: string): Promise<void>`
    - `restoreAutoResolved(id: string): Promise<void>`
    - `dismissNeedsMe(id: string): Promise<void>`
  - `computeNextMoves(input: { needsMe: NeedsMeItem[]; openPrs: PrItem[]; alerts: AlertItem[] }): Array<{ label: string; type: 'pr' | 'nm' | 'alert'; id: string }>`

- [ ] **Step 1: Write failing tests in `tests/engine/dedup.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DedupEngine, computeNextMoves } from '../../src/engine/dedup.js';

describe('dedup engine', () => {
  it('auto-resolves a question answered in another session and caches by hash', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-dedup-'));
    let llmCalls = 0;
    const engine = new DedupEngine({
      cachePath: join(dir, 'cache.json'),
      llmCompare: async () => { llmCalls++; return { resolved: true, reason: 'Answered "sqlite-vec" in Claude sess_7b1c' }; },
    });
    const s1 = { id: 'agy-1', name: 'agy-1', tool: 'agy' as const, active: false, editedFiles: [], totalTokens: 100, failedToolRuns: 0, pendingQuestion: 'Which vector index format for local cache?', log: [], parseWarnings: 0, updatedAt: '2026-12-12T10:00:00Z' };
    const s2 = { id: 'cc-2', name: 'cc-2', tool: 'claude' as const, active: false, editedFiles: [], totalTokens: 100, failedToolRuns: 0, recentUserAnswers: ['Use sqlite-vec for MVP'], log: [], parseWarnings: 0, updatedAt: '2026-12-12T12:00:00Z' };

    const r1 = await engine.evaluate({ sessions: [s1, s2], mergedPrs: [], hookEvents: [] });
    expect(r1.needsMe).toHaveLength(0);
    expect(r1.autoResolved).toHaveLength(1);
    expect(r1.autoResolved[0].reason).toContain('sqlite-vec');

    // Second run with identical hash must hit cache, not call LLM again
    await engine.evaluate({ sessions: [s1, s2], mergedPrs: [], hookEvents: [] });
    expect(llmCalls).toBe(1);
  });

  it('persists Restore override so next evaluate() does not re-suppress the item', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-restore-'));
    const engine = new DedupEngine({
      cachePath: join(dir, 'cache.json'),
      llmCompare: async () => ({ resolved: true, reason: 'Matched PR #104' }),
    });
    const s1 = { id: 'agy-1', name: 'agy-1', tool: 'agy' as const, active: false, editedFiles: [], totalTokens: 100, failedToolRuns: 0, pendingQuestion: 'Include rollback in PR #104?', log: [], parseWarnings: 0, updatedAt: '2026-12-12T10:00:00Z' };

    const r1 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [] });
    await engine.restoreAutoResolved(r1.autoResolved[0].id);

    const r2 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [] });
    expect(r2.needsMe).toHaveLength(1);
    expect(r2.autoResolved).toHaveLength(0);
  });

  it('runs deterministic degraded mode when no LLM key/callback is configured', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-degraded-'));
    const engine = new DedupEngine({ cachePath: join(dir, 'cache.json') });
    const s1 = { id: 'agy-1', name: 'agy-1', tool: 'agy' as const, active: false, editedFiles: [], totalTokens: 100, failedToolRuns: 0, pendingQuestion: 'Should PR #104 include migration rollback?', log: [], parseWarnings: 0, updatedAt: '2026-12-12T10:00:00Z' };
    const r = await engine.evaluate({
      sessions: [s1],
      mergedPrs: [{ id: 'pr-104', num: 104, title: 'docs(plan)', mergedAt: '2h ago', summary: '' }],
      hookEvents: [],
    });
    expect(r.autoResolved).toHaveLength(1);
    expect(r.autoResolved[0].reason).toContain('#104');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/engine/dedup.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/engine/dedup.ts`**

Implement SHA-256 hash-cached evaluation, deterministic rules (PR `#N` mentioned in question is already in `mergedPrs`, or high token overlap with a recorded `DecisionMemory` answer), optional direct Anthropic (`ANTHROPIC_API_KEY`) / Gemini (`GEMINI_API_KEY`) HTTP fetch comparator when configured, atomic temp-file-rename JSON cache persistence (`restoredIds`, `dismissedIds`, `decisionMemory`, `hashCache`), and `computeNextMoves()` ranking up to 3 moves (green PR → urgent Needs Me → Collision/Stale alert).

- [ ] **Step 4: Run tests and commit**

Run: `pnpm vitest run tests/engine/dedup.test.ts`
Expected: PASS (3/3).
Commit: `git add src/engine/dedup.ts tests/engine/dedup.test.ts && git commit -m "feat: add hash-cached cross-chat dedup, decision memory, and executive brief"`

---

### Task 6: Interactive Reply Bridge, Live Aggregator, and Authenticated `127.0.0.1` HTTP/SSE Server

**Files:**
- Create: `src/bridge/reply.ts`
- Create: `src/engine/aggregator.ts`
- Create: `src/server/http.ts`
- Test: `tests/server/http.test.ts`

**Interfaces:**
- Consumes: Collectors (Tasks 1–3), `rework.ts` (Task 4), `DedupEngine` & `computeNextMoves` (Task 5).
- Produces (`src/bridge/reply.ts`):
  - `sendSessionReply(opts: { tool: ToolKind; sessionId: string; repoPath: string; text: string; mode?: 'reply' | 'spawn_followup'; execFn?: ExecFn; fetchFn?: typeof fetch }): Promise<{ ok: boolean; mode: 'resumed' | 'deeplink_copy' | 'spawned'; deepLink?: string; output?: string; error?: string }>`
- Produces (`src/engine/aggregator.ts`):
  - `class CosAggregator`: `getSnapshot(repoPath: string): Promise<ProjectSnapshot>`, `ingestHookEvent(ev: HookEvent): void`, `watch(repoPath: string, onChange: () => void): () => void`.
- Produces (`src/server/http.ts`):
  - `startCosServer(opts: { port?: number; token?: string; aggregator: CosAggregator; webDistDir?: string }): Promise<{ url: string; token: string; port: number; close: () => Promise<void> }>`

- [ ] **Step 1: Write failing tests in `tests/server/http.test.ts`**

```ts
import { describe, it, expect, afterEach } from 'vitest';
import { startCosServer } from '../../src/server/http.js';

describe('cos local HTTP server security & mutations', () => {
  let closeFn: (() => Promise<void>) | null = null;
  afterEach(async () => { if (closeFn) { await closeFn(); closeFn = null; } });

  it('binds to 127.0.0.1 and rejects unauthenticated or cross-origin POST mutations with 401/403', async () => {
    const stubAgg: any = {
      getSnapshot: async () => ({ project: 'demo', needsMe: [], autoResolved: [], prsOpen: [], prsMerged: [], agents: [], alerts: [], moves: [], progress: { overallPct: 0, ticketsDone: 0, ticketsTotal: 0, sourceOfTruth: 'fallback', phases: [] }, telemetry: { spend24h: '$0', tokens24h: '0', claudeSpend: '$0', agySpend: '$0', costPerPr: '$0', costDelta: '', efficiencyPct: 100, reworkPct: 0, thrashCallouts: [] } }),
      listProjects: () => ['/tmp/demo'],
      mergePr: async () => ({ ok: true, status: 200, message: 'Merged' }),
      replyToSession: async () => ({ ok: true, mode: 'resumed' }),
    };
    const srv = await startCosServer({ port: 0, token: 'secret-tok', aggregator: stubAgg });
    closeFn = srv.close;
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const noAuth = await fetch(`${srv.url}/api/pr/108/merge`, { method: 'POST', body: JSON.stringify({ force: false }) });
    expect(noAuth.status).toBe(401);

    const badOrigin = await fetch(`${srv.url}/api/pr/108/merge`, {
      method: 'POST',
      headers: { Authorization: 'Bearer secret-tok', Origin: 'https://evil.example.com' },
      body: JSON.stringify({ force: false }),
    });
    expect(badOrigin.status).toBe(403);

    const okRes = await fetch(`${srv.url}/api/pr/108/merge`, {
      method: 'POST',
      headers: { Authorization: 'Bearer secret-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: false }),
    });
    expect(okRes.status).toBe(200);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/server/http.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/bridge/reply.ts`, `src/engine/aggregator.ts`, and `src/server/http.ts`**

- `src/bridge/reply.ts`: for `claude`, runs `execFile('claude', ['--resume', sessionId, '-p', text], { cwd: repoPath })`; for `agy`, returns `{ ok: true, mode: 'deeplink_copy', deepLink: 'conversation://' + sessionId }` by default, or calls `ConversationService/CreateConversation` when `mode === 'spawn_followup'`.
- `src/server/http.ts`: binds strictly to `'127.0.0.1'`, injects the per-run bearer token into served `index.html` meta tag so the local Variant C UI authenticates automatically, rejects missing/wrong bearer token (`401`) and non-localhost `Origin` (`403`) on all `POST` endpoints, and streams `snapshot` updates over `GET /api/events` (SSE).

- [ ] **Step 4: Run tests and commit**

Run: `pnpm vitest run tests/server/http.test.ts`
Expected: PASS.
Commit: `git add src/bridge/ src/engine/aggregator.ts src/server/ tests/server/ && git commit -m "feat: add reply bridge, live aggregator, and authenticated 127.0.0.1 HTTP/SSE server"`

---

### Task 7: Production Variant C Terminal Cockpit Frontend

**Files:**
- Create: `web/index.html`, `web/styles.css`, `web/main.ts`, `vite.config.ts`
- Test: `tests/web/smoke.test.ts` (builds bundle cleanly + verifies DOM rendering of Variant C against a mock `ProjectSnapshot`)

**Interfaces:**
- Consumes: `GET /api/snapshot`, `GET /api/projects`, `GET /api/events` (SSE), `POST /api/pr/:num/merge`, `POST /api/session/:id/reply`, `POST /api/needs-me/:id/dismiss`, `POST /api/auto-resolved/:id/restore`.

- [ ] **Step 1: Port validated Variant C layout from prototype into `web/`**

Implement the production **Variant C (Terminal Cockpit)** layout directly from the winning prototype (`cos-dashboard-prototype.html?variant=C`, **without** the throwaway prototype switcher or mock data):
- Top command bar (`cos://`, project switcher, `/` filter input, live milestone %, rework %, 24h spend).
- Left pulse rail (`Next 3 Moves`, `Project Altitude`, `Thrash & Burn`, `Shipped 24h`).
- Center tables (Collision/Stale alert strips, `Needs Me` table + collapsed `Auto-resolved (N)` tray with Restore, 50/50 `Open PRs (24h)` with two-click red-CI Merge + `GitHub ↗` and `Active Agents` with progress bars & collision indicator).
- Persistent docked bottom terminal/reply pane: direct submit for Claude Code idle sessions; 1-click Copy + `conversation://<id>` link or `Spawn Follow-up` button for Antigravity sessions.
- Keyboard shortcuts: `j`/`k`, `r`, `/`, `Enter`.
- Live SSE subscription to `/api/events` for instant updates.

- [ ] **Step 2: Write build & render smoke test in `tests/web/smoke.test.ts`**

Run Vite build (`pnpm build:web`) and assert `dist/web/index.html` and JS bundle exist without TypeScript errors.

- [ ] **Step 3: Visually verify the real Variant C UI served by `src/server/http.ts` in the browser**

Start `cos` against a local repo and inspect the rendered Variant C cockpit via the browser subagent to confirm zero layout overlap, clean SSE refresh, and working keyboard shortcuts.

- [ ] **Step 4: Commit**

Commit: `git add web/ vite.config.ts tests/web/ && git commit -m "feat: add production Variant C Terminal Cockpit web UI"`

---

### Task 8: Thin MCP Server + `cos` CLI & Idempotent `cos init` Installer

**Files:**
- Create: `src/mcp/server.ts`
- Create: `src/cli/init.ts`
- Create: `src/cli/index.ts`
- Test: `tests/cli/init.test.ts`

**Interfaces:**
- Consumes: `CosAggregator` (Task 6), `startCosServer` (Task 6).
- Produces:
  - `cos` CLI subcommands: `cos` (10-line terminal snapshot), `cos open` (starts daemon if needed & opens `http://127.0.0.1:<port>`), `cos start`, `cos stop`, `cos init` (idempotent installer), `cos mcp` (stdio MCP server).
  - MCP tools: `cos_summary`, `cos_needs_me`, `cos_open_url`.
  - `installClaudeConfig(settingsPath: string, hookEndpoint: string): Promise<void>`

- [ ] **Step 1: Write failing idempotency test in `tests/cli/init.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installClaudeConfig } from '../../src/cli/init.js';

describe('cos init installer', () => {
  it('merges PermissionRequest, Notification, Stop hooks idempotently without clobbering existing hooks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-init-'));
    const settingsPath = join(dir, 'settings.json');
    await writeFile(settingsPath, JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo existing' }] }] },
      theme: 'dark',
    }, null, 2));

    await installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event');
    await installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event'); // run twice

    const updated = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(updated.theme).toBe('dark');
    expect(updated.hooks.PreToolUse).toHaveLength(1);
    expect(updated.hooks.PermissionRequest).toHaveLength(1);
    expect(updated.hooks.Notification).toHaveLength(1);
    expect(updated.hooks.Stop).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/cli/init.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/mcp/server.ts`, `src/cli/init.ts`, and `src/cli/index.ts`**

- `src/mcp/server.ts`: `@modelcontextprotocol/sdk` stdio server exposing `cos_summary`, `cos_needs_me`, and `cos_open_url`.
- `src/cli/init.ts`: idempotently merges Claude Code hooks (`PermissionRequest`, `Notification`, `Stop` tagged with a `cos` marker so re-runs update in place) and MCP server registration for both Claude Code and Antigravity.
- `src/cli/index.ts`: implements `cos`, `cos open`, `cos start`, `cos stop`, `cos init`, `cos mcp`.

- [ ] **Step 4: Run full test suite & build verification, then commit**

Run: `pnpm test && pnpm build`
Expected: All tests PASS and `dist/` builds cleanly with zero TypeScript errors.
Commit: `git add src/mcp/ src/cli/ tests/cli/ && git commit -m "feat: add thin MCP server, cos CLI, and idempotent cos init installer"`
