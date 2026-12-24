import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CosAggregator } from '../../src/engine/aggregator.js';
import { encodeClaudeProjectPath } from '../../src/collectors/claude.js';

describe('aggregator uses the project remote', () => {
  let root = '';
  let repo = '';
  let wt = '';
  let calls: string[][] = [];

  /** git/gh for a repo whose checked-out `v2` tracks `private`, with one worktree on feat/x. */
  const exec = async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    const out = (stdout: string) => ({ stdout, stderr: '' });
    if (cmd === 'gh') {
      if (a.startsWith('pr list') && a.includes('--state merged')) {
        return out(
          JSON.stringify([
            {
              number: 5,
              title: 'X',
              headRefName: 'feat/x',
              baseRefName: 'v2',
              mergedAt: new Date(Date.now() - 60_000).toISOString(),
            },
          ]),
        );
      }
      return out(a.startsWith('pr view') ? '{"statusCheckRollup":[{"conclusion":"SUCCESS"}]}' : '[]');
    }
    if (a.startsWith('worktree list')) {
      return out(
        `worktree ${repo}\nbranch refs/heads/v2\n\nworktree ${wt}\nbranch refs/heads/feat/x\n`,
      );
    }
    if (a === 'remote') return out('origin\nprivate\n');
    if (a === 'remote get-url private') return out('https://github.com/acme/app-v2.git\n');
    if (a.includes('%(upstream:remotename)')) return out('private refs/remotes/private/v2\n');
    if (a.startsWith('for-each-ref --format=%(refname) ')) {
      return out(args.slice(2).filter((r) => /private\/v2|heads\/v2/.test(r)).join('\n'));
    }
    if (a.startsWith('log -1')) return out(new Date().toISOString());
    return out('');
  };

  const chat = async (dir: string, id: string, minutesAgo: number) => {
    const folder = join(root, 'claude', encodeClaudeProjectPath(dir));
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, `${id}.jsonl`),
      JSON.stringify({
        type: 'user',
        timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
        gitBranch: 'feat/x',
        message: { content: 'Build X' },
      }) + '\n',
    );
  };
  const make = () =>
    new CosAggregator({
      projects: [repo],
      cacheDir: join(root, 'cache'),
      claudeProjectsRoot: join(root, 'claude'),
      antigravityBrainDir: join(root, 'brain'),
      execFn: exec,
    });

  beforeEach(async () => {
    calls = [];
    root = await realpath(await mkdtemp(join(tmpdir(), 'cos-agg-remote-')));
    repo = join(root, 'repo');
    wt = join(root, 'elsewhere', 'wt');
    await mkdir(repo, { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('reads PRs from the tracked remote and moves the merged lane to finished', async () => {
    await chat(wt, 'sess-x', 30);
    const snap = await make().getSnapshot(repo);

    const prLists = calls.filter((c) => c[0] === 'gh' && c[1] === 'pr');
    expect(prLists.length).toBeGreaterThan(0);
    for (const c of prLists) expect(c.slice(-2)).toEqual(['-R', 'acme/app-v2']);
    expect(snap.prsMerged.map((p) => p.num)).toEqual([5]);
    expect(snap.lanes).toEqual([]);
    expect(snap.finishedLanes?.map((l) => l.reason)).toEqual(['PR #5 merged 1m ago']);
  }, 60_000);

  it('merges a PR in the same repo the dash listed it from', async () => {
    const agg = make();
    await agg.getSnapshot(repo);
    calls = [];
    expect((await agg.mergePr(repo, 5, false)).ok).toBe(true);
    const merge = calls.find((c) => c[2] === 'merge');
    expect(merge?.slice(-2)).toEqual(['-R', 'acme/app-v2']);
  }, 60_000);

  it('reuses GitHub data for back-to-back snapshots but re-reads after a merge', async () => {
    const agg = make();
    const lists = () => calls.filter((c) => c[0] === 'gh' && c[2] === 'list').length;
    await agg.getSnapshot(repo);
    const once = lists();
    await agg.getSnapshot(repo);
    expect(lists()).toBe(once);
    await agg.mergePr(repo, 5, false);
    await agg.getSnapshot(repo);
    expect(lists()).toBe(once * 2);
  }, 60_000);

  it('shows a permission request sent from a worktree chat', async () => {
    const agg = make();
    agg.ingestHookEvent({
      id: 'h1',
      event: 'PermissionRequest',
      tool: 'claude',
      sessionId: 'brand-new',
      repoPath: wt,
      message: 'Bash',
      timestamp: new Date().toISOString(),
    });
    const snap = await agg.getSnapshot(repo);
    expect(snap.needsMe.map((n) => n.sessionId)).toEqual(['brand-new']);
  }, 60_000);

  it('leaves chats quiet for more than 24h out of the agent list', async () => {
    await chat(repo, 'recent', 60);
    await chat(repo, 'old', 30 * 60);
    const snap = await make().getSnapshot(repo);
    expect(snap.agents.map((a) => a.id)).toEqual(['recent']);
  }, 60_000);
});
