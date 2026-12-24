import { describe, it, expect } from 'vitest';
import { buildWorkstreamLanes } from '../../src/engine/lanes.js';
import { buildAgentTasks } from '../../src/engine/rework.js';
import type { RawSession } from '../../src/types.js';

function makeSession(overrides: Partial<RawSession> & { id: string }): RawSession {
  return {
    name: `claude-${overrides.id}`,
    tool: 'claude',
    active: false,
    editedFiles: [],
    totalTokens: 1000,
    failedToolRuns: 0,
    log: [],
    parseWarnings: 0,
    updatedAt: '2026-12-22T08:00:00Z',
    ...overrides,
  };
}

describe('workstream lanes engine (D18)', () => {
  const nowMs = Date.parse('2026-12-22T08:05:00Z');

  it('keeps the full lane name, whether from the branch or the chat title', () => {
    const sessions = [
      makeSession({ id: 'a', active: true, branch: 'feat/a-branch-name-well-past-twenty-six-characters', summary: 'A' }),
      makeSession({ id: 'b', active: true, branch: 'v2', summary: 'Build: prune old chat scratch folders' }),
    ];
    const res = buildWorkstreamLanes({
      sessions,
      agents: buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length),
      worktrees: [{ path: '/repo', branch: 'v2', isMain: true }],
      defaultBranch: 'v2',
      nowMs,
    });
    expect(res.lanes.map((l) => l.name).sort()).toEqual([
      'Build: prune old chat scratch folders',
      'a-branch-name-well-past-twenty-six-characters',
    ]);
  });

  it('collapses nested handoff chains into one lane, marks parents superseded, and routes main-branch one-offs to standaloneAgents', () => {
    const sessions: RawSession[] = [
      makeSession({
        id: 'blog-05',
        branch: 'claude/blog-story',
        handoffGroupKey: 'handoff:local_abc',
        summary: 'Blog writing 05: release',
        updatedAt: '2026-12-22T06:00:00Z',
      }),
      makeSession({
        id: 'blog-10',
        active: true,
        branch: 'claude/blog-story',
        handoffGroupKey: 'handoff:local_abc',
        summary: 'Blog writing 10: docs, release, phone check',
        editedFiles: ['docs/ARCHITECTURE.md'],
        lastActivity: 'Fixing consistency-check findings',
        updatedAt: '2026-12-22T08:04:00Z',
      }),
      makeSession({
        id: 'hb-09',
        branch: 'feat/heartbeat-09',
        worktreePath: '/repo/.claude/worktrees/heartbeat',
        summary: 'Heartbeat 09: the health page',
        editedFiles: ['web/health/page.tsx'],
        updatedAt: '2026-12-22T07:50:00Z',
      }),
      makeSession({
        id: 'blog-07',
        branch: 'feat/blog-07-safety',
        summary: 'Blog 07 server edits',
        updatedAt: '2026-12-22T07:00:00Z',
      }),
      makeSession({
        id: 'branding',
        branch: 'v2',
        summary: 'App branding folder',
        updatedAt: '2026-12-21T23:00:00Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [
        { path: '/repo', branch: 'v2', isMain: true },
        { path: '/repo/.claude/worktrees/heartbeat', branch: 'feat/heartbeat-09', isMain: false },
      ],
      defaultBranch: 'v2',
      waitingSessionIds: new Set(['hb-09']),
      nowMs,
    });

    expect(res.lanes).toHaveLength(3);
    // Sorted Live -> Waiting -> Idle
    expect(res.lanes.map((l) => [l.name, l.status])).toEqual([
      ['blog-story', 'live'],
      ['heartbeat-09', 'waiting'],
      ['blog-07-safety', 'idle'],
    ]);

    const blogLane = res.lanes[0];
    expect(blogLane.handoffCount).toBe(2);
    expect(blogLane.tip.id).toBe('blog-10');
    expect(blogLane.trail.map((t) => t.id)).toEqual(['blog-05', 'blog-10']);
    expect(res.supersededSessionIds.has('blog-05')).toBe(true);
    expect(res.supersededSessionIds.has('blog-10')).toBe(false);

    expect(res.standaloneAgents.map((a) => a.id)).toEqual(['branding']);
  });

  it('drops lanes older than 24h, parking the ones whose worktree is still open', () => {
    const sessions: RawSession[] = [
      makeSession({
        id: 'old-closed',
        branch: 'feat/old-closed',
        summary: 'Old closed branch',
        updatedAt: '2026-12-20T01:00:00Z',
      }),
      makeSession({
        id: 'old-open-wt',
        branch: 'feat/open-wt',
        worktreePath: '/repo/.claude/worktrees/open-wt',
        summary: 'Long-lived open worktree',
        updatedAt: '2026-12-20T01:00:00Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [
        { path: '/repo', branch: 'main', isMain: true },
        { path: '/repo/.claude/worktrees/open-wt', branch: 'feat/open-wt', isMain: false },
      ],
      defaultBranch: 'main',
      nowMs,
    });

    expect(res.lanes).toEqual([]);
    expect(res.parkedLanes.map((l) => [l.tip.id, l.status, l.reason])).toEqual([
      ['old-open-wt', 'parked', 'Quiet 2d · worktree open'],
    ]);
  });

  it('produces unique lane IDs for long worktree paths, chains parentSessionId, and respects custom defaultBranch', () => {
    const wt1 = '/Users/rutvijdhotey/Documents/Antigravity Projects/notebound/.claude/worktrees/blog-story-lane';
    const wt2 = '/Users/rutvijdhotey/Documents/Antigravity Projects/notebound/.claude/worktrees/heartbeat-lane';
    const sessions: RawSession[] = [
      makeSession({
        id: 'wt-1',
        branch: 'v2',
        worktreePath: wt1,
        summary: 'Blog worktree',
        updatedAt: '2026-12-22T08:03:00Z',
      }),
      makeSession({
        id: 'wt-2',
        branch: 'v2',
        worktreePath: wt2,
        summary: 'Heartbeat worktree',
        updatedAt: '2026-12-22T08:02:00Z',
      }),
      makeSession({
        id: 'parent-1',
        branch: 'v2',
        summary: 'Parent chat',
        updatedAt: '2026-12-22T07:00:00Z',
      }),
      makeSession({
        id: 'child-1',
        parentSessionId: 'parent-1',
        branch: 'v2',
        summary: 'Child chat',
        updatedAt: '2026-12-22T08:01:00Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [
        { path: '/Users/rutvijdhotey/Documents/Antigravity Projects/notebound', branch: 'v2', isMain: true },
        { path: wt1, branch: 'v2', isMain: false },
        { path: wt2, branch: 'v2', isMain: false },
      ],
      defaultBranch: 'v2',
      nowMs,
    });

    expect(res.lanes).toHaveLength(3);
    const ids = new Set(res.lanes.map((l) => l.id));
    expect(ids.size).toBe(3);
    // Worktrees on defaultBranch 'v2' use worktree basename, not 'v2'
    expect(res.lanes.map((l) => l.name)).toContain('blog-story-lane');
    expect(res.lanes.map((l) => l.name)).toContain('heartbeat-lane');
    // parentSessionId chain collapsed into 1 lane and marked parent superseded
    const chainLane = res.lanes.find((l) => l.tip.id === 'child-1');
    expect(chainLane?.handoffCount).toBe(2);
    expect(res.supersededSessionIds.has('parent-1')).toBe(true);
  });

  it('auto-resolves lanes whose branch is merged (PR or local git) or whose worktree was removed, listing recent ones as finished with the reason', () => {
    const sessions: RawSession[] = [
      // Lane 1: PR squash-merged 2m ago (worktree still on disk, Claude active flag still true)
      makeSession({
        id: 'merged-pr-parent',
        branch: 'feat/merged-pr',
        worktreePath: '/repo/.claude/worktrees/merged-pr',
        handoffGroupKey: 'handoff:merged-pr',
        summary: 'Parent merged PR chat',
        updatedAt: '2026-12-22T07:30:00Z',
      }),
      makeSession({
        id: 'merged-pr-tip',
        active: true,
        branch: 'feat/merged-pr',
        worktreePath: '/repo/.claude/worktrees/merged-pr',
        handoffGroupKey: 'handoff:merged-pr',
        summary: 'Merged PR tip chat',
        updatedAt: '2026-12-22T08:02:00Z',
      }),
      // Lane 2: Locally merged branch (no GitHub PR)
      makeSession({
        id: 'merged-local',
        branch: 'feat/local-merge',
        summary: 'Locally merged branch',
        updatedAt: '2026-12-22T07:40:00Z',
      }),
      // Lane 3: Worktree removed from disk (within 24h)
      makeSession({
        id: 'removed-wt',
        active: true,
        branch: 'feat/removed-wt',
        worktreePath: '/repo/.claude/worktrees/gone',
        summary: 'Removed worktree lane',
        updatedAt: '2026-12-22T08:01:00Z',
      }),
      // Lane 4: Active unmerged worktree (should stay in lanes)
      makeSession({
        id: 'still-open',
        active: true,
        branch: 'feat/still-open',
        worktreePath: '/repo/.claude/worktrees/still-open',
        summary: 'Still open lane',
        updatedAt: '2026-12-22T08:04:00Z',
      }),
      // Lane 5: New session started >1m AFTER PR merged on same branch name (should stay in lanes)
      makeSession({
        id: 'reused-branch',
        active: true,
        branch: 'feat/reused',
        summary: 'Follow-up work after merge',
        updatedAt: '2026-12-22T08:04:30Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [
        { path: '/repo', branch: 'main', isMain: true },
        { path: '/repo/.claude/worktrees/merged-pr', branch: 'feat/merged-pr', isMain: false },
        { path: '/repo/.claude/worktrees/still-open', branch: 'feat/still-open', isMain: false },
      ],
      defaultBranch: 'main',
      mergedPrs: [
        {
          id: 'pr-10',
          num: 10,
          title: 'Merged PR',
          branch: 'feat/merged-pr',
          mergedAt: '2m ago',
          mergedAtIso: '2026-12-22T08:03:00Z',
          summary: 'Merged PR',
        },
        {
          id: 'pr-9',
          num: 9,
          title: 'Earlier PR on reused branch',
          branch: 'feat/reused',
          mergedAt: '35m ago',
          mergedAtIso: '2026-12-22T07:30:00Z',
          summary: 'Earlier PR',
        },
      ],
      branches: new Map([['feat/local-merge', { merged: true, remoteGone: false }]]),
      nowMs,
    });

    expect(res.lanes.map((l) => l.tip.id)).toEqual(['reused-branch', 'still-open']);
    expect(res.standaloneAgents).toEqual([]);
    expect(res.finishedLanes.map((l) => [l.tip.id, l.status, l.reason])).toEqual([
      ['merged-pr-tip', 'finished', 'PR #10 merged 2m ago'],
      ['removed-wt', 'finished', 'Worktree removed'],
      ['merged-local', 'finished', 'Branch merged'],
    ]);
    expect(res.supersededSessionIds.has('merged-pr-parent')).toBe(true);
  });

  it('does not force inactive or stopped sessions to stay live for 15 minutes', () => {
    const sessions: RawSession[] = [
      makeSession({
        id: 'agy-finished',
        tool: 'agy',
        active: false,
        branch: 'feat/agy-done',
        summary: 'Antigravity finished 2m ago',
        updatedAt: '2026-12-22T08:03:00Z',
      }),
      makeSession({
        id: 'claude-stopped',
        tool: 'claude',
        active: true,
        branch: 'feat/claude-stopped',
        summary: 'Claude stopped via Stop hook',
        updatedAt: '2026-12-22T08:04:00Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [{ path: '/repo', branch: 'main', isMain: true }],
      defaultBranch: 'main',
      stoppedSessionIds: new Set(['claude-stopped']),
      nowMs,
    });

    expect(res.lanes.map((l) => [l.tip.id, l.status])).toEqual([
      ['claude-stopped', 'idle'],
      ['agy-finished', 'idle'],
    ]);
  });

  it('treats the main worktree integration branch (e.g. v2 when origin/HEAD is main) as a default branch and anchors handoff chains to the newest worktree', () => {
    const sessions: RawSession[] = [
      // Two unrelated one-off chats on main worktree branch 'v2' (even though origin/HEAD is 'main')
      makeSession({
        id: 'v2-chat-1',
        branch: 'v2',
        summary: 'GitHub Actions minutes efficiency',
        updatedAt: '2026-12-22T08:04:00Z',
      }),
      makeSession({
        id: 'v2-chat-2',
        branch: 'v2',
        summary: 'Recall vs show progress script',
        updatedAt: '2026-12-22T08:03:00Z',
      }),
      // Handoff chain where tip is in heartbeat worktree and older parent was in a different worktree
      makeSession({
        id: 'hb-tip',
        branch: 'heartbeat/04-pushover',
        worktreePath: '/repo/.claude/worktrees/heartbeat-a77309',
        handoffGroupKey: 'handoff:hb',
        summary: 'Heartbeat 09b',
        updatedAt: '2026-12-22T08:02:00Z',
      }),
      makeSession({
        id: 'hb-parent',
        branch: 'heartbeat/04-pushover',
        worktreePath: '/repo/.claude/worktrees/older-wt',
        handoffGroupKey: 'handoff:hb',
        summary: 'Heartbeat 01',
        updatedAt: '2026-12-22T06:00:00Z',
      }),
      // Another session directly in the same heartbeat worktree (no handoff key)
      makeSession({
        id: 'hb-plan',
        branch: 'heartbeat/04-pushover',
        worktreePath: '/repo/.claude/worktrees/heartbeat-a77309',
        summary: 'Heartbeat plan and tickets',
        updatedAt: '2026-12-22T07:00:00Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [
        { path: '/repo', branch: 'v2', isMain: true },
        { path: '/repo/.claude/worktrees/heartbeat-a77309', branch: 'heartbeat/04-pushover', isMain: false },
      ],
      defaultBranch: 'main',
      nowMs,
    });

    // 'v2' chats should NOT collapse into a fake 'v2' lane; they belong in standaloneAgents
    expect(res.lanes.map((l) => l.name)).toEqual(['heartbeat/04-pushover']);
    // All 3 heartbeat sessions (chain + same-worktree chat) collapse into ONE lane, not two duplicates
    expect(res.lanes[0].handoffCount).toBe(3);
    expect(res.standaloneAgents.map((a) => a.id)).toEqual(['v2-chat-1', 'v2-chat-2']);
  });

  it('gives each live or waiting base-branch chat its own lane and resolves it to standaloneAgents once done', () => {
    const sessions: RawSession[] = [
      makeSession({
        id: 'live-1',
        active: true,
        branch: 'v2',
        summary: 'Recall vs show progress script',
        updatedAt: '2026-12-22T08:04:00Z',
      }),
      makeSession({
        id: 'live-2',
        active: true,
        branch: 'v2',
        summary: 'GitHub Actions minutes efficiency',
        updatedAt: '2026-12-22T08:03:00Z',
      }),
      makeSession({
        id: 'live-stopped',
        active: true,
        branch: 'v2',
        summary: 'Stopped chat on v2',
        updatedAt: '2026-12-22T08:02:00Z',
      }),
      makeSession({
        id: 'done-1',
        active: false,
        branch: 'v2',
        summary: 'Finished chat on v2',
        updatedAt: '2026-12-22T07:30:00Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [{ path: '/repo', branch: 'v2', isMain: true }],
      defaultBranch: 'main',
      stoppedSessionIds: new Set(['live-stopped']),
      nowMs,
    });

    // Only the 2 genuinely live base-branch chats appear as separate lanes (no flip-flopping single v2 lane)
    expect(res.lanes.map((l) => [l.tip.id, l.status])).toEqual([
      ['live-1', 'live'],
      ['live-2', 'live'],
    ]);
    // Stopped & finished base-branch chats auto-resolve into standaloneAgents
    expect(res.standaloneAgents.map((a) => a.id)).toEqual(['live-stopped', 'done-1']);
  });

  it('invariant: every un-stopped, unmerged active session surfaces in lanes and never in standaloneAgents', () => {
    const activeSessions: RawSession[] = [
      makeSession({
        id: 'act-base-1',
        active: true,
        branch: 'v2',
        summary: 'Active base branch chat 1',
        updatedAt: '2026-12-22T08:04:00Z',
      }),
      makeSession({
        id: 'act-base-2',
        active: true,
        branch: 'v2',
        summary: 'Active base branch chat 2',
        updatedAt: '2026-12-22T08:03:30Z',
      }),
      makeSession({
        id: 'act-feat',
        active: true,
        branch: 'feat/in-progress',
        summary: 'Active feature branch chat',
        updatedAt: '2026-12-22T08:03:00Z',
      }),
      makeSession({
        id: 'act-wt',
        active: true,
        branch: 'feat/wt-in-progress',
        worktreePath: '/repo/.claude/worktrees/wt-live',
        summary: 'Active worktree chat',
        updatedAt: '2026-12-22T08:02:30Z',
      }),
      makeSession({
        id: 'act-chain-tip',
        active: true,
        branch: 'v2',
        handoffGroupKey: 'handoff:live-chain',
        summary: 'Active handoff chain tip',
        updatedAt: '2026-12-22T08:02:00Z',
      }),
    ];
    const sessions: RawSession[] = [
      ...activeSessions,
      makeSession({
        id: 'chain-parent',
        active: false,
        branch: 'v2',
        handoffGroupKey: 'handoff:live-chain',
        summary: 'Older parent in chain',
        updatedAt: '2026-12-22T07:00:00Z',
      }),
      makeSession({
        id: 'idle-base',
        active: false,
        branch: 'v2',
        summary: 'Finished base chat',
        updatedAt: '2026-12-22T07:30:00Z',
      }),
    ];

    const agents = buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length);
    const res = buildWorkstreamLanes({
      sessions,
      agents,
      worktrees: [
        { path: '/repo', branch: 'v2', isMain: true },
        { path: '/repo/.claude/worktrees/wt-live', branch: 'feat/wt-in-progress', isMain: false },
      ],
      defaultBranch: 'main',
      nowMs,
    });

    const laneTipIds = new Set(res.lanes.map((l) => l.tip.id));
    const standaloneIds = new Set(res.standaloneAgents.map((a) => a.id));
    for (const s of activeSessions) {
      expect(laneTipIds.has(s.id)).toBe(true);
      expect(standaloneIds.has(s.id)).toBe(false);
    }
    expect(standaloneIds.has('idle-base')).toBe(true);
  });

  const build = (
    sessions: RawSession[],
    extra: Partial<Parameters<typeof buildWorkstreamLanes>[0]> = {},
  ) =>
    buildWorkstreamLanes({
      sessions,
      agents: buildAgentTasks(sessions, new Set(), undefined, undefined, undefined, sessions.length),
      worktrees: [
        { path: '/repo', branch: 'v2', isMain: true },
        { path: '/repo/wt', branch: 'feat/x', isMain: false },
      ],
      defaultBranch: 'main',
      nowMs,
      ...extra,
    });

  it('drops standalone chats older than 24h', () => {
    const res = build([
      makeSession({ id: 'recent', branch: 'v2', updatedAt: '2026-12-22T01:00:00Z' }),
      makeSession({ id: 'old', branch: 'v2', updatedAt: '2026-12-20T01:00:00Z' }),
    ]);
    expect(res.standaloneAgents.map((a) => a.id)).toEqual(['recent']);
  });

  it('never finishes a live or waiting chat because git says its branch is merged', () => {
    const branches = new Map([['feat/x', { merged: true, remoteGone: false }]]);
    const chat = makeSession({
      id: 'x',
      active: true,
      branch: 'feat/x',
      worktreePath: '/repo/wt',
      updatedAt: '2026-12-22T08:04:00Z',
    });
    expect(build([chat], { branches }).lanes.map((l) => l.status)).toEqual(['live']);
    expect(
      build([{ ...chat, active: false }], { branches, waitingSessionIds: new Set(['x']) }).lanes.map(
        (l) => l.status,
      ),
    ).toEqual(['waiting']);
    expect(build([{ ...chat, active: false }], { branches }).finishedLanes).toHaveLength(1);
  });

  it('finishes a squash-merged lane whose chat kept talking after the merge, unless it has newer commits', () => {
    const chat = makeSession({ id: 'x', branch: 'feat/x', updatedAt: '2026-12-22T08:00:00Z' });
    const mergedPrs = [
      {
        id: 'pr-5',
        num: 5,
        title: 'X',
        branch: 'feat/x',
        mergedAt: '35m ago',
        mergedAtIso: '2026-12-22T07:30:00Z',
        summary: 'X',
      },
    ];
    const withTip = (iso: string) =>
      build([chat], {
        mergedPrs,
        branches: new Map([
          ['feat/x', { merged: false, remoteGone: true, tipMs: Date.parse(iso) }],
        ]),
      });
    expect(withTip('2026-12-22T07:20:00Z').finishedLanes.map((l) => l.reason)).toEqual([
      'PR #5 merged 35m ago',
    ]);
    expect(withTip('2026-12-22T07:50:00Z').finishedLanes).toEqual([]);
  });

  it('asks rather than hides when the remote branch is gone but commits are unmerged', () => {
    const chat = makeSession({ id: 'x', branch: 'feat/x', updatedAt: '2026-12-22T07:00:00Z' });
    const branches = new Map([
      ['feat/x', { merged: false, remoteGone: true, unmergedCommits: 3 }],
    ]);
    const lane = build([chat], { branches }).lanes[0];
    expect([lane.status, lane.statusLabel, lane.reason]).toEqual([
      'idle',
      'Finished?',
      'Remote branch gone · 3 unmerged commits',
    ]);
    const parked = build([{ ...chat, worktreePath: '/repo/wt', updatedAt: '2026-12-19T08:05:00Z' }], {
      branches,
    }).parkedLanes[0];
    expect(parked.reason).toBe('Remote branch gone · 3 unmerged commits');
  });

  it('treats branches that PRs merge into as base branches even when another branch is checked out', () => {
    const res = build([makeSession({ id: 'v2-chat', branch: 'v2' })], {
      worktrees: [{ path: '/repo', branch: 'feat/other', isMain: true }],
      baseBranches: ['v2'],
    });
    expect(res.lanes).toEqual([]);
    expect(res.standaloneAgents.map((a) => a.id)).toEqual(['v2-chat']);
  });
});
