import type { BranchEvidence } from '../types.js';
import { defaultExec, type ExecFn } from './git-gh.js';

const FIRST_PARENT_LIMIT = 5000;

export interface ProjectRemote {
  remote?: string;
  /** `owner/name` on github.com, for `gh -R`. */
  slug?: string;
  defaultBranch?: string;
  /** Existing full refs that finished work merges into. */
  baseRefs: string[];
}

export function githubSlugFromUrl(url: string): string | undefined {
  const m = url
    .trim()
    .match(
      /^(?:https?:\/\/(?:[^@/]*@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
    );
  return m ? `${m[1]}/${m[2]}` : undefined;
}

async function gitLines(repoPath: string, args: string[], execFn: ExecFn): Promise<string[]> {
  try {
    const res = await execFn('git', args, { cwd: repoPath });
    return res.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function filterExistingRefs(
  repoPath: string,
  refs: string[],
  execFn: ExecFn = defaultExec,
): Promise<string[]> {
  const wanted = Array.from(new Set(refs));
  if (wanted.length === 0) return [];
  const found = new Set(
    await gitLines(repoPath, ['for-each-ref', '--format=%(refname)', ...wanted], execFn),
  );
  return wanted.filter((r) => found.has(r));
}

/** Integration branches (`v2`, `develop`) have plain names; `feat/x` never collects merges. */
function isPlainBranch(branch: string | undefined): branch is string {
  return Boolean(branch && branch !== 'unknown' && branch !== 'HEAD' && !branch.includes('/'));
}

/**
 * Picks the remote the project really works on. `gh` guesses `origin`, which is wrong for a repo
 * that keeps an old `origin` beside the remote in use.
 */
export async function collectProjectRemote(
  repoPath: string,
  branch: string,
  execFn: ExecFn = defaultExec,
): Promise<ProjectRemote> {
  const remotes = await gitLines(repoPath, ['remote'], execFn);
  const [tracking] = await gitLines(
    repoPath,
    ['for-each-ref', '--format=%(upstream:remotename) %(upstream)', `refs/heads/${branch}`],
    execFn,
  );
  const [trackedRemote, trackedRef] = (tracking ?? '').split(' ');

  let remote = remotes.find((r) => r === trackedRemote);
  if (!remote && remotes.length > 1) {
    const [newest] = await gitLines(
      repoPath,
      ['for-each-ref', '--sort=-committerdate', '--count=1', '--format=%(refname)', 'refs/remotes'],
      execFn,
    );
    remote = remotes.find((r) => newest?.startsWith(`refs/remotes/${r}/`));
  }
  remote ??= remotes[0];

  const candidates: string[] = [];
  let slug: string | undefined;
  let defaultBranch: string | undefined;
  if (remote) {
    const prefix = `refs/remotes/${remote}/`;
    const [url] = await gitLines(repoPath, ['remote', 'get-url', remote], execFn);
    slug = githubSlugFromUrl(url ?? '');
    const [head] = await gitLines(repoPath, ['symbolic-ref', '--quiet', `${prefix}HEAD`], execFn);
    const [mainRef] = await filterExistingRefs(
      repoPath,
      [...(head ? [head] : []), `${prefix}main`, `${prefix}master`],
      execFn,
    );
    defaultBranch = mainRef?.slice(prefix.length);
    if (mainRef) candidates.push(mainRef);
    if (trackedRef?.startsWith(prefix) && isPlainBranch(trackedRef.slice(prefix.length))) {
      candidates.push(trackedRef);
    }
  }
  const locals = [branch, defaultBranch, 'main', 'master'].filter(isPlainBranch);
  candidates.push(...locals.map((b) => `refs/heads/${b}`));

  return {
    remote,
    slug,
    defaultBranch,
    baseRefs: await filterExistingRefs(repoPath, candidates, execFn),
  };
}

/** True when someone committed on this branch, going by its reflog. */
async function hasOwnCommits(repoPath: string, branch: string, execFn: ExecFn): Promise<boolean> {
  const actions = await gitLines(
    repoPath,
    ['log', '-g', '--format=%gs', `refs/heads/${branch}`, '--'],
    execFn,
  );
  return actions.some((a) => /^(?:commit|cherry-pick|revert|am)\b/.test(a));
}

/**
 * What git alone can say about each local branch. Absent from the map = the branch is deleted.
 * `names` limits the per-branch reflog check to branches the caller cares about.
 */
export async function collectBranchEvidence(
  repoPath: string,
  baseRefs: string[],
  execFn: ExecFn = defaultExec,
  names?: Set<string>,
): Promise<Map<string, BranchEvidence>> {
  const merged = new Set<string>();
  const baseHistory = new Set<string>();
  for (const base of baseRefs) {
    for (const b of await gitLines(
      repoPath,
      ['for-each-ref', '--merged', base, '--format=%(refname:lstrip=2)', 'refs/heads'],
      execFn,
    )) {
      merged.add(b);
    }
    for (const sha of await gitLines(
      repoPath,
      ['rev-list', '--first-parent', `--max-count=${FIRST_PARENT_LIMIT}`, base],
      execFn,
    )) {
      baseHistory.add(sha);
    }
  }

  const out = new Map<string, BranchEvidence>();
  for (const line of await gitLines(
    repoPath,
    [
      'for-each-ref',
      '--format=%(refname:lstrip=2) %(objectname) %(committerdate:unix) %(upstream:track)',
      'refs/heads',
    ],
    execFn,
  )) {
    const [name, sha, unix, ...track] = line.split(' ');
    // A tip on the base's own line is either a new branch or a fast-forwarded one.
    const ambiguous = merged.has(name) && baseHistory.has(sha) && (!names || names.has(name));
    out.set(name, {
      merged:
        merged.has(name) &&
        (!baseHistory.has(sha) || (ambiguous && (await hasOwnCommits(repoPath, name, execFn)))),
      remoteGone: track.join(' ') === '[gone]',
      tipMs: Number(unix) * 1000,
    });
  }
  return out;
}

export async function countUnmergedCommits(
  repoPath: string,
  branch: string,
  baseRefs: string[],
  execFn: ExecFn = defaultExec,
): Promise<number | undefined> {
  if (baseRefs.length === 0) return undefined;
  const [n] = await gitLines(
    repoPath,
    ['rev-list', '--count', `refs/heads/${branch}`, '--not', ...baseRefs],
    execFn,
  );
  return n === undefined ? undefined : Number(n);
}
