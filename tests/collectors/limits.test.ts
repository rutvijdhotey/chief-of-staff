import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  captureClaudeStatusLinePayload,
  collectAccountRollingUsage,
  computeCapacityTelemetry,
  loadCapturedRateLimits,
  loadManualLimits,
} from '../../src/collectors/limits.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('limits collector & capacity telemetry', () => {
  it('captures Claude statusLine rate_limits and session context window with 0o600 permissions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-limits-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'rate-limits.json');
    const now = new Date('2026-12-19T12:00:00Z');

    const payload = JSON.stringify({
      session_id: 'sess-abc123',
      context_window: { context_window_size: 1_000_000, used_percentage: 24 },
      rate_limits: {
        five_hour: { used_percentage: 42.4, resets_at: Math.floor(Date.parse('2026-12-19T14:14:00Z') / 1000) },
        seven_day: { used_percentage: 68, resets_at: '2026-12-24T00:00:00Z' },
      },
    });

    const saved = await captureClaudeStatusLinePayload(payload, filePath, now);
    expect(saved).not.toBeNull();
    expect(saved!.fiveHour?.usedPct).toBe(42);
    expect(saved!.sevenDay?.usedPct).toBe(68);
    expect(saved!.sessionContextWindows['sess-abc123']).toBe(1_000_000);

    const fileStat = await stat(filePath);
    expect(fileStat.mode & 0o777).toBe(0o600);

    const loaded = await loadCapturedRateLimits(filePath);
    expect(loaded?.fiveHour?.usedPct).toBe(42);
    expect(loaded?.sessionContextWindows['sess-abc123']).toBe(1_000_000);
  });

  it('fails open on malformed or oversized (>64KB) stdin without clobbering existing file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-limits-bad-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'rate-limits.json');
    const now = new Date('2026-12-19T12:00:00Z');

    const good = JSON.stringify({
      rate_limits: { five_hour: { used_percentage: 30, resets_at: '2026-12-19T15:00:00Z' } },
    });
    await captureClaudeStatusLinePayload(good, filePath, now);

    expect(await captureClaudeStatusLinePayload('{broken json', filePath, now)).toBeNull();
    expect(await captureClaudeStatusLinePayload('x'.repeat(70_000), filePath, now)).toBeNull();

    const loaded = await loadCapturedRateLimits(filePath);
    expect(loaded?.fiveHour?.usedPct).toBe(30);
  });

  it('prunes sessionContextWindows to 50 most recent entries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-limits-prune-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'rate-limits.json');
    for (let i = 0; i < 55; i++) {
      await captureClaudeStatusLinePayload(
        JSON.stringify({
          session_id: `sess-${i}`,
          context_window: { context_window_size: 200_000 },
        }),
        filePath,
        new Date(Date.parse('2026-12-19T12:00:00Z') + i * 1000),
      );
    }
    const loaded = await loadCapturedRateLimits(filePath);
    expect(Object.keys(loaded?.sessionContextWindows ?? {})).toHaveLength(50);
    expect(loaded?.sessionContextWindows['sess-54']).toBe(200_000);
  });

  it('computes statusLine capacity with remainingPct, reset countdown, and staleness guard', () => {
    const nowMs = Date.parse('2026-12-19T12:00:00Z');
    const emptyRoll = {
      claude: { tokens5h: 100_000, usd5h: 0.5, estimated5h: false, tokens7d: 500_000, usd7d: 2.5, estimated7d: false },
      agy: { tokens5h: 640_000, usd5h: 0.95, estimated5h: true, tokens7d: 4_200_000, usd7d: 6.1, estimated7d: true },
    };

    const fresh = computeCapacityTelemetry({
      nowMs,
      captured: {
        updatedAt: '2026-12-19T11:59:00Z',
        fiveHour: { usedPct: 42, resetsAt: '2026-12-19T14:14:00Z' },
        sevenDay: { usedPct: 68, resetsAt: '2026-12-24T00:00:00Z' },
        sessionContextWindows: {},
      },
      rolling: emptyRoll,
    });
    expect(fresh.claude.source).toBe('statusline');
    expect(fresh.claude.session5h.usedPct).toBe(42);
    expect(fresh.claude.session5h.remainingPct).toBe(58);
    expect(fresh.claude.session5h.resetLabel).toBe('2h14m');
    expect(fresh.claude.session5h.stale).toBe(false);
    expect(fresh.agy.source).toBe('rollup');
    expect(fresh.agy.session5h.usedPct).toBeUndefined();

    // Expired reset timestamp marks window stale and omits old high %
    const expired = computeCapacityTelemetry({
      nowMs,
      captured: {
        updatedAt: '2026-12-19T08:00:00Z',
        fiveHour: { usedPct: 95, resetsAt: '2026-12-19T11:30:00Z' },
        sevenDay: { usedPct: 68, resetsAt: '2026-12-24T00:00:00Z' },
        sessionContextWindows: {},
      },
      rolling: emptyRoll,
    });
    expect(expired.claude.session5h.stale).toBe(true);
    expect(expired.claude.session5h.resetLabel).toBe('resetting');
    expect(expired.claude.session5h.usedPct).toBeUndefined();
    expect(expired.claude.session5h.remainingPct).toBeUndefined();
    expect(expired.claude.session5h.label).toBe('resetting');
  });

  it('serializes concurrent captureClaudeStatusLinePayload writes without dropping sessions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-limits-conc-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'rate-limits.json');
    const now = new Date('2026-12-19T12:00:00Z');

    await Promise.all([
      captureClaudeStatusLinePayload(
        JSON.stringify({ session_id: 'sess-a', context_window: { context_window_size: 1_000_000 } }),
        filePath,
        now,
      ),
      captureClaudeStatusLinePayload(
        JSON.stringify({ session_id: 'sess-b', context_window: { context_window_size: 200_000 } }),
        filePath,
        now,
      ),
    ]);

    const loaded = await loadCapturedRateLimits(filePath);
    expect(loaded?.sessionContextWindows['sess-a']).toBe(1_000_000);
    expect(loaded?.sessionContextWindows['sess-b']).toBe(200_000);
  });

  it('skips symlinks and does not attribute old undated turns to 5h via mtime when dated turns exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-limits-sec-'));
    tempDirs.push(dir);
    const claudeRoot = join(dir, 'claude-projects');
    await mkdir(join(claudeRoot, 'proj-a'), { recursive: true });
    const nowMs = Date.parse('2026-12-19T12:00:00Z');
    const t10d = new Date(nowMs - 10 * 86400 * 1000).toISOString();
    const t1h = new Date(nowMs - 3600 * 1000).toISOString();

    // File with an old dated line, an undated line after it, and a recent 1h line
    await writeFile(
      join(claudeRoot, 'proj-a', 'mixed.jsonl'),
      [
        JSON.stringify({ timestamp: t10d, type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 50_000, output_tokens: 0 } } }),
        JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 40_000, output_tokens: 0 } } }),
        JSON.stringify({ timestamp: t1h, type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 1_000, output_tokens: 0 } } }),
      ].join('\n'),
      'utf8',
    );
    // Symlink should be skipped
    const external = join(dir, 'external.jsonl');
    await writeFile(
      external,
      JSON.stringify({ timestamp: t1h, type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 77_000, output_tokens: 0 } } }),
      'utf8',
    );
    await symlink(external, join(claudeRoot, 'proj-a', 'sym.jsonl'));

    const rolling = await collectAccountRollingUsage({ nowMs, claudeProjectsRoot: claudeRoot, antigravityBrainDir: join(dir, 'none') });
    expect(rolling.claude.tokens5h).toBe(1_000);
    expect(rolling.claude.tokens7d).toBe(1_000);
  });

  it('falls back to local-budget when limits.json is configured, and rollup otherwise', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-manual-limits-'));
    tempDirs.push(dir);
    const limitsPath = join(dir, 'limits.json');
    await writeFile(
      limitsPath,
      JSON.stringify({
        agy: { session5hTokens: 2_000_000, weekly7dTokens: 10_000_000 },
        __proto__: { session5hTokens: 1 },
      }),
      'utf8',
    );
    const manual = await loadManualLimits(limitsPath);
    const cap = computeCapacityTelemetry({
      nowMs: Date.parse('2026-12-19T12:00:00Z'),
      captured: null,
      manualLimits: manual,
      rolling: {
        claude: { tokens5h: 50_000, usd5h: 0.2, estimated5h: false, tokens7d: 200_000, usd7d: 0.8, estimated7d: false },
        agy: { tokens5h: 1_000_000, usd5h: 1.5, estimated5h: true, tokens7d: 4_000_000, usd7d: 6.0, estimated7d: true },
      },
    });
    expect(cap.claude.source).toBe('rollup');
    expect(cap.claude.session5h.usedPct).toBeUndefined();
    expect(cap.agy.source).toBe('local-budget');
    expect(cap.agy.session5h.usedPct).toBe(50);
    expect(cap.agy.session5h.remainingPct).toBe(50);
    expect(cap.agy.weekly7d.usedPct).toBe(40);
  });

  it('collects account-wide 5h and 7d rolling usage across multiple projects and excludes >7d turns', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-roll-'));
    tempDirs.push(dir);
    const claudeRoot = join(dir, 'claude-projects');
    const brainDir = join(dir, 'agy-brain');
    await mkdir(join(claudeRoot, 'proj-a'), { recursive: true });
    await mkdir(join(claudeRoot, 'proj-b'), { recursive: true });
    await mkdir(join(brainDir, 'conv-1', '.system_generated', 'logs'), { recursive: true });

    const nowMs = Date.parse('2026-12-19T12:00:00Z');
    const t2h = new Date(nowMs - 2 * 3600 * 1000).toISOString();
    const t2d = new Date(nowMs - 2 * 86400 * 1000).toISOString();
    const t10d = new Date(nowMs - 10 * 86400 * 1000).toISOString();

    await writeFile(
      join(claudeRoot, 'proj-a', 's1.jsonl'),
      [
        JSON.stringify({ timestamp: t2h, type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 10_000, output_tokens: 1_000 } } }),
        JSON.stringify({ timestamp: t10d, type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 999_000, output_tokens: 1_000 } } }),
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(claudeRoot, 'proj-b', 's2.jsonl'),
      JSON.stringify({ timestamp: t2d, type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 20_000, output_tokens: 2_000 } } }),
      'utf8',
    );
    await writeFile(
      join(brainDir, 'conv-1', '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ created_at: t2h, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', input_tokens: 5_000, cache_read_tokens: 15_000, output_tokens: 500 }),
        JSON.stringify({ created_at: t2d, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', input_tokens: 30_000, cache_read_tokens: 0, output_tokens: 500 }),
      ].join('\n'),
      'utf8',
    );

    const rolling = await collectAccountRollingUsage({
      nowMs,
      claudeProjectsRoot: claudeRoot,
      antigravityBrainDir: brainDir,
    });
    expect(rolling.claude.tokens5h).toBe(11_000);
    expect(rolling.claude.tokens7d).toBe(33_000);
    expect(rolling.agy.tokens5h).toBe(20_500);
    expect(rolling.agy.tokens7d).toBe(51_000);
  });
});
