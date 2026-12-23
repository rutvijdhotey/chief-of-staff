import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type {
  AgentTask,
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

function buildBaseBranches(defaultBranch: string | undefined, worktrees: GitWorktreeInfo[]): Set<string> {
  const base = new Set(DEFAULT_BRANCH_NAMES);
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
  mergedBranches?: string[];
  nowMs?: number;
}

export interface BuildLanesResult {
  lanes: WorkstreamLane[];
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
  const baseBranches = buildBaseBranches(input.defaultBranch, input.worktrees);
  const waitingIds = input.waitingSessionIds ?? new Set<string>();
  const stoppedIds = input.stoppedSessionIds ?? new Set<string>();

  const locallyMergedBranches = new Set<string>();
  for (const b of input.mergedBranches ?? []) {
    if (!isDefaultBranch(b, baseBranches)) {
      locallyMergedBranches.add(b.trim().toLowerCase());
    }
  }

  const mergedPrLatestMsByBranch = new Map<string, number>();
  for (const pr of input.mergedPrs ?? []) {
    if (!pr.branch || isDefaultBranch(pr.branch, baseBranches)) continue;
    const norm = pr.branch.trim().toLowerCase();
    const parsed = pr.mergedAtIso ? Date.parse(pr.mergedAtIso) : Number.POSITIVE_INFINITY;
    const ts = Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
    const prev = mergedPrLatestMsByBranch.get(norm);
    if (prev === undefined || ts > prev) {
      mergedPrLatestMsByBranch.set(norm, ts);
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

    const normBranch = branch?.trim().toLowerCase();
    let isMergedBranch = false;
    if (normBranch) {
      if (locallyMergedBranches.has(normBranch)) {
        isMergedBranch = true;
      } else if (mergedPrLatestMsByBranch.has(normBranch)) {
        const mergedAtMs = mergedPrLatestMsByBranch.get(normBranch)!;
        if (
          !Number.isFinite(mergedAtMs) ||
          !Number.isFinite(tipUpdatedMs) ||
          tipUpdatedMs <= mergedAtMs + MERGE_REUSE_GRACE_MS
        ) {
          isMergedBranch = true;
        }
      }
    }

    // Auto-resolve rule: branch merged (PR or local git) OR backing worktree removed
    if (isMergedBranch || worktreeRemoved) {
      if (ageMs <= LANE_24H_MS) {
        ungrouped.push(tipRaw);
      }
      continue;
    }

    // Visibility rule: active within 24h OR backed by an open non-main worktree
    if (ageMs > LANE_24H_MS && !hasOpenWorktree) {
      continue;
    }

    const isWaiting = waitingIds.has(tipRaw.id);
    const isStopped = stoppedIds.has(tipRaw.id);
    const isLive = !isWaiting && !isStopped && tipRaw.active;
    const status: LaneStatus = isWaiting ? 'waiting' : isLive ? 'live' : 'idle';
    const statusLabel =
      status === 'waiting'
        ? 'Waiting'
        : status === 'idle'
          ? 'Idle'
          : tipAgent.workType === 'Blocked'
            ? 'Waiting'
            : tipAgent.workType;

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

    lanes.push({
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
  };
  lanes.sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      b.updatedAt.localeCompare(a.updatedAt),
  );

  const standaloneAgents = ungrouped
    .sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt.localeCompare(a.updatedAt))
    .map((s) => agentById.get(s.id))
    .filter((a): a is AgentTask => Boolean(a))
    .slice(0, 8);

  return { lanes, standaloneAgents, supersededSessionIds };
}
