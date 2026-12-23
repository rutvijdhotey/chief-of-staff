import { describe, it, expect } from 'vitest';
import {
  collectGhMilestones,
  collectGitState,
  collectGitWorktrees,
  collectPrs24h,
  fetchPrCiStatus,
  mergePullRequest,
  parseGitWorktreePorcelain,
} from '../../src/collectors/git-gh.js';

describe('git-gh collector', () => {
  it('degrades gracefully when gh is unavailable or unauthenticated', async () => {
    const res = await collectPrs24h('/repo', async () => {
      throw new Error('gh not logged in');
    });
    expect(res.ghAvailable).toBe(false);
    expect(res.open).toEqual([]);
    expect(res.merged).toEqual([]);
  });

  it('rejects failing-CI merge with 409 unless force=true, and NEVER passes --admin', async () => {
    const calls: string[][] = [];
    const exec = async (_cmd: string, args: string[]) => {
      calls.push(args);
      return { stdout: '', stderr: '' };
    };

    const blocked = await mergePullRequest('/repo', 109, {
      ciStatus: 'fail',
      force: false,
      execFn: exec,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.status).toBe(409);
    expect(calls.length).toBe(0);

    const forced = await mergePullRequest('/repo', 109, {
      ciStatus: 'fail',
      force: true,
      execFn: exec,
    });
    expect(forced.ok).toBe(true);
    expect(calls[0]).toEqual(['pr', 'merge', '109', '--squash']);
    expect(calls[0]).not.toContain('--admin');
  });

  it('rejects invalid PR numbers before invoking gh', async () => {
    const calls: string[][] = [];
    const exec = async (_cmd: string, args: string[]) => {
      calls.push(args);
      return { stdout: '', stderr: '' };
    };
    const res = await mergePullRequest('/repo', -1, {
      ciStatus: 'pass',
      force: false,
      execFn: exec,
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
    expect(calls.length).toBe(0);
  });

  it('returns null from fetchPrCiStatus when gh pr view fails (fail-closed)', async () => {
    const ci = await fetchPrCiStatus('/repo', 109, async () => {
      throw new Error('network down');
    });
    expect(ci).toBeNull();
  });

  it('collects GitHub milestones and falls back to [] when gh fails', async () => {
    const ok = await collectGhMilestones('/repo', async () => ({
      stdout: JSON.stringify([
        { title: 'v1.0', open_issues: 2, closed_issues: 8 },
        { title: 'v2.0', open_issues: 5, closed_issues: 0 },
      ]),
      stderr: '',
    }));
    expect(ok).toEqual([
      { title: 'v1.0', openIssues: 2, closedIssues: 8 },
      { title: 'v2.0', openIssues: 5, closedIssues: 0 },
    ]);

    const degraded = await collectGhMilestones('/repo', async () => {
      throw new Error('no remote');
    });
    expect(degraded).toEqual([]);
  });

  it('parses git worktree list --porcelain output and degrades cleanly on error', async () => {
    const porcelain = [
      'worktree /Users/alice/Notebound',
      'HEAD abc123',
      'branch refs/heads/v2',
      '',
      'worktree /Users/alice/Notebound/.claude/worktrees/blog-story',
      'HEAD def456',
      'branch refs/heads/claude/blog-story',
      '',
      'worktree /Users/alice/Notebound/.claude/worktrees/heartbeat',
      'HEAD 7890ab',
      'detached',
      '',
    ].join('\n');

    const parsed = parseGitWorktreePorcelain(porcelain, '/Users/alice/Notebound');
    expect(parsed).toEqual([
      { path: '/Users/alice/Notebound', branch: 'v2', isMain: true },
      {
        path: '/Users/alice/Notebound/.claude/worktrees/blog-story',
        branch: 'claude/blog-story',
        isMain: false,
      },
      {
        path: '/Users/alice/Notebound/.claude/worktrees/heartbeat',
        branch: 'detached',
        isMain: false,
      },
    ]);

    const degraded = await collectGitWorktrees('/not-a-repo', async () => {
      throw new Error('not a git repository');
    });
    expect(degraded).toEqual([]);
  });

  it('populates branch and mergedAtIso on merged PRs from collectPrs24h', async () => {
    const calls: string[][] = [];
    const now = new Date('2026-12-22T08:05:00Z');
    const res = await collectPrs24h(
      '/repo',
      async (_cmd, args) => {
        calls.push(args);
        if (args.includes('open')) {
          return { stdout: '[]', stderr: '' };
        }
        return {
          stdout: JSON.stringify([
            {
              number: 42,
              title: 'Ship parallel lanes',
              headRefName: 'feat/parallel-lanes',
              mergedAt: '2026-12-22T07:55:00Z',
              url: 'https://github.com/org/repo/pull/42',
              body: 'Done',
            },
          ]),
          stderr: '',
        };
      },
      now,
    );

    expect(calls[1]).toContain('number,title,headRefName,baseRefName,mergedAt,url,body');
    expect(res.merged).toHaveLength(1);
    expect(res.merged[0]).toMatchObject({
      num: 42,
      branch: 'feat/parallel-lanes',
      mergedAtIso: '2026-12-22T07:55:00Z',
    });
  });

  it('sends every gh call to the given repo, including merges', async () => {
    const calls: string[][] = [];
    const exec = async (_cmd: string, args: string[]) => {
      calls.push(args);
      return { stdout: args[1] === 'view' ? '{}' : '[]', stderr: '' };
    };
    const slug = 'acme/app-v2';
    await collectPrs24h('/repo', exec, new Date(), slug);
    await fetchPrCiStatus('/repo', 7, exec, slug);
    await mergePullRequest('/repo', 7, { ciStatus: 'pass', force: false, execFn: exec, slug });
    await collectGhMilestones('/repo', exec, slug);

    const prCalls = calls.filter((a) => a[0] === 'pr');
    expect(prCalls).toHaveLength(4);
    for (const args of prCalls) expect(args.slice(-2)).toEqual(['-R', slug]);
    expect(calls.find((a) => a[0] === 'api')?.[1]).toBe('repos/acme/app-v2/milestones?state=all');
  });

  it('keeps older merged PRs as lane evidence while listing only the last 24h as shipped', async () => {
    const now = new Date('2026-12-22T08:00:00Z');
    const pr = (number: number, mergedAt: string) => ({
      number,
      title: `PR ${number}`,
      headRefName: `feat/${number}`,
      baseRefName: 'v2',
      mergedAt,
    });
    const res = await collectPrs24h(
      '/repo',
      async (_cmd, args) => ({
        stdout: args.includes('merged')
          ? JSON.stringify([pr(2, '2026-12-22T07:00:00Z'), pr(1, '2026-12-19T07:00:00Z')])
          : '[]',
        stderr: '',
      }),
      now,
    );
    expect(res.merged.map((p) => p.num)).toEqual([2]);
    expect(res.mergedRecent.map((p) => p.num)).toEqual([2, 1]);
    expect(res.mergedRecent[0].baseBranch).toBe('v2');
  });

  it('counts the newest commit on any base ref and never takes the index lock', async () => {
    const calls: string[][] = [];
    await collectGitState(
      '/repo',
      async (_cmd, args) => {
        calls.push(args);
        return { stdout: '', stderr: '' };
      },
      ['refs/remotes/private/v2'],
    );
    expect(calls).toContainEqual(['log', '-1', '--format=%cI', 'HEAD', 'refs/remotes/private/v2']);
    expect(calls).toContainEqual(['--no-optional-locks', 'status', '--porcelain']);
  });
});
