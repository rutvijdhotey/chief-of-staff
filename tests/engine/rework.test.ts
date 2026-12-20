import { describe, it, expect } from 'vitest';
import {
  detectCollisions,
  detectStaleWork,
  computeEfficiency,
  computeSessionContext,
  buildAgentTasks,
} from '../../src/engine/rework.js';

describe('rework & collision engine', () => {
  it('flags file collision when 2 active sessions edit the same file', () => {
    const s1 = {
      id: 'a',
      name: 'claude-1',
      tool: 'claude' as const,
      active: true,
      editedFiles: ['src/sync/resolver.ts'],
      totalTokens: 10000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: new Date().toISOString(),
    };
    const s2 = {
      id: 'b',
      name: 'agy-1',
      tool: 'agy' as const,
      active: true,
      editedFiles: ['src/sync/resolver.ts'],
      totalTokens: 8000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: new Date().toISOString(),
    };
    const { alerts, collidingFiles } = detectCollisions([s1, s2]);
    expect(collidingFiles.has('src/sync/resolver.ts')).toBe(true);
    expect(alerts[0].kind).toBe('Collision');
    expect(alerts[0].severity).toBe('red');

    const agents = buildAgentTasks([s1, s2], collidingFiles);
    expect(agents.every((a) => a.collision)).toBe(true);
    expect(agents[0].summary).toBe('Editing src/sync/resolver.ts');
  });

  it('ignores non-overlapping historical file edits across active sessions and excludes inactive sessions from collision badges', () => {
    const nowMs = Date.parse('2026-12-13T12:00:00Z');
    const oldEditMs = nowMs - 25 * 60 * 1000; // 25m ago (outside 10m window)
    const recentEditMs1 = nowMs - 3 * 60 * 1000; // 3m ago
    const recentEditMs2 = nowMs - 1 * 60 * 1000; // 1m ago

    const sequentialOld = {
      id: 'old-active',
      name: 'agy-old',
      tool: 'agy' as const,
      active: true,
      editedFiles: ['docs/TRACKER.md', 'web/styles.css'],
      fileLastEditedAt: {
        'docs/TRACKER.md': oldEditMs,
        'web/styles.css': recentEditMs1,
      },
      totalTokens: 5000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: new Date(nowMs - 2 * 60 * 1000).toISOString(),
    };
    const currentActive = {
      id: 'new-active',
      name: 'agy-new',
      tool: 'agy' as const,
      active: true,
      editedFiles: ['docs/TRACKER.md', 'web/styles.css'],
      fileLastEditedAt: {
        'docs/TRACKER.md': recentEditMs2,
        'web/styles.css': recentEditMs2,
      },
      totalTokens: 5000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: new Date(nowMs - 1 * 60 * 1000).toISOString(),
    };
    const historicalInactive = {
      id: 'hist-inactive',
      name: 'agy-hist',
      tool: 'agy' as const,
      active: false,
      editedFiles: ['web/styles.css'],
      fileLastEditedAt: {
        'web/styles.css': nowMs - 6 * 60 * 60 * 1000,
      },
      totalTokens: 5000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: new Date(nowMs - 6 * 60 * 60 * 1000).toISOString(),
    };

    const { alerts, collidingFiles, collidingSessionIds } = detectCollisions(
      [sequentialOld, currentActive, historicalInactive],
      { nowMs },
    );

    // docs/TRACKER.md was only edited recently by currentActive -> NOT a collision
    expect(collidingFiles.has('docs/TRACKER.md')).toBe(false);
    // web/styles.css was edited by both active sessions within 10m -> real collision
    expect(collidingFiles.has('web/styles.css')).toBe(true);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toBe('File collision on web/styles.css');
    expect(collidingSessionIds.has('old-active')).toBe(true);
    expect(collidingSessionIds.has('new-active')).toBe(true);
    expect(collidingSessionIds.has('hist-inactive')).toBe(false);

    const agents = buildAgentTasks(
      [sequentialOld, currentActive, historicalInactive],
      collidingFiles,
      collidingSessionIds,
    );
    expect(agents.find((a) => a.id === 'old-active')?.collision).toBe(true);
    expect(agents.find((a) => a.id === 'new-active')?.collision).toBe(true);
    expect(agents.find((a) => a.id === 'hist-inactive')?.collision).toBe(false);
    expect(agents.find((a) => a.id === 'old-active')?.active).toBe(true);
    expect(agents.find((a) => a.id === 'hist-inactive')?.active).toBe(false);
    // Active agents are sorted ahead of inactive ones
    expect(agents[2].id).toBe('hist-inactive');
  });

  it('flags thrash callout and lowers efficiencyPct when a session has >=3 failed tool runs', () => {
    const s = {
      id: 'a',
      name: 'claude-auth',
      tool: 'claude' as const,
      active: true,
      editedFiles: ['src/auth/sync.test.ts'],
      fileEditCounts: { 'src/auth/sync.test.ts': 5 },
      totalTokens: 100000,
      failedToolRuns: 4,
      reworkTokens: 40000,
      log: [],
      parseWarnings: 0,
      updatedAt: new Date().toISOString(),
    };
    const tel = computeEfficiency([s], 2);
    expect(tel.efficiencyPct).toBe(60);
    expect(tel.reworkPct).toBe(40);
    expect(tel.thrashCallouts.length).toBeGreaterThan(0);
  });

  it('flags stale open PRs past default 16h threshold', () => {
    const now = new Date('2026-12-12T20:00:00Z');
    const alerts = detectStaleWork({
      openPrs: [
        {
          id: 'pr-1',
          num: 1,
          title: 'Old PR',
          branch: 'b',
          diff: '+1/-0',
          ci: 'pass',
          ciText: 'pass',
          summary: '',
          age: '19h ago',
          updatedAt: '2026-12-12T01:00:00Z',
          url: '#',
        },
      ],
      lastCommitIso: '2026-12-12T19:00:00Z',
      now,
    });
    expect(alerts.some((a) => a.kind === 'Stale')).toBe(true);
  });

  it('excludes sessions older than 24h from spend24h and tokens24h', () => {
    const now = new Date('2026-12-12T20:00:00Z');
    const oldSession = {
      id: 'old',
      name: 'claude-old',
      tool: 'claude' as const,
      active: false,
      editedFiles: [],
      totalTokens: 1_000_000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-10T10:00:00Z',
    };
    const recentSession = {
      id: 'new',
      name: 'claude-new',
      tool: 'claude' as const,
      active: true,
      editedFiles: [],
      totalTokens: 100_000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-12T18:00:00Z',
    };
    const tel = computeEfficiency([oldSession, recentSession], 1, now);
    expect(tel.tokens24h).toBe('100k');
    // Fallback rate for claude input ($3/1M) on 100k tokens = ~$0.30 (estimated)
    expect(tel.spend24h).toBe('~$0.30');
    expect(tel.spendEstimated).toBe(true);
  });

  it('computes full-lifetime per-session cost on AgentTask while keeping spend24h strictly per-turn (D16)', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const threeDaysAgoMs = Date.parse('2026-12-15T10:00:00Z');
    const oneHourAgoMs = Date.parse('2026-12-18T11:00:00Z');

    const multiDayClaude = {
      id: 'multi-day',
      name: 'claude-multi',
      tool: 'claude' as const,
      active: true,
      editedFiles: ['src/app.ts'],
      totalTokens: 1_200_000,
      failedToolRuns: 0,
      turns: [
        // 3 days ago: 1M input on Sonnet 4.6 = $3.00 (should NOT bleed into 24h spend!)
        {
          timestampMs: threeDaysAgoMs,
          model: 'claude-sonnet-4-6',
          inputTokens: 1_000_000,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        // 1 hour ago: 180k cache read + 18k input + 2k output on Sonnet 4.6 = $0.138
        {
          timestampMs: oneHourAgoMs,
          model: 'claude-sonnet-4-6',
          inputTokens: 18_000,
          outputTokens: 2_000,
          cacheReadTokens: 180_000,
          cacheWriteTokens: 0,
        },
      ],
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-18T11:00:00Z',
    };

    const tel = computeEfficiency([multiDayClaude], 1, now);
    // 24h rollup only counts the 200k turn from 1 hour ago ($0.14), not the 3-day-old $3.00 turn!
    expect(tel.tokens24h).toBe('200k');
    expect(tel.spend24h).toBe('$0.14');
    expect(tel.spendEstimated).toBe(false);

    // Per-session AgentTask carries full lifetime cost ($3.00 + $0.138 = $3.14)
    const agents = buildAgentTasks([multiDayClaude], new Set());
    expect(agents).toHaveLength(1);
    expect(agents[0].costUsd).toBeCloseTo(3.138, 6);
    expect(agents[0].costLabel).toBe('$3.14');
    expect(agents[0].costEstimated).toBe(false);
    expect(agents[0].primaryModel).toBe('claude-sonnet-4-6');
    expect(agents[0].tokenBreakdown?.cacheReadTokens).toBe(180_000);
  });

  it('includes rework USD in thrash callouts', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const recentMs = Date.parse('2026-12-18T11:30:00Z');
    const thrashSession = {
      id: 'thrash-1',
      name: 'claude-loop',
      tool: 'claude' as const,
      active: true,
      editedFiles: ['src/auth.ts'],
      fileEditCounts: { 'src/auth.ts': 5 },
      totalTokens: 200_000,
      failedToolRuns: 4,
      turns: [
        {
          timestampMs: recentMs,
          model: 'claude-sonnet-4-6',
          inputTokens: 100_000,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          rework: false,
        },
        {
          timestampMs: recentMs + 1000,
          model: 'claude-sonnet-4-6',
          inputTokens: 100_000,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          rework: true,
        },
      ],
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-18T11:30:01Z',
    };
    const tel = computeEfficiency([thrashSession], 0, now);
    expect(tel.thrashCallouts).toHaveLength(1);
    expect(tel.thrashCallouts[0].reworkUsd).toBeCloseTo(0.3, 6);
    expect(tel.thrashCallouts[0].reworkCostLabel).toBe('$0.30');
    expect(tel.thrashCallouts[0].detail).toContain('$0.30');
  });

  it('computes latest-turn context occupancy and handles zero-token sessions cleanly', () => {
    const ctx = computeSessionContext({
      id: 's1',
      name: 'claude-1',
      tool: 'claude',
      active: true,
      editedFiles: [],
      totalTokens: 200_000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-19T23:00:00Z',
      turns: [
        {
          model: 'claude-sonnet-4',
          inputTokens: 10_000,
          outputTokens: 500,
          cacheReadTokens: 20_000,
          cacheWriteTokens: 0,
        },
        {
          model: 'claude-sonnet-4',
          inputTokens: 4_000,
          outputTokens: 800,
          cacheReadTokens: 138_000,
          cacheWriteTokens: 0,
        },
      ],
    });
    expect(ctx.contextTokens).toBe(142_000);
    expect(ctx.contextWindow).toBe(200_000);
    expect(ctx.contextPct).toBe(71);
    expect(ctx.contextLabel).toBe('142k/200k');

    // 1M explicit window override (e.g. from Claude statusLine)
    const agents = buildAgentTasks(
      [
        {
          id: 's1m',
          name: 'claude-1m',
          tool: 'claude',
          active: true,
          editedFiles: [],
          totalTokens: 250_000,
          failedToolRuns: 0,
          log: [],
          parseWarnings: 0,
          updatedAt: '2026-12-19T23:00:00Z',
          turns: [
            {
              model: 'claude-opus-4-6',
              inputTokens: 10_000,
              outputTokens: 500,
              cacheReadTokens: 240_000,
              cacheWriteTokens: 0,
            },
          ],
        },
      ],
      new Set(),
      undefined,
      undefined,
      { s1m: 1_000_000 },
    );
    expect(agents[0].contextTokens).toBe(250_000);
    expect(agents[0].contextWindow).toBe(1_000_000);
    expect(agents[0].contextPct).toBe(25);
    expect(agents[0].contextLabel).toBe('250k/1M');

    const emptyCtx = computeSessionContext({
      id: 's2',
      name: 'agy-2',
      tool: 'agy',
      active: true,
      editedFiles: [],
      totalTokens: 0,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-19T23:00:00Z',
      turns: [],
    });
    expect(emptyCtx.contextTokens).toBeUndefined();
    expect(emptyCtx.contextPct).toBeUndefined();
    expect(emptyCtx.contextLabel).toBeUndefined();
  });

  it('infers 1M window for Claude sessions whose context tokens exceed 200k without statusLine or [1m] suffix', () => {
    const ctx = computeSessionContext({
      id: 's-1m-inferred',
      name: 'claude-5-5',
      tool: 'claude',
      active: true,
      editedFiles: [],
      totalTokens: 296_280,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-19T17:06:00Z',
      turns: [
        {
          model: 'claude-sonnet-5-5',
          inputTokens: 2,
          outputTokens: 601,
          cacheReadTokens: 295_402,
          cacheWriteTokens: 275,
        },
      ],
    });
    expect(ctx.contextTokens).toBe(295_679);
    expect(ctx.contextWindow).toBe(1_000_000);
    expect(ctx.contextPct).toBe(30);
    expect(ctx.contextLabel).toBe('296k/1M');

    // Post-compaction turn stays on 1M window when an earlier turn in the same session exceeded 200k
    const compacted = computeSessionContext({
      id: 's-1m-compacted',
      name: 'claude-5-5-compacted',
      tool: 'claude',
      active: true,
      editedFiles: [],
      totalTokens: 350_000,
      failedToolRuns: 0,
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-19T17:06:00Z',
      turns: [
        {
          model: 'claude-opus-5-5',
          inputTokens: 100,
          outputTokens: 400,
          cacheReadTokens: 250_000,
          cacheWriteTokens: 0,
        },
        {
          model: 'claude-opus-5-5',
          inputTokens: 100,
          outputTokens: 300,
          cacheReadTokens: 79_900,
          cacheWriteTokens: 0,
        },
      ],
    });
    expect(compacted.contextTokens).toBe(80_000);
    expect(compacted.contextWindow).toBe(1_000_000);
    expect(compacted.contextPct).toBe(8);
    expect(compacted.contextLabel).toBe('80k/1M');
  });
});
