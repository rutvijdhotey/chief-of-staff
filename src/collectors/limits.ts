import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CapacityTelemetry, HarnessCapacity, LimitWindow, ToolKind } from '../types.js';
import { computeTurnCost, formatCostUsd, type PricingOverrides } from '../engine/pricing.js';

export interface CapturedWindow {
  usedPct: number;
  resetsAt?: string;
}

export interface CapturedRateLimitsFile {
  updatedAt: string;
  fiveHour?: CapturedWindow;
  sevenDay?: CapturedWindow;
  sessionContextWindows: Record<string, number>;
}

export interface HarnessManualBudget {
  session5hTokens?: number;
  weekly7dTokens?: number;
  session5hUsd?: number;
  weekly7dUsd?: number;
}

export interface ManualLimitsConfig {
  claude?: HarnessManualBudget;
  agy?: HarnessManualBudget;
}

export interface RollingHarnessUsage {
  tokens5h: number;
  usd5h: number;
  estimated5h: boolean;
  tokens7d: number;
  usd7d: number;
  estimated7d: boolean;
}

const MAX_STATUSLINE_BYTES = 64 * 1024;
const MAX_TRANSCRIPT_BYTES = 20 * 1024 * 1024;
const MAX_STORED_SESSIONS = 50;
const LOCK_STALE_MS = 5_000;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function defaultRateLimitsPath(): string {
  return join(homedir(), '.cos-dash', 'rate-limits.json');
}

export function defaultManualLimitsPath(): string {
  return join(homedir(), '.cos-dash', 'limits.json');
}

function safePosTokens(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function parsePct(val: unknown): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function parseResetsAt(val: unknown): string | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    // Claude statusLine emits epoch seconds (e.g. 1738425600) or ms
    const ms = val < 1e12 ? val * 1000 : val;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
  }
  if (typeof val === 'string' && val.trim()) {
    const ms = Date.parse(val);
    if (Number.isFinite(ms) && ms > 0) {
      return new Date(ms).toISOString();
    }
  }
  return undefined;
}

function parseWindow(raw: unknown): CapturedWindow | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const usedPct = parsePct(obj.used_percentage ?? obj.usedPct);
  if (usedPct === undefined) return undefined;
  const resetsAt = parseResetsAt(obj.resets_at ?? obj.resetsAt);
  return { usedPct, ...(resetsAt ? { resetsAt } : {}) };
}

function isValidWindowSize(val: unknown): val is number {
  return (
    typeof val === 'number' &&
    Number.isFinite(val) &&
    Number.isInteger(val) &&
    val >= 1_000 &&
    val <= 10_000_000
  );
}

function sanitizeSessionWindows(raw: unknown): Record<string, number> {
  const out: Record<string, number> = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const entries = Object.entries(raw as Record<string, unknown>);
  for (const [k, v] of entries.slice(-MAX_STORED_SESSIONS)) {
    if (!k || k.length > 128 || BLOCKED_KEYS.has(k)) continue;
    if (isValidWindowSize(v)) {
      out[k] = v;
    }
  }
  return out;
}

export async function loadCapturedRateLimits(
  filePath: string = defaultRateLimitsPath(),
): Promise<CapturedRateLimitsFile | null> {
  let raw: string;
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.size > MAX_STATUSLINE_BYTES * 2) return null;
    raw = await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date(0).toISOString();
  return {
    updatedAt,
    fiveHour: parseWindow(obj.fiveHour),
    sevenDay: parseWindow(obj.sevenDay),
    sessionContextWindows: sanitizeSessionWindows(obj.sessionContextWindows),
  };
}

async function atomicWriteSecureJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T | null> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const lockPath = `${filePath}.lock`;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      await handle.close();
      try {
        return await fn();
      } finally {
        await rm(lockPath, { force: true }).catch(() => {});
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        return null;
      }
      try {
        const st = await lstat(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          await rm(lockPath, { force: true }).catch(() => {});
          continue;
        }
      } catch {
        continue;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  return null;
}

export async function captureClaudeStatusLinePayload(
  rawJson: string,
  filePath: string = defaultRateLimitsPath(),
  now: Date = new Date(),
): Promise<CapturedRateLimitsFile | null> {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return null;
  if (Buffer.byteLength(rawJson, 'utf8') > MAX_STATUSLINE_BYTES) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  const rateLimits =
    obj.rate_limits && typeof obj.rate_limits === 'object' && !Array.isArray(obj.rate_limits)
      ? (obj.rate_limits as Record<string, unknown>)
      : {};
  const fiveHour = parseWindow(rateLimits.five_hour);
  const sevenDay = parseWindow(rateLimits.seven_day);

  const sessionId =
    typeof obj.session_id === 'string' && obj.session_id.trim() && obj.session_id.length <= 128
      ? obj.session_id.trim()
      : undefined;
  const ctxObj =
    obj.context_window &&
    typeof obj.context_window === 'object' &&
    !Array.isArray(obj.context_window)
      ? (obj.context_window as Record<string, unknown>)
      : {};
  const ctxWindowSize = isValidWindowSize(ctxObj.context_window_size)
    ? ctxObj.context_window_size
    : undefined;

  if (!fiveHour && !sevenDay && !(sessionId && ctxWindowSize)) {
    return null;
  }

  return withFileLock(filePath, async () => {
    const existing = await loadCapturedRateLimits(filePath);
    const mergedWindows: Record<string, number> = Object.create(null);
    if (existing?.sessionContextWindows) {
      for (const [k, v] of Object.entries(existing.sessionContextWindows)) {
        if (!BLOCKED_KEYS.has(k)) mergedWindows[k] = v;
      }
    }
    if (sessionId && ctxWindowSize && !BLOCKED_KEYS.has(sessionId)) {
      delete mergedWindows[sessionId];
      mergedWindows[sessionId] = ctxWindowSize;
    }

    const prunedWindows: Record<string, number> = Object.create(null);
    const entries = Object.entries(mergedWindows);
    for (const [k, v] of entries.slice(-MAX_STORED_SESSIONS)) {
      prunedWindows[k] = v;
    }

    const next: CapturedRateLimitsFile = {
      updatedAt: now.toISOString(),
      fiveHour: fiveHour ?? existing?.fiveHour,
      sevenDay: sevenDay ?? existing?.sevenDay,
      sessionContextWindows: prunedWindows,
    };

    await atomicWriteSecureJson(filePath, next);
    return next;
  });
}

function parsePositiveBudget(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 1e12 ? val : undefined;
}

function parseHarnessBudget(raw: unknown): HarnessManualBudget | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: HarnessManualBudget = {
    session5hTokens: parsePositiveBudget(obj.session5hTokens),
    weekly7dTokens: parsePositiveBudget(obj.weekly7dTokens),
    session5hUsd: parsePositiveBudget(obj.session5hUsd),
    weekly7dUsd: parsePositiveBudget(obj.weekly7dUsd),
  };
  if (
    out.session5hTokens === undefined &&
    out.weekly7dTokens === undefined &&
    out.session5hUsd === undefined &&
    out.weekly7dUsd === undefined
  ) {
    return undefined;
  }
  return out;
}

export async function loadManualLimits(
  filePath: string = defaultManualLimitsPath(),
): Promise<ManualLimitsConfig> {
  let raw: string;
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.size > MAX_STATUSLINE_BYTES) return {};
    raw = await readFile(filePath, 'utf8');
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const obj = parsed as Record<string, unknown>;
  return {
    claude: Object.prototype.hasOwnProperty.call(obj, 'claude')
      ? parseHarnessBudget(obj.claude)
      : undefined,
    agy: Object.prototype.hasOwnProperty.call(obj, 'agy') ? parseHarnessBudget(obj.agy) : undefined,
  };
}

function accumulateTranscriptUsage(
  content: string,
  tool: ToolKind,
  cutoff5h: number,
  cutoff7d: number,
  fallbackMs: number,
  target: RollingHarnessUsage,
  overrides?: PricingOverrides,
): void {
  const lines = content.split('\n');
  let lastValidTsMs = 0;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let entry: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      entry = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    const tsStr =
      typeof entry.timestamp === 'string'
        ? entry.timestamp
        : typeof entry.created_at === 'string'
          ? entry.created_at
          : undefined;
    const parsedTs = tsStr ? Date.parse(tsStr) : Number.NaN;
    if (Number.isFinite(parsedTs) && parsedTs > 0) {
      lastValidTsMs = parsedTs;
    }
    const tsMs =
      Number.isFinite(parsedTs) && parsedTs > 0
        ? parsedTs
        : lastValidTsMs > 0
          ? lastValidTsMs
          : fallbackMs;
    if (tsMs < cutoff7d) continue;

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let model: string | undefined;

    if (tool === 'claude') {
      const msg = (entry.message ?? {}) as Record<string, unknown>;
      const usage = (msg.usage ?? {}) as Record<string, unknown>;
      inputTokens = safePosTokens(usage.input_tokens);
      outputTokens = safePosTokens(usage.output_tokens);
      cacheReadTokens = safePosTokens(usage.cache_read_input_tokens);
      cacheWriteTokens = safePosTokens(usage.cache_creation_input_tokens);
      model = typeof msg.model === 'string' && msg.model.trim() ? msg.model.trim() : undefined;
    } else {
      const usage = (entry.usage ?? {}) as Record<string, unknown>;
      inputTokens =
        safePosTokens(usage.inputTokens) +
        safePosTokens(usage.input_tokens) +
        safePosTokens(entry.input_tokens) +
        safePosTokens(entry.tokenCount);
      outputTokens =
        safePosTokens(usage.outputTokens) +
        safePosTokens(usage.output_tokens) +
        safePosTokens(entry.output_tokens);
      cacheReadTokens =
        safePosTokens(usage.cacheReadTokens) +
        safePosTokens(usage.cache_read_tokens) +
        safePosTokens(entry.cache_read_tokens);
      cacheWriteTokens =
        safePosTokens(usage.cacheWriteTokens) +
        safePosTokens(usage.cache_creation_input_tokens) +
        safePosTokens(entry.cache_write_tokens);
      model =
        typeof entry.model === 'string' && entry.model.trim()
          ? entry.model.trim()
          : typeof usage.model === 'string' && usage.model.trim()
            ? usage.model.trim()
            : undefined;
    }

    const total = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
    if (total <= 0) continue;

    const { usd, estimated } = computeTurnCost(
      { model, tool, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
      overrides,
    );

    target.tokens7d += total;
    target.usd7d += usd;
    if (estimated) target.estimated7d = true;

    if (tsMs >= cutoff5h) {
      target.tokens5h += total;
      target.usd5h += usd;
      if (estimated) target.estimated5h = true;
    }
  }
}

export async function collectAccountRollingUsage(
  opts: {
    nowMs?: number;
    claudeProjectsRoot?: string;
    antigravityBrainDir?: string;
    pricingOverrides?: PricingOverrides;
    maxFilesPerHarness?: number;
  } = {},
): Promise<{ claude: RollingHarnessUsage; agy: RollingHarnessUsage }> {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff5h = nowMs - FIVE_HOURS_MS;
  const cutoff7d = nowMs - SEVEN_DAYS_MS;
  const maxFiles = opts.maxFilesPerHarness ?? 120;

  const claudeRoot = opts.claudeProjectsRoot ?? join(homedir(), '.claude', 'projects');
  const agyBrain = opts.antigravityBrainDir ?? join(homedir(), '.gemini', 'antigravity', 'brain');

  const claude: RollingHarnessUsage = {
    tokens5h: 0,
    usd5h: 0,
    estimated5h: false,
    tokens7d: 0,
    usd7d: 0,
    estimated7d: false,
  };
  const agy: RollingHarnessUsage = {
    tokens5h: 0,
    usd5h: 0,
    estimated5h: false,
    tokens7d: 0,
    usd7d: 0,
    estimated7d: false,
  };

  // Claude projects: ~/.claude/projects/*/*.jsonl
  try {
    const projDirs = await readdir(claudeRoot, { withFileTypes: true });
    const candidates: Array<{ path: string; mtimeMs: number }> = [];
    await Promise.all(
      projDirs
        .filter((d) => d.isDirectory() && !d.isSymbolicLink())
        .map(async (proj) => {
          const projPath = join(claudeRoot, proj.name);
          try {
            const files = await readdir(projPath, { withFileTypes: true });
            await Promise.all(
              files
                .filter((f) => f.isFile() && !f.isSymbolicLink() && f.name.endsWith('.jsonl'))
                .map(async (f) => {
                  const full = join(projPath, f.name);
                  try {
                    const info = await lstat(full);
                    if (
                      info.isFile() &&
                      info.size <= MAX_TRANSCRIPT_BYTES &&
                      info.mtimeMs >= cutoff7d
                    ) {
                      candidates.push({ path: full, mtimeMs: info.mtimeMs });
                    }
                  } catch {
                    // skip vanished file
                  }
                }),
            );
          } catch {
            // skip unreadable dir
          }
        }),
    );
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const file of candidates.slice(0, maxFiles)) {
      try {
        const content = await readFile(file.path, 'utf8');
        accumulateTranscriptUsage(
          content,
          'claude',
          cutoff5h,
          cutoff7d,
          file.mtimeMs,
          claude,
          opts.pricingOverrides,
        );
      } catch {
        // skip unreadable file
      }
    }
  } catch {
    // Claude projects dir absent
  }

  // Antigravity brain: ~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl
  try {
    const convDirs = await readdir(agyBrain, { withFileTypes: true });
    const candidates: Array<{ path: string; mtimeMs: number }> = [];
    await Promise.all(
      convDirs
        .filter((d) => d.isDirectory() && !d.isSymbolicLink())
        .map(async (conv) => {
          const full = join(agyBrain, conv.name, '.system_generated', 'logs', 'transcript.jsonl');
          try {
            const info = await lstat(full);
            if (info.isFile() && info.size <= MAX_TRANSCRIPT_BYTES && info.mtimeMs >= cutoff7d) {
              candidates.push({ path: full, mtimeMs: info.mtimeMs });
            }
          } catch {
            // skip
          }
        }),
    );
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const file of candidates.slice(0, maxFiles)) {
      try {
        const content = await readFile(file.path, 'utf8');
        accumulateTranscriptUsage(
          content,
          'agy',
          cutoff5h,
          cutoff7d,
          file.mtimeMs,
          agy,
          opts.pricingOverrides,
        );
      } catch {
        // skip unreadable file
      }
    }
  } catch {
    // Antigravity brain dir absent
  }

  return { claude, agy };
}

function formatTokensShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(Math.round(n));
}

export function formatResetCountdown(resetsAtIso: string | undefined, nowMs: number): {
  resetLabel?: string;
  stale: boolean;
} {
  if (!resetsAtIso) return { stale: false };
  const resetMs = Date.parse(resetsAtIso);
  if (!Number.isFinite(resetMs)) return { stale: false };
  const diffMs = resetMs - nowMs;
  if (diffMs <= 0) {
    return { resetLabel: 'resetting', stale: true };
  }
  const totalMins = Math.max(1, Math.round(diffMs / 60_000));
  if (totalMins < 60) {
    return { resetLabel: `${totalMins}m`, stale: false };
  }
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours < 24) {
    return { resetLabel: mins > 0 ? `${hours}h${String(mins).padStart(2, '0')}m` : `${hours}h`, stale: false };
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return { resetLabel: remHours > 0 ? `${days}d${remHours}h` : `${days}d`, stale: false };
}

function buildWindowFromBudget(
  tokens: number,
  usd: number,
  usdEstimated: boolean,
  capTokens?: number,
  capUsd?: number,
): LimitWindow {
  let usedPct: number | undefined;
  if (capUsd && capUsd > 0) {
    usedPct = Math.max(0, Math.min(100, Math.round((usd / capUsd) * 100)));
  } else if (capTokens && capTokens > 0) {
    usedPct = Math.max(0, Math.min(100, Math.round((tokens / capTokens) * 100)));
  }
  const remainingPct = usedPct !== undefined ? Math.max(0, 100 - usedPct) : undefined;
  const usdStr = formatCostUsd(usd, usdEstimated);
  const label =
    usedPct !== undefined
      ? `${usedPct}% (${formatTokensShort(tokens)} · ${usdStr})`
      : `${formatTokensShort(tokens)} (${usdStr})`;
  return {
    usedPct,
    remainingPct,
    tokens,
    usd,
    usdEstimated,
    label,
  };
}

function buildHarnessCapacity(
  captured: CapturedRateLimitsFile | null | undefined,
  budget: HarnessManualBudget | undefined,
  rolling: RollingHarnessUsage,
  nowMs: number,
): HarnessCapacity {
  if (captured && (captured.fiveHour || captured.sevenDay)) {
    const buildCaptured = (
      win: CapturedWindow | undefined,
      tokens: number,
      usd: number,
      usdEstimated: boolean,
    ): LimitWindow => {
      if (!win) {
        return buildWindowFromBudget(tokens, usd, usdEstimated);
      }
      const { resetLabel, stale } = formatResetCountdown(win.resetsAt, nowMs);
      if (stale) {
        return {
          resetsAt: win.resetsAt,
          resetLabel: resetLabel ?? 'resetting',
          tokens,
          usd,
          usdEstimated,
          label: 'resetting',
          stale: true,
        };
      }
      const remainingPct = Math.max(0, 100 - win.usedPct);
      const label = resetLabel ? `${win.usedPct}% (${resetLabel})` : `${win.usedPct}%`;
      return {
        usedPct: win.usedPct,
        remainingPct,
        resetsAt: win.resetsAt,
        resetLabel,
        tokens,
        usd,
        usdEstimated,
        label,
        stale: false,
      };
    };

    return {
      source: 'statusline',
      session5h: buildCaptured(captured.fiveHour, rolling.tokens5h, rolling.usd5h, rolling.estimated5h),
      weekly7d: buildCaptured(captured.sevenDay, rolling.tokens7d, rolling.usd7d, rolling.estimated7d),
      updatedAt: captured.updatedAt,
    };
  }

  const session5h = buildWindowFromBudget(
    rolling.tokens5h,
    rolling.usd5h,
    rolling.estimated5h,
    budget?.session5hTokens,
    budget?.session5hUsd,
  );
  const weekly7d = buildWindowFromBudget(
    rolling.tokens7d,
    rolling.usd7d,
    rolling.estimated7d,
    budget?.weekly7dTokens,
    budget?.weekly7dUsd,
  );
  const hasBudget = session5h.usedPct !== undefined || weekly7d.usedPct !== undefined;

  return {
    source: hasBudget ? 'local-budget' : 'rollup',
    session5h,
    weekly7d,
  };
}

export function computeCapacityTelemetry(opts: {
  nowMs?: number;
  captured?: CapturedRateLimitsFile | null;
  manualLimits?: ManualLimitsConfig;
  rolling: { claude: RollingHarnessUsage; agy: RollingHarnessUsage };
}): CapacityTelemetry {
  const nowMs = opts.nowMs ?? Date.now();
  return {
    claude: buildHarnessCapacity(opts.captured, opts.manualLimits?.claude, opts.rolling.claude, nowMs),
    agy: buildHarnessCapacity(null, opts.manualLimits?.agy, opts.rolling.agy, nowMs),
  };
}
