import { basename } from 'node:path';
import type {
  AgentTask,
  GitWorktreeInfo,
  LaneStatus,
  LaneTrailItem,
  RawSession,
  WorkstreamLane,
} from '../types.js';
import { formatRelativeAge } from '../collectors/git-gh.js';
import { formatCostUsd } from './pricing.js';

const LANE_24H_MS = 24 * 60 * 60 * 1000;
const LANE_LIVE_MS = 15 * 60 * 1000;
const DEFAULT_BRANCH_NAMES = new Set(['main', 'master', 'unknown', 'head', 'detached']);

function isDefaultBranch(branch: string | undefined, repoDefaultBranch?: string): boolean {
  if (!branch) return true;
  const lower = branch.trim().toLowerCase();
  if (!lower || DEFAULT_BRANCH_NAMES.has(lower)) return true;
  if (repoDefaultBranch && lower === repoDefaultBranch.trim().toLowerCase()) return true;
  return false;
}

function deriveLaneName(opts: {
  branch?: string;
  worktreePath?: string;
  fallbackTitle: string;
}): string {
  if (opts.branch && !DEFAULT_BRANCH_NAMES.has(opts.branch.toLowerCase())) {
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
  const waitingIds = input.waitingSessionIds ?? new Set<string>();

  // Map handoffGroupKey -> canonical lane key if any session in the chain has a worktree or non-default branch
  const handoffToAnchor = new Map<string, string>();
  for (const s of input.sessions) {
    if (!s.handoffGroupKey) continue;
    const normWt = s.worktreePath?.replace(/[/\\]+$/, '');
    if (normWt) {
      handoffToAnchor.set(s.handoffGroupKey, `wt:${normWt}`);
    } else if (!isDefaultBranch(s.branch, input.defaultBranch) && !handoffToAnchor.has(s.handoffGroupKey)) {
      handoffToAnchor.set(s.handoffGroupKey, `branch:${s.branch}`);
    }
  }

  const groups = new Map<string, RawSession[]>();
  const ungrouped: RawSession[] = [];

  for (const s of input.sessions) {
    const normWt = s.worktreePath?.replace(/[/\\]+$/, '');
    let key: string | null = null;
    if (s.handoffGroupKey) {
      key = handoffToAnchor.get(s.handoffGroupKey) ?? s.handoffGroupKey;
    } else if (normWt) {
      key = `wt:${normWt}`;
    } else if (!isDefaultBranch(s.branch, input.defaultBranch)) {
      key = `branch:${s.branch}`;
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
      .find((m) => m.branch && !DEFAULT_BRANCH_NAMES.has(m.branch.toLowerCase()))?.branch;

    const tipUpdatedMs = Date.parse(tipRaw.updatedAt);
    const ageMs = Number.isFinite(tipUpdatedMs) ? nowMs - tipUpdatedMs : Number.POSITIVE_INFINITY;
    const hasOpenWorktree = Boolean(worktreePath && activeWorktreePaths.has(worktreePath));

    // Visibility rule: active within 24h OR backed by an open non-main worktree
    if (ageMs > LANE_24H_MS && !hasOpenWorktree) {
      continue;
    }

    const isWaiting = waitingIds.has(tipRaw.id);
    const isLive = !isWaiting && (tipRaw.active || ageMs < LANE_LIVE_MS);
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

    lanes.push({
      id: `lane-${key.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48)}`,
      name: deriveLaneName({
        branch,
        worktreePath,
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
