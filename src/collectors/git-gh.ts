import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CiStatus, GitWorktreeInfo, MergedPrItem, PrItem } from '../types.js';
import type { GhMilestone } from './tracker.js';

const execFileAsync = promisify(execFile);

export type ExecFn = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string; timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: ExecFn = async (cmd, args, opts) => {
  const res = await execFileAsync(cmd, args, {
    cwd: opts?.cwd,
    timeout: opts?.timeout ?? 15_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout: String(res.stdout), stderr: String(res.stderr) };
};

export function formatRelativeAge(isoDate: string | undefined, now = new Date()): string {
  if (!isoDate) return 'now';
  const ms = now.getTime() - Date.parse(isoDate);
  if (!Number.isFinite(ms) || ms < 0) return 'now';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export async function collectGitState(
  repoPath: string,
  execFn: ExecFn = defaultExec,
): Promise<{
  branch: string;
  dirtyFiles: string[];
  lastCommitIso: string | null;
  recentChurnFiles: Record<string, number>;
}> {
  let branch = 'unknown';
  let dirtyFiles: string[] = [];
  let lastCommitIso: string | null = null;
  const recentChurnFiles: Record<string, number> = {};

  try {
    const b = await execFn('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath });
    branch = b.stdout.trim() || 'unknown';
  } catch {
    // Not a git repo or no commits yet
  }

  try {
    const st = await execFn('git', ['status', '--porcelain'], { cwd: repoPath });
    dirtyFiles = st.stdout
      .split('\n')
      .map((l) => l.slice(3).trim())
      .filter(Boolean);
  } catch {
    // ignore
  }

  try {
    const lc = await execFn('git', ['log', '-1', '--format=%cI'], { cwd: repoPath });
    const iso = lc.stdout.trim();
    if (iso) lastCommitIso = iso;
  } catch {
    // ignore
  }

  try {
    const churn = await execFn(
      'git',
      ['log', '--since=24 hours ago', '--name-only', '--pretty=format:'],
      { cwd: repoPath },
    );
    for (const line of churn.stdout.split('\n')) {
      const f = line.trim();
      if (!f) continue;
      recentChurnFiles[f] = (recentChurnFiles[f] ?? 0) + 1;
    }
  } catch {
    // ignore
  }

  return { branch, dirtyFiles, lastCommitIso, recentChurnFiles };
}

export function parseGitWorktreePorcelain(
  stdout: string,
  mainRepoPath: string,
): GitWorktreeInfo[] {
  const normMain = mainRepoPath.replace(/[/\\]+$/, '');
  const blocks = stdout.trim().split(/\n\s*\n/);
  const out: GitWorktreeInfo[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    let wtPath = '';
    let branch = '';
    let bare = false;
    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        wtPath = line.slice('worktree '.length).trim().replace(/[/\\]+$/, '');
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.replace(/^refs\/heads\//, '');
      } else if (line === 'detached') {
        if (!branch) branch = 'detached';
      } else if (line === 'bare') {
        bare = true;
      }
    }
    if (!wtPath || bare) continue;
    // In `git worktree list --porcelain`, the first non-bare entry is always the main worktree
    const isMain = out.length === 0;
    out.push({
      path: wtPath,
      branch: branch || 'unknown',
      isMain,
    });
  }

  return out;
}

export async function collectDefaultBranch(
  repoPath: string,
  execFn: ExecFn = defaultExec,
): Promise<string | undefined> {
  try {
    const res = await execFn('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
      cwd: repoPath,
    });
    const ref = res.stdout.trim().replace(/^origin\//, '');
    return ref || undefined;
  } catch {
    return undefined;
  }
}

export async function collectGitWorktrees(
  repoPath: string,
  execFn: ExecFn = defaultExec,
): Promise<GitWorktreeInfo[]> {
  try {
    const res = await execFn('git', ['worktree', 'list', '--porcelain'], { cwd: repoPath });
    return parseGitWorktreePorcelain(res.stdout, repoPath);
  } catch {
    return [];
  }
}

export async function collectMergedBranches(
  repoPath: string,
  baseRefs?: string | string[],
  execFn: ExecFn = defaultExec,
): Promise<string[]> {
  const rawRefs = Array.isArray(baseRefs) ? baseRefs : baseRefs ? [baseRefs] : [];
  const refs = Array.from(
    new Set(rawRefs.map((r) => r.trim()).filter((r) => r && r.toLowerCase() !== 'unknown')),
  );
  if (refs.length === 0) refs.push('HEAD');

  const merged = new Set<string>();
  const refSetLower = new Set(refs.map((r) => r.toLowerCase()));

  for (const baseRef of refs) {
    try {
      const res = await execFn(
        'git',
        ['branch', '--merged', baseRef, '--format=%(refname:short)'],
        { cwd: repoPath },
      );
      for (const line of res.stdout.split('\n')) {
        const b = line.trim();
        if (!b || refSetLower.has(b.toLowerCase())) continue;
        merged.add(b);
      }
    } catch {
      // Ignore missing/unborn ref and try remaining base refs
    }
  }

  return Array.from(merged);
}

function summarizeCi(checks: unknown): { ci: CiStatus; ciText: string } {
  if (!Array.isArray(checks) || checks.length === 0) {
    return { ci: 'pending', ciText: 'No checks' };
  }
  let hasFail = false;
  let hasPending = false;
  for (const raw of checks) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const state = String(c.conclusion ?? c.state ?? c.status ?? '').toUpperCase();
    if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED'].includes(state)) {
      hasFail = true;
    } else if (['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', ''].includes(state)) {
      hasPending = true;
    }
  }
  if (hasFail) return { ci: 'fail', ciText: 'CI fail' };
  if (hasPending) return { ci: 'pending', ciText: 'CI pending' };
  return { ci: 'pass', ciText: 'CI pass' };
}

export async function collectPrs24h(
  repoPath: string,
  execFn: ExecFn = defaultExec,
  now = new Date(),
): Promise<{ open: PrItem[]; merged: MergedPrItem[]; ghAvailable: boolean }> {
  try {
    const [openRes, mergedRes] = await Promise.all([
      execFn(
        'gh',
        [
          'pr',
          'list',
          '--state',
          'open',
          '--limit',
          '25',
          '--json',
          'number,title,headRefName,additions,deletions,statusCheckRollup,updatedAt,url,body',
        ],
        { cwd: repoPath },
      ),
      execFn(
        'gh',
        [
          'pr',
          'list',
          '--state',
          'merged',
          '--limit',
          '25',
          '--json',
          'number,title,headRefName,mergedAt,url,body',
        ],
        { cwd: repoPath },
      ),
    ]);

    const rawOpen = JSON.parse(openRes.stdout || '[]') as Array<Record<string, unknown>>;
    const rawMerged = JSON.parse(mergedRes.stdout || '[]') as Array<Record<string, unknown>>;
    const cutoffMs = now.getTime() - 24 * 60 * 60 * 1000;

    const open: PrItem[] = rawOpen.map((p) => {
      const num = Number(p.number);
      const { ci, ciText } = summarizeCi(p.statusCheckRollup);
      const updatedAt = typeof p.updatedAt === 'string' ? p.updatedAt : undefined;
      const bodyFirstLine =
        typeof p.body === 'string'
          ? p.body
              .split('\n')
              .map((l) => l.trim())
              .find((l) => l && !l.startsWith('#')) ?? ''
          : '';
      return {
        id: `pr-${num}`,
        num,
        title: String(p.title ?? `PR #${num}`),
        branch: String(p.headRefName ?? ''),
        diff: `+${Number(p.additions ?? 0)}/-${Number(p.deletions ?? 0)}`,
        ci,
        ciText,
        summary: bodyFirstLine.slice(0, 120) || String(p.title ?? ''),
        age: formatRelativeAge(updatedAt, now),
        updatedAt,
        url: String(p.url ?? '#'),
      };
    });

    const merged: MergedPrItem[] = rawMerged
      .filter((p) => {
        if (typeof p.mergedAt !== 'string') return false;
        const ms = Date.parse(p.mergedAt);
        return Number.isFinite(ms) && ms >= cutoffMs;
      })
      .map((p) => {
        const num = Number(p.number);
        const mergedAt = typeof p.mergedAt === 'string' ? p.mergedAt : undefined;
        const branch =
          typeof p.headRefName === 'string' && p.headRefName.trim()
            ? p.headRefName.trim()
            : undefined;
        return {
          id: `pr-${num}`,
          num,
          title: String(p.title ?? `PR #${num}`),
          branch,
          mergedAt: formatRelativeAge(mergedAt, now),
          mergedAtIso: mergedAt,
          summary: String(p.title ?? ''),
          url: typeof p.url === 'string' ? p.url : undefined,
        };
      });

    return { open, merged, ghAvailable: true };
  } catch {
    return { open: [], merged: [], ghAvailable: false };
  }
}

export async function fetchPrCiStatus(
  repoPath: string,
  prNumber: number,
  execFn: ExecFn = defaultExec,
): Promise<CiStatus | null> {
  if (!Number.isInteger(prNumber) || prNumber <= 0) return null;
  try {
    const res = await execFn(
      'gh',
      ['pr', 'view', String(prNumber), '--json', 'statusCheckRollup'],
      { cwd: repoPath },
    );
    const parsed = JSON.parse(res.stdout || '{}') as { statusCheckRollup?: unknown };
    return summarizeCi(parsed.statusCheckRollup).ci;
  } catch {
    return null;
  }
}

export async function collectGhMilestones(
  repoPath: string,
  execFn: ExecFn = defaultExec,
): Promise<GhMilestone[]> {
  try {
    const res = await execFn('gh', ['api', 'repos/{owner}/{repo}/milestones?state=all'], {
      cwd: repoPath,
    });
    const parsed = JSON.parse(res.stdout || '[]');
    if (!Array.isArray(parsed)) return [];
    const milestones: GhMilestone[] = [];
    for (const raw of parsed) {
      if (!raw || typeof raw !== 'object') continue;
      const m = raw as Record<string, unknown>;
      const title = typeof m.title === 'string' ? m.title.trim() : '';
      const openIssues = typeof m.open_issues === 'number' ? m.open_issues : 0;
      const closedIssues = typeof m.closed_issues === 'number' ? m.closed_issues : 0;
      if (title) {
        milestones.push({ title, openIssues, closedIssues });
      }
    }
    return milestones;
  } catch {
    return [];
  }
}

export async function mergePullRequest(
  repoPath: string,
  prNumber: number,
  opts: { ciStatus: CiStatus; force: boolean; execFn?: ExecFn },
): Promise<{ ok: boolean; status: number; message: string }> {
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    return { ok: false, status: 400, message: 'Invalid PR number' };
  }

  if (opts.ciStatus === 'fail' && !opts.force) {
    return {
      ok: false,
      status: 409,
      message: 'CI is failing on this PR. Confirm force=true to attempt squash merge.',
    };
  }

  const execFn = opts.execFn ?? defaultExec;
  try {
    // Plain squash merge ONLY; never pass --admin to bypass branch protection (D12).
    const res = await execFn('gh', ['pr', 'merge', String(prNumber), '--squash'], {
      cwd: repoPath,
    });
    return {
      ok: true,
      status: 200,
      message: res.stdout.trim() || `Merged PR #${prNumber} via squash`,
    };
  } catch (err) {
    const msg =
      err instanceof Error
        ? (err as { stderr?: string }).stderr?.trim() || err.message
        : String(err);
    return {
      ok: false,
      status: 422,
      message: `Merge rejected: ${msg}`,
    };
  }
}
