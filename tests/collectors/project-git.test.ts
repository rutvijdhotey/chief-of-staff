import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  collectBranchEvidence,
  collectProjectRemote,
  countUnmergedCommits,
  githubSlugFromUrl,
} from '../../src/collectors/project-git.js';

const T = 120_000;

describe('githubSlugFromUrl', () => {
  it.each([
    ['https://github.com/acme/app-v2.git', 'acme/app-v2'],
    ['https://user:tok@github.com/acme/app', 'acme/app'],
    ['git@github.com:acme/app.git', 'acme/app'],
    ['ssh://git@github.com/acme/app.git', 'acme/app'],
    ['https://gitlab.com/acme/app.git', undefined],
    ['https://github.com.evil.test/acme/app.git', undefined],
    ['/srv/git/app.git', undefined],
  ])('%s', (url, slug) => {
    expect(githubSlugFromUrl(url)).toBe(slug);
  });
});

/** A repo shaped like Notebound: old `origin`, real work on `private/v2`, local `v2` behind it. */
describe('project remote and branch evidence (real git)', () => {
  let repo = '';
  let clock = Date.parse('2026-12-20T00:00:00Z');
  const git = (...args: string[]) => {
    clock += 60_000;
    const date = new Date(clock).toISOString();
    return execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.com',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    }).trim();
  };
  const commit = (name: string) => {
    writeFileSync(join(repo, name), name);
    git('add', name);
    git('commit', '-qm', name);
  };

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'cos-project-git-'));
    git('init', '-q', '-b', 'main');
    commit('base');
    git('remote', 'add', 'origin', 'https://github.com/acme/app.git');
    git('remote', 'add', 'private', 'https://github.com/acme/app-v2.git');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    git('update-ref', 'refs/remotes/private/main', 'HEAD');

    git('checkout', '-qb', 'v2');
    commit('v2-start');
    const localV2 = git('rev-parse', 'HEAD');

    git('checkout', '-qb', 'feat/merged');
    commit('merged-work');
    git('checkout', '-q', 'v2');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'feat/merged');
    git('checkout', '-qb', 'feat/fast-forwarded');
    commit('ff-work');
    git('checkout', '-q', 'v2');
    git('merge', '-q', '--ff-only', 'feat/fast-forwarded');
    git('update-ref', 'refs/remotes/private/v2', 'HEAD');
    git('branch', 'feat/fresh');
    // Local v2 has not been pulled since the merge.
    git('reset', '-q', '--hard', localV2);
    git('branch', '-q', '--set-upstream-to=private/v2', 'v2');

    git('checkout', '-qb', 'feat/abandoned');
    commit('a1');
    commit('a2');
    git('config', 'branch.feat/abandoned.remote', 'private');
    git('config', 'branch.feat/abandoned.merge', 'refs/heads/feat/abandoned');
    git('checkout', '-q', 'v2');
  }, T);
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('uses the remote the checked-out branch tracks, not origin', async () => {
    const r = await collectProjectRemote(repo, 'v2');
    expect(r).toMatchObject({ remote: 'private', slug: 'acme/app-v2', defaultBranch: 'main' });
    expect(r.baseRefs).toContain('refs/remotes/private/v2');
    expect(r.baseRefs).not.toContain('refs/remotes/origin/main');
  }, T);

  it('falls back to the remote with the newest work when the branch tracks nothing', async () => {
    const r = await collectProjectRemote(repo, 'feat/fresh');
    expect(r.slug).toBe('acme/app-v2');
  }, T);

  it('finds branches merged on the remote although local v2 is behind', async () => {
    const { baseRefs } = await collectProjectRemote(repo, 'v2');
    const ev = await collectBranchEvidence(repo, baseRefs);
    expect(ev.get('feat/merged')?.merged).toBe(true);
  }, T);

  it('counts a fast-forwarded branch as merged', async () => {
    const { baseRefs } = await collectProjectRemote(repo, 'v2');
    const ev = await collectBranchEvidence(repo, baseRefs);
    expect(ev.get('feat/fast-forwarded')?.merged).toBe(true);
  }, T);

  it('does not call a new branch with no commits of its own merged', async () => {
    const { baseRefs } = await collectProjectRemote(repo, 'v2');
    const ev = await collectBranchEvidence(repo, baseRefs);
    expect(ev.get('feat/fresh')).toMatchObject({ merged: false, remoteGone: false });
  }, T);

  it('flags a branch whose remote is gone and counts the commits it still holds', async () => {
    const { baseRefs } = await collectProjectRemote(repo, 'v2');
    const ev = await collectBranchEvidence(repo, baseRefs);
    expect(ev.get('feat/abandoned')).toMatchObject({ merged: false, remoteGone: true });
    expect(await countUnmergedCommits(repo, 'feat/abandoned', baseRefs)).toBe(2);
  }, T);

  it('returns empty results outside a git repo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cos-nogit-'));
    try {
      const r = await collectProjectRemote(dir, 'unknown');
      expect(r.slug).toBeUndefined();
      expect((await collectBranchEvidence(dir, r.baseRefs)).size).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, T);
});
