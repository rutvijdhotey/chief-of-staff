import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type {
  AlertItem,
  AutoResolvedItem,
  ExecutiveMove,
  HookEvent,
  MergedPrItem,
  NeedsMeItem,
  NeedsMeKind,
  PrItem,
  RawSession,
} from '../types.js';
import { formatRelativeAge } from '../collectors/git-gh.js';

export interface LlmCompareInput {
  question: string;
  recentAnswers: Array<{ sessionName: string; answer: string }>;
  mergedPrs: Array<{ num: number; title: string }>;
}

export type LlmCompareFn = (
  input: LlmCompareInput,
) => Promise<{ resolved: boolean; reason: string }>;

interface DecisionMemoryEntry {
  itemId: string;
  question: string;
  answer: string;
  ticket?: string;
  timestamp: string;
}

interface DedupCacheFile {
  restoredIds: string[];
  dismissedIds: string[];
  dismissedAlerts: Record<string, string>;
  decisionMemory: DecisionMemoryEntry[];
  hashCache: Record<string, { resolved: boolean; reason: string }>;
}

const EMPTY_CACHE: DedupCacheFile = {
  restoredIds: [],
  dismissedIds: [],
  dismissedAlerts: {},
  decisionMemory: [],
  hashCache: {},
};

const MAX_DISMISSED_ALERTS = 500;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function normalizeAlertFingerprint(raw: string): string {
  return String(raw ?? '').trim().slice(0, 512);
}

export function getAlertFingerprint(alert: AlertItem): string {
  return normalizeAlertFingerprint(alert.fingerprint ?? `${alert.id}:${alert.detail}`);
}

function sanitizeDismissedAlerts(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_DISMISSED_ALERTS) break;
    if (!k || k.length > 256 || FORBIDDEN_KEYS.has(k)) continue;
    if (typeof v === 'string') {
      const norm = normalizeAlertFingerprint(v);
      if (norm) {
        out[k] = norm;
        count++;
      }
    }
  }
  return out;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'should',
  'would', 'could', 'into', 'about', 'what', 'which', 'when', 'where', 'will',
  'your', 'our', 'are', 'was', 'were', 'been', 'being', 'use', 'using',
]);

function significantTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9#_-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) {
    if (b.has(w)) inter++;
  }
  return inter / (a.size + b.size - inter);
}

function inferQuestionKind(text: string): NeedsMeKind {
  if (/\b(plan|ticket|breakdown|approve|approval)\b/i.test(text)) return 'Plan Approval';
  return 'Decision';
}

function buildQuickReplies(kind: NeedsMeKind): string[] {
  switch (kind) {
    case 'Permission':
      return ['Approve once', 'Deny and explain'];
    case 'Plan Approval':
      return ['Approved — proceed', 'Hold — revise scope'];
    case 'Thrash Escalation':
      return ['Stop retrying, summarize root cause', 'Revert last edit and try simpler approach'];
    default:
      return ['Proceed with recommended option', 'Hold until we review'];
  }
}

function stableCandidateId(prefix: string, sessionId: string, text: string): string {
  const h = createHash('sha256').update(`${sessionId}:${text}`).digest('hex').slice(0, 10);
  return `${prefix}-${h}`;
}

function buildDefaultEnvLlmCompare(): LlmCompareFn | undefined {
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!anthropicKey && !geminiKey) return undefined;

  return async (input) => {
    const prompt = [
      'You are a Chief of Staff deduplication classifier.',
      'Return strict JSON: {"resolved": boolean, "reason": string}.',
      'Set resolved=true ONLY if the pending question is clearly answered by one of the recent user answers or resolved by a merged PR.',
      `Question: ${input.question}`,
      `Recent answers: ${JSON.stringify(input.recentAnswers.slice(-10))}`,
      `Merged PRs: ${JSON.stringify(input.mergedPrs.slice(-10))}`,
    ].join('\n');

    if (anthropicKey) {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: process.env.COS_ANTHROPIC_MODEL ?? 'claude-3-5-haiku-latest',
          max_tokens: 200,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        throw new Error(`Anthropic API HTTP ${res.status}`);
      }
      const data = (await res.json()) as { content?: Array<{ text?: string }> };
      const text = data.content?.[0]?.text ?? '';
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as { resolved?: boolean; reason?: string };
        return { resolved: Boolean(parsed.resolved), reason: String(parsed.reason ?? '') };
      }
      return { resolved: false, reason: '' };
    } else if (geminiKey) {
      const model = process.env.COS_GEMINI_MODEL ?? 'gemini-2.5-flash';
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': geminiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!res.ok) {
        throw new Error(`Gemini API HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as { resolved?: boolean; reason?: string };
        return { resolved: Boolean(parsed.resolved), reason: String(parsed.reason ?? '') };
      }
      return { resolved: false, reason: '' };
    }
    return { resolved: false, reason: '' };
  };
}

export class DedupEngine {
  private readonly cachePath: string;
  private readonly llmCompare?: LlmCompareFn;
  private cache: DedupCacheFile | null = null;
  private loadPromise: Promise<DedupCacheFile> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(opts: { cachePath: string; llmCompare?: LlmCompareFn }) {
    this.cachePath = opts.cachePath;
    this.llmCompare = opts.llmCompare ?? buildDefaultEnvLlmCompare();
  }

  private async loadCache(): Promise<DedupCacheFile> {
    if (this.cache) return this.cache;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const raw = await readFile(this.cachePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<DedupCacheFile>;
        this.cache = {
          restoredIds: Array.isArray(parsed.restoredIds) ? parsed.restoredIds : [],
          dismissedIds: Array.isArray(parsed.dismissedIds) ? parsed.dismissedIds : [],
          dismissedAlerts: sanitizeDismissedAlerts(parsed.dismissedAlerts),
          decisionMemory: Array.isArray(parsed.decisionMemory) ? parsed.decisionMemory : [],
          hashCache: parsed.hashCache && typeof parsed.hashCache === 'object' ? parsed.hashCache : {},
        };
      } catch {
        this.cache = {
          restoredIds: [...EMPTY_CACHE.restoredIds],
          dismissedIds: [...EMPTY_CACHE.dismissedIds],
          dismissedAlerts: Object.create(null),
          decisionMemory: [],
          hashCache: {},
        };
      }
      return this.cache;
    })();
    try {
      return await this.loadPromise;
    } finally {
      this.loadPromise = null;
    }
  }

  private async writeCacheAtomic(): Promise<void> {
    const cache = await this.loadCache();
    await mkdir(dirname(this.cachePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${this.cachePath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmpPath, JSON.stringify(cache, null, 2), { encoding: 'utf8', mode: 0o600 });
      await rename(tmpPath, this.cachePath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  private async saveCache(): Promise<void> {
    const run = this.writeQueue.then(
      () => this.writeCacheAtomic(),
      () => this.writeCacheAtomic(),
    );
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  async recordUserAnswer(
    itemId: string,
    question: string,
    answer: string,
    ticket?: string,
  ): Promise<void> {
    const cache = await this.loadCache();
    cache.decisionMemory.push({
      itemId,
      question,
      answer,
      ticket,
      timestamp: new Date().toISOString(),
    });
    // Keep last 100 decisions
    if (cache.decisionMemory.length > 100) {
      cache.decisionMemory = cache.decisionMemory.slice(-100);
    }
    cache.restoredIds = cache.restoredIds.filter((id) => id !== itemId);
    await this.saveCache();
  }

  async restoreAutoResolved(id: string): Promise<void> {
    const cache = await this.loadCache();
    if (!cache.restoredIds.includes(id)) {
      cache.restoredIds.push(id);
    }
    cache.dismissedIds = cache.dismissedIds.filter((d) => d !== id);
    await this.saveCache();
  }

  async dismissNeedsMe(id: string): Promise<void> {
    const cache = await this.loadCache();
    if (!cache.dismissedIds.includes(id)) {
      cache.dismissedIds.push(id);
    }
    await this.saveCache();
  }

  async dismissAlert(id: string, fingerprint: string): Promise<void> {
    const cleanId = id.trim();
    const normFp = normalizeAlertFingerprint(fingerprint);
    if (!cleanId || cleanId.length > 256 || FORBIDDEN_KEYS.has(cleanId) || !normFp) return;
    const cache = await this.loadCache();
    cache.dismissedAlerts[cleanId] = normFp;
    const keys = Object.keys(cache.dismissedAlerts);
    if (keys.length > MAX_DISMISSED_ALERTS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_DISMISSED_ALERTS)) {
        delete cache.dismissedAlerts[oldKey];
      }
    }
    await this.saveCache();
  }

  async restoreAllAlerts(): Promise<void> {
    const cache = await this.loadCache();
    cache.dismissedAlerts = Object.create(null);
    await this.saveCache();
  }

  async filterAlerts(alerts: AlertItem[]): Promise<AlertItem[]> {
    const cache = await this.loadCache();
    return alerts.filter((a) => {
      if (FORBIDDEN_KEYS.has(a.id)) return true;
      const dismissedFp = cache.dismissedAlerts[a.id];
      return dismissedFp !== getAlertFingerprint(a);
    });
  }

  async evaluate(input: {
    sessions: RawSession[];
    mergedPrs: MergedPrItem[];
    hookEvents: HookEvent[];
    nowMs?: number;
  }): Promise<{ needsMe: NeedsMeItem[]; autoResolved: AutoResolvedItem[] }> {
    const cache = await this.loadCache();
    const needsMe: NeedsMeItem[] = [];
    const autoResolved: AutoResolvedItem[] = [];
    let cacheDirty = false;
    const nowMs = input.nowMs ?? Date.now();
    const HOOK_TTL_MS = 15 * 60 * 1000;
    const SUPERSEDE_GRACE_MS = 5_000;

    const candidates: NeedsMeItem[] = [];
    const sessionById = new Map(input.sessions.map((s) => [s.id, s]));

    // 1. Live Claude Code hook events
    // Stop hooks act as a clear signal for earlier pending hooks on the same session
    const latestStopBySession = new Map<string, number>();
    for (const ev of input.hookEvents) {
      if (ev.event === 'Stop') {
        const ts = Date.parse(ev.timestamp);
        if (Number.isFinite(ts)) {
          latestStopBySession.set(
            ev.sessionId,
            Math.max(latestStopBySession.get(ev.sessionId) ?? 0, ts),
          );
        }
      }
    }

    const activeHookEvents: HookEvent[] = [];
    const sessionsWithPermReq = new Set<string>();
    for (const ev of input.hookEvents) {
      if (ev.event === 'Stop') continue;
      const evMs = Date.parse(ev.timestamp);
      if (!Number.isFinite(evMs) || nowMs - evMs > HOOK_TTL_MS) continue;
      const stopMs = latestStopBySession.get(ev.sessionId);
      if (stopMs !== undefined && evMs <= stopMs) continue;
      const session = sessionById.get(ev.sessionId);
      if (session) {
        const sessMs = Date.parse(session.updatedAt);
        if (Number.isFinite(sessMs) && sessMs > evMs + SUPERSEDE_GRACE_MS) continue;
      }
      if (ev.event === 'PermissionRequest') {
        sessionsWithPermReq.add(ev.sessionId);
      }
      activeHookEvents.push(ev);
    }

    for (const ev of activeHookEvents) {
      // Deduplicate Notification permission banners when a live PermissionRequest already exists
      if (
        ev.event === 'Notification' &&
        sessionsWithPermReq.has(ev.sessionId) &&
        /permission/i.test(ev.message)
      ) {
        continue;
      }
      const kind: NeedsMeKind =
        ev.event === 'PermissionRequest' ? 'Permission' : 'Decision';
      const title = ev.command ? `${ev.message}: ${ev.command}` : ev.message;
      const id = stableCandidateId('hook', ev.sessionId, title);
      const session = sessionById.get(ev.sessionId);
      const baseLog = session?.log.slice(-11) ?? [];
      candidates.push({
        id,
        kind,
        tool: ev.tool,
        sessionId: ev.sessionId,
        sessionName: session?.name ?? `${ev.tool}-${ev.sessionId.slice(0, 8)}`,
        sessionSummary: session?.summary,
        ticket: session?.ticket ?? 'LIVE',
        title,
        age: formatRelativeAge(ev.timestamp),
        updatedAt: ev.timestamp,
        quickReplies: buildQuickReplies(kind),
        logTail: [...baseLog, `[hook:${ev.event}] ${title}`],
        deepLink: session?.deepLink,
      });
    }

    // 2. Session pending questions & thrash escalations
    for (const s of input.sessions) {
      if (s.pendingQuestion) {
        const kind = inferQuestionKind(s.pendingQuestion);
        const id = stableCandidateId('nm', s.id, s.pendingQuestion);
        candidates.push({
          id,
          kind,
          tool: s.tool,
          sessionId: s.id,
          sessionName: s.name,
          sessionSummary: s.summary,
          ticket: s.ticket ?? 'GENERAL',
          title: s.pendingQuestion,
          age: formatRelativeAge(s.updatedAt),
          updatedAt: s.updatedAt,
          quickReplies: buildQuickReplies(kind),
          logTail: s.log.slice(-12),
          deepLink: s.deepLink,
        });
      } else if (s.failedToolRuns >= 3) {
        const title = `Thrash loop: ${s.failedToolRuns} failed runs in ${s.editedFiles[0] ?? s.name}`;
        const id = stableCandidateId('thrash', s.id, title);
        candidates.push({
          id,
          kind: 'Thrash Escalation',
          tool: s.tool,
          sessionId: s.id,
          sessionName: s.name,
          sessionSummary: s.summary,
          ticket: s.ticket ?? 'GENERAL',
          title,
          age: formatRelativeAge(s.updatedAt),
          updatedAt: s.updatedAt,
          quickReplies: buildQuickReplies('Thrash Escalation'),
          logTail: s.log.slice(-12),
          deepLink: s.deepLink,
        });
      }
    }

    const dedupedCandidates = [...new Map(candidates.map((c) => [c.id, c])).values()];
    const mergedPrMap = new Map<number, MergedPrItem>(
      input.mergedPrs.map((p) => [p.num, p]),
    );

    for (const item of dedupedCandidates) {
      if (cache.dismissedIds.includes(item.id)) continue;

      // Persistent Restore override: never re-suppress
      if (cache.restoredIds.includes(item.id)) {
        needsMe.push({ ...item, kind: 'Restored' });
        continue;
      }

      // Deterministic check 1: Question references a PR #N that is already merged
      const prRefs = [...item.title.matchAll(/#(\d+)\b/g)].map((m) => Number(m[1]));
      const mergedMatch = prRefs.find((n) => mergedPrMap.has(n));
      if (mergedMatch !== undefined) {
        const pr = mergedPrMap.get(mergedMatch)!;
        autoResolved.push({
          id: item.id,
          kind: item.kind,
          tool: item.tool,
          sessionId: item.sessionId,
          sessionName: item.sessionName,
          ticket: item.ticket,
          title: item.title,
          reason: `PR #${pr.num} ("${pr.title}") merged ${pr.mergedAt}`,
          age: item.age,
          updatedAt: item.updatedAt,
        });
        continue;
      }

      // Deterministic check 2: Recorded DecisionMemory match
      const itemTokens = significantTokens(item.title);
      const memMatch = cache.decisionMemory.find(
        (m) =>
          m.itemId === item.id ||
          jaccardSimilarity(itemTokens, significantTokens(m.question)) >= 0.5,
      );
      if (memMatch) {
        autoResolved.push({
          id: item.id,
          kind: item.kind,
          tool: item.tool,
          sessionId: item.sessionId,
          sessionName: item.sessionName,
          ticket: item.ticket,
          title: item.title,
          reason: `Answered "${memMatch.answer.slice(0, 60)}" in CoS memory`,
          age: item.age,
          updatedAt: item.updatedAt,
        });
        continue;
      }

      // Optional hash-cached LLM comparison against other sessions' user answers & merged PRs
      if (this.llmCompare && item.kind !== 'Permission' && item.kind !== 'Thrash Escalation') {
        const otherAnswers = input.sessions
          .filter((s) => s.id !== item.sessionId)
          .flatMap((s) =>
            (s.recentUserAnswers ?? []).map((answer) => ({
              sessionName: s.name,
              answer,
            })),
          );

        const hashPayload = JSON.stringify({
          q: item.title,
          a: otherAnswers,
          p: input.mergedPrs.map((p) => p.num),
        });
        const hash = createHash('sha256').update(hashPayload).digest('hex');

        let verdict = cache.hashCache[hash];
        if (!verdict) {
          try {
            verdict = await this.llmCompare({
              question: item.title,
              recentAnswers: otherAnswers,
              mergedPrs: input.mergedPrs.map((p) => ({ num: p.num, title: p.title })),
            });
            cache.hashCache[hash] = verdict;
            cacheDirty = true;
          } catch {
            // Transient LLM error: do NOT poison hashCache; degrade cleanly for this turn
            verdict = { resolved: false, reason: '' };
          }
        }

        if (verdict.resolved) {
          autoResolved.push({
            id: item.id,
            kind: item.kind,
            tool: item.tool,
            sessionId: item.sessionId,
            sessionName: item.sessionName,
            ticket: item.ticket,
            title: item.title,
            reason: verdict.reason || 'Resolved in another session',
            age: item.age,
            updatedAt: item.updatedAt,
          });
          continue;
        }
      }

      needsMe.push(item);
    }

    if (cacheDirty) {
      await this.saveCache();
    }

    return { needsMe, autoResolved };
  }
}

export function computeNextMoves(input: {
  needsMe: NeedsMeItem[];
  openPrs: PrItem[];
  alerts: AlertItem[];
}): ExecutiveMove[] {
  const moves: ExecutiveMove[] = [];

  // 1. Green PR ready for instant squash merge
  const greenPr = input.openPrs.find((p) => p.ci === 'pass');
  if (greenPr) {
    moves.push({
      label: `Merge PR #${greenPr.num}: ${greenPr.title}`,
      type: 'pr',
      id: greenPr.id,
    });
  }

  // 2. Highest priority Needs Me (Permission > Thrash Escalation > Plan Approval > Decision)
  const priorityOrder: Record<NeedsMeKind, number> = {
    Permission: 0,
    'Thrash Escalation': 1,
    'Plan Approval': 2,
    Restored: 3,
    Decision: 4,
  };
  const sortedNm = [...input.needsMe].sort(
    (a, b) => priorityOrder[a.kind] - priorityOrder[b.kind],
  );
  if (sortedNm[0]) {
    const labelTarget = sortedNm[0].sessionSummary
      ? sortedNm[0].sessionSummary.slice(0, 36)
      : sortedNm[0].sessionName;
    moves.push({
      label: `Unblock ${labelTarget}: ${sortedNm[0].title.slice(0, 64)}`,
      type: 'nm',
      id: sortedNm[0].id,
    });
  }

  // 3. Alert priority: Collision > Blocked > Drift > Stale
  const alertPriority: Record<AlertItem['kind'], number> = {
    Collision: 0,
    Blocked: 1,
    Drift: 2,
    Stale: 3,
  };
  const topAlert = [...input.alerts].sort(
    (a, b) => alertPriority[a.kind] - alertPriority[b.kind],
  )[0];
  if (topAlert) {
    moves.push({
      label: topAlert.title,
      type: 'alert',
      id: topAlert.id,
    });
  }

  // Fill remaining slots up to 3 from extra Needs Me or open PRs
  for (const nm of sortedNm.slice(1)) {
    if (moves.length >= 3) break;
    const labelTarget = nm.sessionSummary ? nm.sessionSummary.slice(0, 36) : nm.sessionName;
    moves.push({
      label: `Reply to ${labelTarget}: ${nm.title.slice(0, 64)}`,
      type: 'nm',
      id: nm.id,
    });
  }
  for (const pr of input.openPrs) {
    if (moves.length >= 3) break;
    if (moves.some((m) => m.id === pr.id)) continue;
    moves.push({
      label: `Review PR #${pr.num} (${pr.ciText}): ${pr.title}`,
      type: 'pr',
      id: pr.id,
    });
  }

  return moves.slice(0, 3);
}
