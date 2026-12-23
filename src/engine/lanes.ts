import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type {
  AgentTask,
  BranchEvidence,
  GitWorktreeInfo,
  LaneStatus,
  LaneTrailItem,
  MergedPrItem,
  RawSession,
  WorkstreamLane,
} from '../types.js';
import { formatRelativeAge } from '../collectors/git-gh.js';
import { formatCostUsd } from './pricing.js';

const LANE_24H_MS = 24 * 60 * 60 * 1000;
const MERGE_REUSE_GRACE_MS = 60 * 1000;
const DEFAULT_BRANCH_NAMES = new Set(['main', 'master', 'unknown', 'head', 'detached']);

function buildBaseBranches(
  defaultBranch: string | undefined,
  worktrees: GitWorktreeInfo[],
  known: string[],
): Set<string> {
  const base = new Set([...DEFAULT_BRANCH_NAMES, ...known.map((b) => b.toLowerCase())]);
  if (defaultBranch?.trim()) {
    base.add(defaultBranch.trim().toLowerCase());
  }
  const mainWt = worktrees.find((w) => w.isMain);
  const mainBranch = mainWt?.branch?.trim();
  // Treat a non-slash integration branch checked out in the main worktree (e.g. `v2`, `develop`, `trunk`)
  // as a base branch so one-off chats on it stay standalone instead of collapsing into a giant fake lane.
  if (mainBranch && !mainBranch.includes('/')) {
    base.add(mainBranch.toLowerCase());
  }
  return base;
}

function isDefaultBranch(branch: string | undefined, baseBranches: Set<string>): boolean {
  if (!branch) return true;
  const lower = branch.trim().toLowerCase();
  if (!lower || baseBranches.has(lower)) return true;
  return false;
}

function deriveLaneName(opts: {
  branch?: string;
  worktreePath?: string;
  baseBranches: Set<string>;
  fallbackTitle: string;
}): string {
  if (opts.branch && !isDefaultBranch(opts.branch, opts.baseBranches)) {
    const stripped = opts.branch
      .replace(/^(?:feat|fix|chore|docs|build|claude|codex|agy|overnight)\//i, '')
      .trim();
    if (stripped) return stripped.slice(0, 26);
  }
  if (opts.worktreePath) {
    const base = basename(opts.worktreePath);
    if (base) return base.slice(0, 26);
  }
  return opts.fallbackTitle.slice(0, 26);
}

export interface BuildLanesInput {
  sessions: RawSession[];
  agents: AgentTask[];
  worktrees: GitWorktreeInfo[];
  defaultBranch?: string;
  waitingSessionIds?: Set<string>;
  stoppedSessionIds?: Set<string>;
  mergedPrs?: MergedPrItem[];
  /** Git evidence per local branch; a branch missing from the map has been deleted. */
  branches?: Map<string, BranchEvidence>;
  /** Branches known to receive merges, besides the default one. */
  baseBranches?: string[];
  nowMs?: number;
}

export interface BuildLanesResult {
  lanes: WorkstreamLane[];
  finishedLanes: WorkstreamLane[];
  parkedLanes: WorkstreamLane[];
  standaloneAgents: AgentTask[];
  supersededSessionIds: Set<string>;
}

export function buildWorkstreamLanes(input: BuildLanesInput): BuildLanesResult {
  const nowMs = input.nowMs ?? Date.now();
  const nowDate = new Date(nowMs);
  const agentById = new Map(input.agents.map((a) => [a.id, a]));
  const activeWorktreePaths = new Set(
    input.worktrees.filter((w) => !w.isMain).map((w) => w.path.replace(/[/\\]+$/, '')),
  );
  const baseBranches = buildBaseBranches(
    input.defaultBranch,
    input.worktrees,
    input.baseBranches ?? [],
  );
  const waitingIds = input.waitingSessionIds ?? new Set<string>();
  const stoppedIds = input.stoppedSessionIds ?? new Set<string>();

  const latestMergedPrByBranch = new Map<string, { pr: MergedPrItem; ms: number }>();
  for (const pr of input.mergedPrs ?? []) {
    if (!pr.branch || isDefaultBranch(pr.branch, baseBranches)) continue;
    const norm = pr.branch.trim().toLowerCase();
    const parsed = pr.mergedAtIso ? Date.parse(pr.mergedAtIso) : Number.POSITIVE_INFINITY;
    const ts = Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
    const prev = latestMergedPrByBranch.get(norm);
    if (!prev || ts > prev.ms) {
      latestMergedPrByBranch.set(norm, { pr, ms: ts });
    }
  }

  // Build parentSessionId chain keys so parent -> child sessions link into one handoff group
  const sessionById = new Map(input.sessions.map((s) => [s.id, s]));
  const hasChild = new Set<string>();
  for (const s of input.sessions) {
    if (s.parentSessionId) hasChild.add(s.parentSessionId);
  }
  const resolveParentChainKey = (s: RawSession): string | undefined => {
    if (!s.parentSessionId && !hasChild.has(s.id)) return undefined;
    let cur: RawSession | undefined = s;
    let rootId = s.id;
    const seen = new Set<string>([s.id]);
    while (cur?.parentSessionId && !seen.has(cur.parentSessionId)) {
      rootId = cur.parentSessionId;
      seen.add(rootId);
      cur = sessionById.get(rootId);
    }
    return `chain:${rootId}`;
  };

  const effectiveHandoffKey = new Map<string, string>();
  for (const s of input.sessions) {
    const k = s.handoffGroupKey ?? resolveParentChainKey(s);
    if (k) effectiveHandoffKey.set(s.id, k);
  }

  // Map handoffGroupKey -> canonical lane key using the newest session's worktree or non-default branch
  const sessionsByRecency = [...input.sessions].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const handoffToAnchor = new Map<string, string>();
  for (const s of sessionsByRecency) {
    const hKey = effectiveHandoffKey.get(s.id);
    if (!hKey) continue;
    const normWt = s.worktreePath?.replace(/[/\\]+$/, '');
    const existing = handoffToAnchor.get(hKey);
    if (normWt && !existing?.startsWith('wt:')) {
      handoffToAnchor.set(hKey, `wt:${normWt}`);
    } else if (!existing && !isDefaultBranch(s.branch, baseBranches)) {
      handoffToAnchor.set(hKey, `branch:${s.branch}`);
    }
  }

  const groups = new Map<string, RawSession[]>();
  const ungrouped: RawSession[] = [];

  for (const s of input.sessions) {
    const normWt = s.worktreePath?.replace(/[/\\]+$/, '');
    const hKey = effectiveHandoffKey.get(s.id);
    const isActiveStandalone =
      waitingIds.has(s.id) || (!stoppedIds.has(s.id) && s.active);
    let key: string | null = null;
    if (hKey) {
      key = handoffToAnchor.get(hKey) ?? hKey;
    } else if (normWt) {
      key = `wt:${normWt}`;
    } else if (!isDefaultBranch(s.branch, baseBranches)) {
      key = `branch:${s.branch}`;
    } else if (isActiveStandalone) {
      // Live or waiting parallel chats on the base branch each get their own lane,
      // and auto-resolve into standaloneAgents once they finish.
      key = `session:${s.id}`;
    }

    if (!key) {
      ungrouped.push(s);
      continue;
    }
    const list = groups.get(key) ?? [];
    list.push(s);
    groups.set(key, list);
  }

  const lanes: WorkstreamLane[] = [];
  const finishedLanes: WorkstreamLane[] = [];
  const parkedLanes: WorkstreamLane[] = [];
  const supersededSessionIds = new Set<string>();

  for (const [key, members] of groups.entries()) {
    const sortedAsc = [...members].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const tipRaw = sortedAsc[sortedAsc.length - 1];
    const tipAgent = agentById.get(tipRaw.id);
    if (!tipAgent) continue;

    for (let i = 0; i < sortedAsc.length - 1; i++) {
      supersededSessionIds.add(sortedAsc[i].id);
    }

    const worktreePath =
      [...sortedAsc].reverse().find((m) => m.worktreePath)?.worktreePath?.replace(/[/\\]+$/, '');
    const branch = [...sortedAsc]
      .reverse()
      .find((m) => m.branch && !isDefaultBranch(m.branch, baseBranches))?.branch;

    const tipUpdatedMs = Date.parse(tipRaw.updatedAt);
    const ageMs = Number.isFinite(tipUpdatedMs) ? nowMs - tipUpdatedMs : Number.POSITIVE_INFINITY;
    const hasOpenWorktree = Boolean(worktreePath && activeWorktreePaths.has(worktreePath));
    const worktreeRemoved = Boolean(worktreePath && !hasOpenWorktree);

    const isWaiting = waitingIds.has(tipRaw.id);
    const isLive = !isWaiting && !stoppedIds.has(tipRaw.id) && tipRaw.active;
    const evidence = branch ? input.branches?.get(branch.trim()) : undefined;

    let finishedReason: string | undefined;
    let finishedMs = tipUpdatedMs;
    const mergedPr = branch ? latestMergedPrByBranch.get(branch.trim().toLowerCase()) : undefined;
    if (mergedPr) {
      const quietSinceMerge =
        !Number.isFinite(tipUpdatedMs) || tipUpdatedMs <= mergedPr.ms + MERGE_REUSE_GRACE_MS;
      // Chats often keep talking after their PR merges. Once quiet, only newer commits mean more work.
      const noNewerCommits =
        !isLive &&
        !isWaiting &&
        input.branches !== undefined &&
        (evidence?.tipMs === undefined || evidence.tipMs <= mergedPr.ms);
      if (quietSinceMerge || noNewerCommits) {
        finishedReason = `PR #${mergedPr.pr.num} merged ${mergedPr.pr.mergedAt}`;
        if (Number.isFinite(mergedPr.ms)) finishedMs = Math.max(mergedPr.ms, tipUpdatedMs);
      }
    }
    if (!finishedReason && evidence?.merged && !isLive && !isWaiting) {
      finishedReason = 'Branch merged';
    }
    if (!finishedReason && worktreeRemoved) finishedReason = 'Worktree removed';

    const unmerged = evidence?.remoteGone ? (evidence.unmergedCommits ?? 0) : 0;
    const maybeFinishedReason =
      unmerged > 0
        ? `Remote branch gone · ${unmerged} unmerged commit${unmerged === 1 ? '' : 's'}`
        : undefined;

    let status: LaneStatus;
    let statusLabel: string;
    let reason: string | undefined;
    if (finishedReason) {
      if (nowMs - finishedMs > LANE_24H_MS) continue;
      status = 'finished';
      statusLabel = 'Finished';
      reason = finishedReason;
    } else if (isWaiting) {
      status = 'waiting';
      statusLabel = 'Waiting';
    } else if (isLive) {
      status = 'live';
      statusLabel = tipAgent.workType === 'Blocked' ? 'Waiting' : tipAgent.workType;
    } else if (ageMs <= LANE_24H_MS) {
      status = 'idle';
      statusLabel = maybeFinishedReason ? 'Finished?' : 'Idle';
      reason = maybeFinishedReason;
    } else if (hasOpenWorktree) {
      status = 'parked';
      statusLabel = 'Parked';
      reason =
        maybeFinishedReason ??
        `Quiet ${formatRelativeAge(tipRaw.updatedAt, nowDate).replace(' ago', '')} · worktree open`;
    } else {
      continue;
    }

    let totalCostUsd = 0;
    let anyEstimated = false;
    const trail: LaneTrailItem[] = sortedAsc.map((m) => {
      const ag = agentById.get(m.id);
      if (ag?.costUsd) totalCostUsd += ag.costUsd;
      if (ag?.costEstimated) anyEstimated = true;
      return {
        id: m.id,
        title: ag?.summary || m.summary || m.name,
        updatedAt: m.updatedAt,
        age: formatRelativeAge(m.updatedAt, nowDate),
        active: m.active,
        costLabel: ag?.costLabel,
      };
    });

    const activity =
      tipRaw.lastActivity ||
      (tipAgent.file && tipAgent.file !== '—'
        ? `Editing ${tipAgent.file}`
        : tipAgent.summary);

    const keyHash = createHash('sha256').update(key).digest('hex').slice(0, 10);
    const slug = key.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);

    const bucket =
      status === 'finished' ? finishedLanes : status === 'parked' ? parkedLanes : lanes;
    bucket.push({
      id: `lane-${slug ? `${slug}-` : ''}${keyHash}`,
      name: deriveLaneName({
        branch,
        worktreePath,
        baseBranches,
        fallbackTitle: tipAgent.summary,
      }),
      branch,
      worktreePath,
      tool: tipAgent.tool,
      status,
      statusLabel,
      reason,
      tip: tipAgent,
      activity,
      handoffCount: sortedAsc.length,
      trail,
      totalCostUsd,
      totalCostLabel: formatCostUsd(totalCostUsd, anyEstimated),
      updatedAt: tipRaw.updatedAt,
      age: status === 'live' ? 'live' : formatRelativeAge(tipRaw.updatedAt, nowDate),
    });
  }

  const statusOrder: Record<LaneStatus, number> = {
    live: 0,
    waiting: 1,
    idle: 2,
    finished: 3,
    parked: 4,
  };
  lanes.sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      b.updatedAt.localeCompare(a.updatedAt),
  );

  const byRecency = (a: WorkstreamLane, b: WorkstreamLane) => b.updatedAt.localeCompare(a.updatedAt);
  finishedLanes.sort(byRecency);
  parkedLanes.sort(byRecency);

  const standaloneAgents = ungrouped
    .filter((s) => nowMs - Date.parse(s.updatedAt) <= LANE_24H_MS)
    .sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt.localeCompare(a.updatedAt))
    .map((s) => agentById.get(s.id))
    .filter((a): a is AgentTask => Boolean(a))
    .slice(0, 8);

  return { lanes, finishedLanes, parkedLanes, standaloneAgents, supersededSessionIds };
}
