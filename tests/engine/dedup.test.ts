import { describe, it, expect } from 'vitest';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DedupEngine, computeNextMoves, getAlertFingerprint } from '../../src/engine/dedup.js';
import { detectStaleWork } from '../../src/engine/rework.js';
import { isQuestionText } from '../../src/collectors/shared.js';

describe('dedup engine', () => {
  it('auto-resolves a question answered in another session and caches by hash', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-dedup-'));
    let llmCalls = 0;
    const engine = new DedupEngine({
      cachePath: join(dir, 'cache.json'),
      llmCompare: async () => {
        llmCalls++;
        return { resolved: true, reason: 'Answered "sqlite-vec" in Claude sess_7b1c' };
      },
    });
    const s1 = {
      id: 'agy-1',
      name: 'agy-1',
      tool: 'agy' as const,
      active: false,
      editedFiles: [],
      totalTokens: 100,
      failedToolRuns: 0,
      pendingQuestion: 'Which vector index format for local cache?',
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-12T10:00:00Z',
    };
    const s2 = {
      id: 'cc-2',
      name: 'cc-2',
      tool: 'claude' as const,
      active: false,
      editedFiles: [],
      totalTokens: 100,
      failedToolRuns: 0,
      recentUserAnswers: ['Use sqlite-vec for MVP'],
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-12T12:00:00Z',
    };

    const r1 = await engine.evaluate({
      sessions: [s1, s2],
      mergedPrs: [],
      hookEvents: [],
      nowMs: Date.parse('2026-12-12T10:30:00Z'),
    });
    expect(r1.needsMe).toHaveLength(0);
    expect(r1.autoResolved).toHaveLength(1);
    expect(r1.autoResolved[0].reason).toContain('sqlite-vec');

    // Second run with identical hash must hit cache, not call LLM again
    await engine.evaluate({
      sessions: [s1, s2],
      mergedPrs: [],
      hookEvents: [],
      nowMs: Date.parse('2026-12-12T10:30:00Z'),
    });
    expect(llmCalls).toBe(1);
  });

  it('persists Restore override so next evaluate() does not re-suppress the item', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-restore-'));
    const cachePath = join(dir, 'cache.json');
    const engine = new DedupEngine({
      cachePath,
      llmCompare: async () => ({ resolved: true, reason: 'Matched PR #104' }),
    });
    const s1 = {
      id: 'agy-1',
      name: 'agy-1',
      tool: 'agy' as const,
      active: false,
      editedFiles: [],
      totalTokens: 100,
      failedToolRuns: 0,
      pendingQuestion: 'Include rollback in PR #104?',
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-12T10:00:00Z',
    };

    const evalNowMs = Date.parse('2026-12-12T10:30:00Z');
    const r1 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [], nowMs: evalNowMs });
    await engine.restoreAutoResolved(r1.autoResolved[0].id);

    // Reload from disk to prove persistence across restarts
    const engine2 = new DedupEngine({
      cachePath,
      llmCompare: async () => ({ resolved: true, reason: 'Matched PR #104' }),
    });
    const r2 = await engine2.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [], nowMs: evalNowMs });
    expect(r2.needsMe).toHaveLength(1);
    expect(r2.needsMe[0].kind).toBe('Restored');
    expect(r2.autoResolved).toHaveLength(0);
  });

  it('runs deterministic degraded mode when no LLM key/callback is configured', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-degraded-'));
    const engine = new DedupEngine({ cachePath: join(dir, 'cache.json') });
    const s1 = {
      id: 'agy-1',
      name: 'agy-1',
      tool: 'agy' as const,
      active: false,
      editedFiles: [],
      totalTokens: 100,
      failedToolRuns: 0,
      pendingQuestion: 'Should PR #104 include migration rollback?',
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-12T10:00:00Z',
    };
    const r = await engine.evaluate({
      sessions: [s1],
      mergedPrs: [{ id: 'pr-104', num: 104, title: 'docs(plan)', mergedAt: '2h ago', summary: '' }],
      hookEvents: [],
      nowMs: Date.parse('2026-12-12T10:30:00Z'),
    });
    expect(r.autoResolved).toHaveLength(1);
    expect(r.autoResolved[0].reason).toContain('#104');
  });

  it('computes up to 3 executive next moves prioritizing green PRs, Needs Me, and alerts', () => {
    const moves = computeNextMoves({
      openPrs: [
        { id: 'pr-108', num: 108, title: 'Add mutex', branch: 'b', diff: '+10/-2', ci: 'pass', ciText: 'CI pass', summary: '', age: '1h', url: '#' },
      ],
      needsMe: [
        { id: 'nm-1', kind: 'Permission', tool: 'claude', sessionId: 's1', sessionName: 'claude-1', ticket: 'T-1', title: 'Approve npm test?', age: '2m', updatedAt: '', quickReplies: [], logTail: [] },
      ],
      alerts: [
        { id: 'al-1', kind: 'Collision', severity: 'red', title: 'Collision on resolver.ts', detail: '' },
      ],
    });
    expect(moves).toHaveLength(3);
    expect(moves[0].type).toBe('pr');
    expect(moves[1].type).toBe('nm');
    expect(moves[2].type).toBe('alert');
  });

  it('does not poison hashCache when llmCompare throws a transient error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-llm-retry-'));
    let calls = 0;
    const engine = new DedupEngine({
      cachePath: join(dir, 'cache.json'),
      llmCompare: async () => {
        calls++;
        if (calls === 1) throw new Error('429 rate limited');
        return { resolved: true, reason: 'Answered on retry' };
      },
    });
    const s1 = {
      id: 'agy-1',
      name: 'agy-1',
      tool: 'agy' as const,
      active: false,
      editedFiles: [],
      totalTokens: 100,
      failedToolRuns: 0,
      pendingQuestion: 'Which cache backend?',
      log: [],
      parseWarnings: 0,
      updatedAt: '2026-12-12T10:00:00Z',
    };

    const evalNowMs = Date.parse('2026-12-12T10:30:00Z');
    const r1 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [], nowMs: evalNowMs });
    expect(r1.needsMe).toHaveLength(1);
    expect(calls).toBe(1);

    const r2 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [], nowMs: evalNowMs });
    expect(r2.autoResolved).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it('drops Stop hooks, clears stale/superseded hooks, dedupes permission notifications, and attaches session summary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-hooks-'));
    const engine = new DedupEngine({ cachePath: join(dir, 'cache.json') });
    const nowMs = Date.parse('2026-12-13T14:00:00Z');

    const sessions = [
      {
        id: 'sess-live',
        name: 'claude-sess-liv',
        tool: 'claude' as const,
        active: true,
        editedFiles: [],
        totalTokens: 1000,
        failedToolRuns: 0,
        ticket: 'SIRI-01',
        summary: 'Wire Siri capture intent handler',
        log: ['[claude] Running tests'],
        parseWarnings: 0,
        updatedAt: '2026-12-13T13:58:00Z', // 2m ago (matches hook)
      },
      {
        id: 'sess-moved-on',
        name: 'claude-sess-mov',
        tool: 'claude' as const,
        active: true,
        editedFiles: [],
        totalTokens: 1000,
        failedToolRuns: 0,
        summary: 'Already continued after approval',
        log: [],
        parseWarnings: 0,
        updatedAt: '2026-12-13T13:59:30Z', // advanced 90s AFTER hook at 13:58:00
      },
      {
        id: 'sess-stopped',
        name: 'claude-sess-sto',
        tool: 'claude' as const,
        active: false,
        editedFiles: [],
        totalTokens: 1000,
        failedToolRuns: 0,
        summary: 'Completed turn cleanly',
        log: [],
        parseWarnings: 0,
        updatedAt: '2026-12-13T13:55:00Z',
      },
    ];

    const hookEvents = [
      // 1. Live PermissionRequest + duplicate Notification -> should keep ONLY PermissionRequest, enriched with summary
      {
        event: 'PermissionRequest' as const,
        tool: 'claude' as const,
        sessionId: 'sess-live',
        message: 'Bash',
        timestamp: '2026-12-13T13:58:00Z',
      },
      {
        event: 'Notification' as const,
        tool: 'claude' as const,
        sessionId: 'sess-live',
        message: 'Claude needs your permission to use Bash',
        timestamp: '2026-12-13T13:58:01Z',
      },
      // 2. PermissionRequest followed by Stop -> Stop clears it and never creates a Stop item
      {
        event: 'PermissionRequest' as const,
        tool: 'claude' as const,
        sessionId: 'sess-stopped',
        message: 'Bash',
        timestamp: '2026-12-13T13:54:00Z',
      },
      {
        event: 'Stop' as const,
        tool: 'claude' as const,
        sessionId: 'sess-stopped',
        message: 'Stop',
        timestamp: '2026-12-13T13:55:00Z',
      },
      // 3. Hook superseded by newer session transcript -> auto-cleared
      {
        event: 'PermissionRequest' as const,
        tool: 'claude' as const,
        sessionId: 'sess-moved-on',
        message: 'Bash',
        timestamp: '2026-12-13T13:58:00Z',
      },
      // 4. Stale hook (>15m old) -> auto-cleared
      {
        event: 'PermissionRequest' as const,
        tool: 'claude' as const,
        sessionId: 'sess-old-orphan',
        message: 'Bash',
        timestamp: '2026-12-13T13:00:00Z',
      },
    ];

    const res = await engine.evaluate({ sessions, mergedPrs: [], hookEvents, nowMs });
    expect(res.needsMe).toHaveLength(1);
    expect(res.needsMe[0].sessionId).toBe('sess-live');
    expect(res.needsMe[0].kind).toBe('Permission');
    expect(res.needsMe[0].title).toBe('Bash');
    expect(res.needsMe[0].sessionSummary).toBe('Wire Siri capture intent handler');
    expect(res.needsMe[0].ticket).toBe('SIRI-01');
  });

  it('keeps stale-branch alert dismissed as hours tick (52h -> 53h) and re-shows when lastCommitIso changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-stale-fp-'));
    const engine = new DedupEngine({ cachePath: join(dir, 'cache.json') });

    const commit1 = '2026-12-10T00:00:00Z';
    const alerts52h = detectStaleWork({
      openPrs: [],
      lastCommitIso: commit1,
      now: new Date('2026-12-12T04:00:00Z'), // 52h later
    });
    expect(alerts52h).toHaveLength(1);
    expect(alerts52h[0].title).toBe('No commits for 52h');

    await engine.dismissAlert(alerts52h[0].id, getAlertFingerprint(alerts52h[0]));

    // 1 hour later (53h) -> same commit -> stays dismissed
    const alerts53h = detectStaleWork({
      openPrs: [],
      lastCommitIso: commit1,
      now: new Date('2026-12-12T05:00:00Z'),
    });
    expect(alerts53h[0].title).toBe('No commits for 53h');
    expect(await engine.filterAlerts(alerts53h)).toHaveLength(0);

    // New commit lands and later becomes stale -> different fingerprint -> reappears
    const alertsNewCommit = detectStaleWork({
      openPrs: [],
      lastCommitIso: '2026-12-12T06:00:00Z',
      now: new Date('2026-12-13T06:00:00Z'),
    });
    expect(await engine.filterAlerts(alertsNewCommit)).toHaveLength(1);
  });

  it('handles corrupt cache JSON, prototype-pollution keys, >512-char fingerprints, concurrent cold-start dismissals, and write-queue recovery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-dedup-resilience-'));
    const cachePath = join(dir, 'cache.json');

    // 1. Corrupt JSON degrades cleanly
    await writeFile(cachePath, '{corrupt json', 'utf8');
    const engine1 = new DedupEngine({ cachePath });
    const longAlert = {
      id: 'drift-long',
      kind: 'Drift' as const,
      severity: 'amber' as const,
      title: 'Long drift',
      detail: 'x'.repeat(700),
    };
    expect(await engine1.filterAlerts([longAlert])).toHaveLength(1);

    // 2. Concurrent cold-start dismissals on a fresh instance preserve both keys
    const engine2 = new DedupEngine({ cachePath });
    await Promise.all([
      engine2.dismissAlert('alert-a', 'fp-a'),
      engine2.dismissAlert('alert-b', 'fp-b'),
      engine2.dismissAlert(longAlert.id, getAlertFingerprint(longAlert)),
      engine2.dismissAlert('__proto__', 'polluted'),
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const engine3 = new DedupEngine({ cachePath });
    const filtered = await engine3.filterAlerts([
      { id: 'alert-a', kind: 'Blocked', severity: 'amber', title: 'A', detail: 'A', fingerprint: 'fp-a' },
      { id: 'alert-b', kind: 'Blocked', severity: 'amber', title: 'B', detail: 'B', fingerprint: 'fp-b' },
      longAlert,
      { id: 'alert-c', kind: 'Blocked', severity: 'amber', title: 'C', detail: 'C', fingerprint: 'fp-c' },
    ]);
    expect(filtered.map((a) => a.id)).toEqual(['alert-c']);

    // 3. Transient write failure does not poison writeQueue
    const roDir = await mkdtemp(join(tmpdir(), 'cos-dedup-ro-'));
    const roCachePath = join(roDir, 'cache.json');
    const engine4 = new DedupEngine({ cachePath: roCachePath });
    await chmod(roDir, 0o500);
    await expect(engine4.dismissAlert('fail-1', 'fp-1')).rejects.toThrow();
    await chmod(roDir, 0o700);
    await expect(engine4.dismissAlert('ok-2', 'fp-2')).resolves.toBeUndefined();
  });

  it('never emits Thrash Escalation, drops superseded/stale (>2h) questions, and rejects info-only status updates (D18)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-d18-triage-'));
    const engine = new DedupEngine({ cachePath: join(dir, 'cache.json') });
    const nowMs = Date.parse('2026-12-22T08:00:00Z');

    const res = await engine.evaluate({
      sessions: [
        {
          id: 'thrash-session',
          name: 'claude-thrash',
          tool: 'claude',
          active: true,
          editedFiles: ['src/app.ts'],
          totalTokens: 5000,
          failedToolRuns: 8,
          log: [],
          parseWarnings: 0,
          updatedAt: '2026-12-22T07:59:00Z',
        },
        {
          id: 'stale-q',
          name: 'claude-stale',
          tool: 'claude',
          active: false,
          editedFiles: [],
          totalTokens: 1000,
          failedToolRuns: 0,
          pendingQuestion: 'Should we rename the folder?',
          log: [],
          parseWarnings: 0,
          updatedAt: '2026-12-22T04:00:00Z', // 4h old -> dropped
        },
        {
          id: 'superseded-parent',
          name: 'claude-parent',
          tool: 'claude',
          active: false,
          editedFiles: [],
          totalTokens: 1000,
          failedToolRuns: 0,
          pendingQuestion: 'Should we merge ticket 09?',
          log: [],
          parseWarnings: 0,
          updatedAt: '2026-12-22T07:50:00Z',
        },
        {
          id: 'fresh-q',
          name: 'claude-fresh',
          tool: 'claude',
          active: true,
          editedFiles: [],
          totalTokens: 1000,
          failedToolRuns: 0,
          pendingQuestion: 'Ready to open PR into v2?',
          log: [],
          parseWarnings: 0,
          updatedAt: '2026-12-22T07:55:00Z',
        },
        {
          id: 'bad-ts-q',
          name: 'claude-bad-ts',
          tool: 'claude',
          active: false,
          editedFiles: [],
          totalTokens: 1000,
          failedToolRuns: 0,
          pendingQuestion: 'Should we keep this?',
          log: [],
          parseWarnings: 0,
          updatedAt: 'not-a-timestamp',
        },
      ],
      mergedPrs: [],
      hookEvents: [
        {
          id: 'hk-sup',
          event: 'PermissionRequest',
          tool: 'claude',
          sessionId: 'superseded-parent',
          message: 'Bash',
          timestamp: '2026-12-22T07:58:00Z',
        },
      ],
      nowMs,
      supersededSessionIds: new Set(['superseded-parent']),
    });

    expect(res.needsMe.map((x) => x.sessionId)).toEqual(['fresh-q']);

    // Tightened isQuestionText rejects status summaries with "approve" and bold headings
    expect(isQuestionText('Blog writing 06, 08 and 09 merged. Release build ready for write, edit and approve check.')).toBe(false);
    expect(isQuestionText("**What's in driftbook-brand?**")).toBe(false);
    expect(isQuestionText('Ready to open PR into v2?')).toBe(true);
    expect(isQuestionText('Should we use silent mutex retry or force re-auth?')).toBe(true);
  });
});
