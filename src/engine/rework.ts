import type {
  AgentTask,
  AlertItem,
  EfficiencyTelemetry,
  PrItem,
  RawSession,
  SessionTokenBreakdown,
  ThrashCallout,
  TurnUsage,
} from '../types.js';
import {
  computeTurnCost,
  formatCostUsd,
  resolveContextWindow,
  type PricingOverrides,
} from './pricing.js';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function getEffectiveTurns(s: RawSession): TurnUsage[] {
  if (Array.isArray(s.turns) && s.turns.length > 0) {
    return s.turns;
  }
  if (s.totalTokens > 0) {
    const updatedMs = Date.parse(s.updatedAt);
    return [
      {
        timestampMs: Number.isFinite(updatedMs) && updatedMs > 0 ? updatedMs : undefined,
        inputTokens: s.totalTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ];
  }
  return [];
}

export interface SessionCostSummary {
  costUsd: number;
  costLabel: string;
  costEstimated: boolean;
  reworkUsd: number;
  primaryModel?: string;
  tokenBreakdown: SessionTokenBreakdown;
}

export function computeSessionCost(
  session: RawSession,
  overrides?: PricingOverrides,
): SessionCostSummary {
  const turns = getEffectiveTurns(session);
  let costUsd = 0;
  let reworkUsd = 0;
  let costEstimated = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let hasExplicitReworkTurn = false;
  const modelTokens = new Map<string, number>();

  for (const t of turns) {
    const turnTotal = t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;
    if (turnTotal <= 0) continue;
    const { usd, estimated } = computeTurnCost(
      {
        model: t.model,
        tool: session.tool,
        inputTokens: t.inputTokens,
        outputTokens: t.outputTokens,
        cacheReadTokens: t.cacheReadTokens,
        cacheWriteTokens: t.cacheWriteTokens,
      },
      overrides,
    );
    costUsd += usd;
    if (estimated) costEstimated = true;
    if (t.rework) {
      hasExplicitReworkTurn = true;
      reworkUsd += usd;
    }
    inputTokens += t.inputTokens;
    outputTokens += t.outputTokens;
    cacheReadTokens += t.cacheReadTokens;
    cacheWriteTokens += t.cacheWriteTokens;
    if (t.model) {
      modelTokens.set(t.model, (modelTokens.get(t.model) ?? 0) + turnTotal);
    }
  }

  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  if (!hasExplicitReworkTurn && totalTokens > 0 && typeof session.reworkTokens === 'number' && session.reworkTokens > 0) {
    reworkUsd = costUsd * Math.min(1, session.reworkTokens / totalTokens);
  }

  let primaryModel: string | undefined;
  let topTokens = -1;
  for (const [m, tok] of modelTokens.entries()) {
    if (tok > topTokens) {
      topTokens = tok;
      primaryModel = m;
    }
  }

  return {
    costUsd,
    costLabel: formatCostUsd(costUsd, costEstimated),
    costEstimated,
    reworkUsd,
    primaryModel,
    tokenBreakdown: {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
    },
  };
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
  overrides?: PricingOverrides,
): EfficiencyTelemetry {
  let totalTokens = 0;
  let totalRework = 0;
  let claudeUsd = 0;
  let agyUsd = 0;
  let claudeEstimated = false;
  let agyEstimated = false;
  const thrashCallouts: ThrashCallout[] = [];
  const cutoffMs = now.getTime() - 24 * 60 * 60 * 1000;

  for (const s of sessions) {
    const updatedMs = Date.parse(s.updatedAt);
    const sessionIn24h = !Number.isFinite(updatedMs) || updatedMs >= cutoffMs;
    const turns = getEffectiveTurns(s);
    const hasPerTurnTimestamps = turns.some(
      (t) => typeof t.timestampMs === 'number' && Number.isFinite(t.timestampMs) && t.timestampMs > 0,
    );

    if (!sessionIn24h && !hasPerTurnTimestamps) continue;

    let sessionTokens24h = 0;
    let sessionReworkTokens24h = 0;
    let sessionUsd24h = 0;
    let sessionReworkUsd24h = 0;
    let sessionEstimated24h = false;
    let hasExplicitRework24h = false;

    for (const t of turns) {
      const turnTs =
        typeof t.timestampMs === 'number' && Number.isFinite(t.timestampMs) && t.timestampMs > 0
          ? t.timestampMs
          : updatedMs;
      if (Number.isFinite(turnTs) && turnTs < cutoffMs) continue;

      const turnTotal = t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;
      if (turnTotal <= 0) continue;

      const { usd, estimated } = computeTurnCost(
        {
          model: t.model,
          tool: s.tool,
          inputTokens: t.inputTokens,
          outputTokens: t.outputTokens,
          cacheReadTokens: t.cacheReadTokens,
          cacheWriteTokens: t.cacheWriteTokens,
        },
        overrides,
      );

      sessionTokens24h += turnTotal;
      sessionUsd24h += usd;
      if (estimated) sessionEstimated24h = true;
      if (t.rework) {
        hasExplicitRework24h = true;
        sessionReworkTokens24h += turnTotal;
        sessionReworkUsd24h += usd;
      }
    }

    if (sessionTokens24h === 0 && !sessionIn24h) continue;

    totalTokens += sessionTokens24h;
    if (s.tool === 'claude') {
      claudeUsd += sessionUsd24h;
      if (sessionEstimated24h) claudeEstimated = true;
    } else {
      agyUsd += sessionUsd24h;
      if (sessionEstimated24h) agyEstimated = true;
    }

    const rework = hasExplicitRework24h
      ? Math.min(sessionReworkTokens24h, sessionTokens24h)
      : typeof s.reworkTokens === 'number'
        ? Math.min(s.reworkTokens, sessionTokens24h)
        : s.failedToolRuns >= 3
          ? Math.round(sessionTokens24h * 0.35)
          : 0;
    totalRework += rework;

    const reworkUsd = hasExplicitRework24h
      ? sessionReworkUsd24h
      : sessionTokens24h > 0 && rework > 0
        ? sessionUsd24h * (rework / sessionTokens24h)
        : 0;

    if (!sessionIn24h) continue;

    const hotFile =
      Object.entries(s.fileEditCounts ?? {}).sort((a, b) => b[1] - a[1])[0] ??
      (s.editedFiles[0] ? [s.editedFiles[0], 1] : null);

    if (s.failedToolRuns >= 3 || (hotFile && Number(hotFile[1]) >= 4 && s.failedToolRuns >= 2)) {
      const fileLabel = hotFile ? String(hotFile[0]) : 'multiple files';
      const editCount = hotFile ? Number(hotFile[1]) : s.editedFiles.length;
      const calloutUsd = reworkUsd > 0 ? reworkUsd : sessionUsd24h;
      const reworkCostLabel = formatCostUsd(calloutUsd, sessionEstimated24h);
      thrashCallouts.push({
        id: `thrash-${s.id}`,
        sessionId: s.id,
        sessionName: s.name,
        file: fileLabel,
        detail: `${s.name} edited ${fileLabel} ${editCount}× across ${s.failedToolRuns} failed runs — ${reworkCostLabel} (${formatTokens(rework || sessionTokens24h)} tok)`,
        reworkTokens: rework || sessionTokens24h,
        reworkUsd: calloutUsd,
        reworkCostLabel,
      });
    }
  }

  const efficiencyPct =
    totalTokens > 0
      ? Math.max(0, Math.min(100, Math.round(((totalTokens - totalRework) / totalTokens) * 100)))
      : 100;
  const reworkPct = 100 - efficiencyPct;

  const totalUsd = claudeUsd + agyUsd;
  const spendEstimated = claudeEstimated || agyEstimated;
  const costPerPr =
    mergedCount24h > 0 ? formatCostUsd(totalUsd / mergedCount24h, spendEstimated) : '—';

  return {
    spend24h: formatCostUsd(totalUsd, spendEstimated),
    spendEstimated,
    tokens24h: formatTokens(totalTokens),
    claudeSpend: formatCostUsd(claudeUsd, claudeEstimated),
    agySpend: formatCostUsd(agyUsd, agyEstimated),
    costPerPr,
    costDelta: thrashCallouts.length > 0 ? `${thrashCallouts.length} thrash loop(s)` : 'clean',
    efficiencyPct,
    reworkPct,
    thrashCallouts,
  };
}

export interface SessionContextSummary {
  contextTokens?: number;
  contextWindow?: number;
  contextPct?: number;
  contextLabel?: string;
}

function formatContextCompact(n: number): string {
  if (n >= 999_500) {
    const m = n / 1_000_000;
    const rounded = Math.round(m * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}M` : `${rounded.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    return `${Math.round(n / 1_000)}k`;
  }
  return String(n);
}

export function computeSessionContext(
  session: RawSession,
  overrides?: PricingOverrides,
  explicitWindow?: number,
): SessionContextSummary {
  const turns = Array.isArray(session.turns) ? session.turns : [];
  let latestTurn: TurnUsage | undefined;
  let maxContextTokens = 0;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const occ = t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens;
    if (occ > 0) {
      latestTurn = t;
      if (occ > maxContextTokens) {
        maxContextTokens = occ;
      }
    }
  }
  if (!latestTurn) {
    return {};
  }
  const contextTokens =
    latestTurn.inputTokens + latestTurn.cacheReadTokens + latestTurn.cacheWriteTokens;
  const contextWindow = resolveContextWindow(
    latestTurn.model,
    session.tool,
    overrides,
    explicitWindow,
    maxContextTokens,
  );
  const contextPct = Math.max(0, Math.min(100, Math.round((contextTokens / contextWindow) * 100)));
  const contextLabel = `${formatContextCompact(contextTokens)}/${formatContextCompact(contextWindow)}`;
  return {
    contextTokens,
    contextWindow,
    contextPct,
    contextLabel,
  };
}

export function buildAgentTasks(
  sessions: RawSession[],
  collidingFiles: Set<string>,
  collidingSessionIds?: Set<string>,
  overrides?: PricingOverrides,
  sessionContextWindows?: Record<string, number>,
  limit = 12,
): AgentTask[] {
  const ordered = [...sessions].sort(
    (a, b) => Number(b.active) - Number(a.active) || b.updatedAt.localeCompare(a.updatedAt),
  );
  return ordered.slice(0, limit).map((s) => {
    const activeFile = s.editedFiles[s.editedFiles.length - 1] ?? '—';
    const collision = collidingSessionIds
      ? collidingSessionIds.has(s.id)
      : s.active && s.editedFiles.some((f) => collidingFiles.has(f));
    const cost = computeSessionCost(s, overrides);
    const explicitWindow =
      sessionContextWindows && Object.prototype.hasOwnProperty.call(sessionContextWindows, s.id)
        ? sessionContextWindows[s.id]
        : undefined;
    const ctx = computeSessionContext(s, overrides, explicitWindow);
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
      costUsd: cost.costUsd,
      costLabel: cost.costLabel,
      costEstimated: cost.costEstimated,
      primaryModel: cost.primaryModel,
      tokenBreakdown: cost.tokenBreakdown,
      ...(ctx.contextTokens !== undefined ? ctx : {}),
    };
  });
}
