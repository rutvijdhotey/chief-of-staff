import { describe, it, expect } from 'vitest';
import {
  detectCollisions,
  detectStaleWork,
  computeEfficiency,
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
    expect(tel.spend24h).toBe('$0.60');
  });
});
