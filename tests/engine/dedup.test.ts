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

    const r1 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [] });
    await engine.restoreAutoResolved(r1.autoResolved[0].id);

    // Reload from disk to prove persistence across restarts
    const engine2 = new DedupEngine({
      cachePath,
      llmCompare: async () => ({ resolved: true, reason: 'Matched PR #104' }),
    });
    const r2 = await engine2.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [] });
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

    const r1 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [] });
    expect(r1.needsMe).toHaveLength(1);
    expect(calls).toBe(1);

    const r2 = await engine.evaluate({ sessions: [s1], mergedPrs: [], hookEvents: [] });
    expect(r2.autoResolved).toHaveLength(1);
    expect(calls).toBe(2);
  });
});
