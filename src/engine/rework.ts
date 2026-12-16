import type {
  AgentTask,
  AlertItem,
  EfficiencyTelemetry,
  PrItem,
  RawSession,
  ThrashCallout,
} from '../types.js';

const BLENDED_USD_PER_1M_CLAUDE = 6.0;
const BLENDED_USD_PER_1M_AGY = 4.0;

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function formatUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

const DEFAULT_COLLISION_WINDOW_MS = 10 * 60 * 1000;

export function detectCollisions(
  sessions: RawSession[],
  opts: { nowMs?: number; windowMs?: number } = {},
): {
  alerts: AlertItem[];
  collidingFiles: Set<string>;
  collidingSessionIds: Set<string>;
} {
  const nowMs = opts.nowMs ?? Date.now();
  const windowMs = opts.windowMs ?? DEFAULT_COLLISION_WINDOW_MS;
  const activeSessions = sessions.filter((s) => s.active);
  const fileOwners = new Map<string, RawSession[]>();

  for (const session of activeSessions) {
    const fallbackMs = Date.parse(session.updatedAt);
    for (const file of session.editedFiles) {
      const hasFileTs =
        session.fileLastEditedAt != null &&
        Object.prototype.hasOwnProperty.call(session.fileLastEditedAt, file);
      const editMs = hasFileTs ? session.fileLastEditedAt![file] : fallbackMs;
      if (Number.isFinite(editMs) && editMs > 0 && nowMs - editMs > windowMs) {
        continue;
      }
      const owners = fileOwners.get(file) ?? [];
      owners.push(session);
      fileOwners.set(file, owners);
    }
  }

  const collidingFiles = new Set<string>();
  const collidingSessionIds = new Set<string>();
  const alerts: AlertItem[] = [];

  for (const [file, owners] of fileOwners.entries()) {
    if (owners.length >= 2) {
      collidingFiles.add(file);
      for (const owner of owners) {
        collidingSessionIds.add(owner.id);
      }
      const names = owners.map((o) => o.name).join(' & ');
      const ownerIds = owners.map((o) => o.id).sort().join(',');
      alerts.push({
        id: `collision-${file}`,
        kind: 'Collision',
        severity: 'red',
        title: `File collision on ${file}`,
        detail: `${owners.length} active agents (${names}) are editing ${file} concurrently.`,
        targetId: owners[0].id,
        fingerprint: `collision:${file}:${ownerIds}`.trim().slice(0, 512),
      });
    }
  }

  return { alerts, collidingFiles, collidingSessionIds };
}

export function detectStaleWork(opts: {
  openPrs: PrItem[];
  lastCommitIso: string | null;
  staleHours?: number;
  now?: Date;
}): AlertItem[] {
  const staleHours = opts.staleHours ?? 16;
  const now = opts.now ?? new Date();
  const thresholdMs = staleHours * 60 * 60 * 1000;
  const alerts: AlertItem[] = [];

  for (const pr of opts.openPrs) {
    if (!pr.updatedAt) continue;
    const ageMs = now.getTime() - Date.parse(pr.updatedAt);
    if (Number.isFinite(ageMs) && ageMs >= thresholdMs) {
      const hrs = Math.floor(ageMs / (60 * 60 * 1000));
      alerts.push({
        id: `stale-${pr.id}`,
        kind: 'Stale',
        severity: 'amber',
        title: `PR #${pr.num} idle for ${hrs}h`,
        detail: `"${pr.title}" has had no activity for ${hrs}h (threshold: ${staleHours}h).`,
        targetId: pr.id,
        fingerprint: `stale-pr:${pr.num}:${pr.updatedAt}`,
      });
    }
  }

  if (opts.lastCommitIso) {
    const commitAgeMs = now.getTime() - Date.parse(opts.lastCommitIso);
    if (Number.isFinite(commitAgeMs) && commitAgeMs >= thresholdMs) {
      const hrs = Math.floor(commitAgeMs / (60 * 60 * 1000));
      alerts.push({
        id: 'stale-repo-commits',
        kind: 'Stale',
        severity: 'amber',
        title: `No commits for ${hrs}h`,
        detail: `Active branch has no new commits in ${hrs}h (threshold: ${staleHours}h).`,
        fingerprint: `stale-commit:${opts.lastCommitIso}`,
      });
    }
  }

  return alerts;
}

export function computeEfficiency(
  sessions: RawSession[],
  mergedCount24h: number,
  now = new Date(),
): EfficiencyTelemetry {
  let totalTokens = 0;
  let totalRework = 0;
  let claudeTokens = 0;
  let agyTokens = 0;
  const thrashCallouts: ThrashCallout[] = [];
  const cutoffMs = now.getTime() - 24 * 60 * 60 * 1000;

  for (const s of sessions) {
    const updatedMs = Date.parse(s.updatedAt);
    if (Number.isFinite(updatedMs) && updatedMs < cutoffMs) continue;
    totalTokens += s.totalTokens;
    if (s.tool === 'claude') claudeTokens += s.totalTokens;
    else agyTokens += s.totalTokens;

    const rework =
      typeof s.reworkTokens === 'number'
        ? Math.min(s.reworkTokens, s.totalTokens)
        : s.failedToolRuns >= 3
          ? Math.round(s.totalTokens * 0.35)
          : 0;
    totalRework += rework;

    const hotFile =
      Object.entries(s.fileEditCounts ?? {}).sort((a, b) => b[1] - a[1])[0] ??
      (s.editedFiles[0] ? [s.editedFiles[0], 1] : null);

    if (s.failedToolRuns >= 3 || (hotFile && Number(hotFile[1]) >= 4 && s.failedToolRuns >= 2)) {
      const fileLabel = hotFile ? String(hotFile[0]) : 'multiple files';
      const editCount = hotFile ? Number(hotFile[1]) : s.editedFiles.length;
      thrashCallouts.push({
        id: `thrash-${s.id}`,
        sessionId: s.id,
        sessionName: s.name,
        file: fileLabel,
        detail: `${s.name} edited ${fileLabel} ${editCount}× across ${s.failedToolRuns} failed runs — ${formatTokens(rework || s.totalTokens)} tok`,
        reworkTokens: rework || s.totalTokens,
      });
    }
  }

  const efficiencyPct =
    totalTokens > 0
      ? Math.max(0, Math.min(100, Math.round(((totalTokens - totalRework) / totalTokens) * 100)))
      : 100;
  const reworkPct = 100 - efficiencyPct;

  const claudeUsd = (claudeTokens / 1_000_000) * BLENDED_USD_PER_1M_CLAUDE;
  const agyUsd = (agyTokens / 1_000_000) * BLENDED_USD_PER_1M_AGY;
  const totalUsd = claudeUsd + agyUsd;
  const costPerPr = mergedCount24h > 0 ? formatUsd(totalUsd / mergedCount24h) : '—';

  return {
    spend24h: formatUsd(totalUsd),
    tokens24h: formatTokens(totalTokens),
    claudeSpend: formatUsd(claudeUsd),
    agySpend: formatUsd(agyUsd),
    costPerPr,
    costDelta: thrashCallouts.length > 0 ? `${thrashCallouts.length} thrash loop(s)` : 'clean',
    efficiencyPct,
    reworkPct,
    thrashCallouts,
  };
}

export function buildAgentTasks(
  sessions: RawSession[],
  collidingFiles: Set<string>,
  collidingSessionIds?: Set<string>,
): AgentTask[] {
  const ordered = [...sessions].sort(
    (a, b) => Number(b.active) - Number(a.active) || b.updatedAt.localeCompare(a.updatedAt),
  );
  return ordered.slice(0, 12).map((s) => {
    const activeFile = s.editedFiles[s.editedFiles.length - 1] ?? '—';
    const collision = collidingSessionIds
      ? collidingSessionIds.has(s.id)
      : s.active && s.editedFiles.some((f) => collidingFiles.has(f));
    return {
      id: s.id,
      name: s.name,
      tool: s.tool,
      ticket: s.ticket ?? 'GENERAL',
      summary:
        s.summary ||
        (s.editedFiles.length > 0
          ? `Editing ${s.editedFiles[0]}`
          : s.tool === 'claude'
            ? 'Claude session'
            : 'Antigravity session'),
      file: activeFile,
      collision,
      active: s.active,
      workType: s.workType ?? (s.pendingQuestion ? 'Blocked' : s.active ? 'Coding' : 'Reviewing'),
      progressPct: s.progressPct ?? (s.pendingQuestion ? 70 : s.active ? 50 : 100),
      updatedAt: s.updatedAt,
      deepLink: s.deepLink,
    };
  });
}
