import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { RawSession, TurnUsage } from '../types.js';
import {
  cleanChatBrief,
  extractTicket,
  inferWorkType,
  isEditTool,
  isQuestionText,
  normalizeFilePath,
} from './shared.js';

export interface AntigravityConversationMeta {
  id: string;
  summary?: string;
  runState?: string;
  updateTime?: string;
  workspacePath?: string;
}

function normalizeRepoPath(p: string): string {
  return p.replace(/[/\\]+$/, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textReferencesRepo(text: string, normRepo: string): boolean {
  if (!normRepo) return false;
  const re = new RegExp(
    `(^|[^A-Za-z0-9._-])${escapeRegExp(normRepo)}(?!/(?:\\.\\.)(?:/|$|["'\`\\s,;:)]))(?=$|[/\\\\"'\`\\s,;:)])`,
  );
  return re.test(text);
}

function pathWithinRepo(fp: string, normRepo: string): boolean {
  if (!normRepo || !isAbsolute(fp)) return false;
  const rel = relative(resolve(normRepo), resolve(fp));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isSystemConfigPath(fp: string): boolean {
  return /(?:^|\/)(?:\.gemini|\.claude)(?:\/|$)|^\/(?:tmp|private\/tmp)(?:\/|$)/.test(fp);
}

function safeTokens(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function unquoteArg(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return val;
    }
  }
  return val;
}

function extractUserRequestText(raw: string): string {
  const lower = raw.toLowerCase();
  const openTag = '<user_request>';
  const closeTag = '</user_request>';
  const start = lower.indexOf(openTag);
  if (start === -1) return raw.trim();
  const bodyStart = start + openTag.length;
  const end = lower.indexOf(closeTag, bodyStart);
  return (end === -1 ? raw : raw.slice(bodyStart, end)).trim();
}

function firstSummaryLine(text: string): string {
  return cleanChatBrief(text, 100);
}

export function parseAntigravityTranscript(
  content: string,
  convId: string,
  repoPath: string,
): RawSession | null {
  const normRepo = normalizeRepoPath(repoPath);
  const lines = content.split('\n');
  let editedInRepoCount = 0;
  let editedOtherRepoCount = 0;
  let readInRepoCount = 0;
  let readOtherRepoCount = 0;
  let sawFirstUserInput = false;
  let firstUserInputMatchesRepo = false;
  let totalTokens = 0;
  let reworkTokens = 0;
  let failedToolRuns = 0;
  let parseWarnings = 0;
  let updatedAt = new Date(0).toISOString();
  let updatedAtMs = 0;
  let lastTurnRole: 'user' | 'model' | null = null;
  let lastModelText = '';
  let ticket: string | undefined;
  let summary: string | undefined;
  let latestFocus: string | undefined;
  let stepsProgressPct: number | undefined;
  let afterError = false;

  const editedSet = new Set<string>();
  const fileEditCounts: Record<string, number> = Object.create(null);
  const fileLastEditedAt: Record<string, number> = Object.create(null);
  const recentUserAnswers: string[] = [];
  const toolNames: string[] = [];
  const log: string[] = [];
  const turns: TurnUsage[] = [];

  const processToolCall = (rawTc: unknown, lineTsMs: number): void => {
    if (!rawTc || typeof rawTc !== 'object' || Array.isArray(rawTc)) return;
    const tc = rawTc as Record<string, unknown>;
    if (typeof tc.name !== 'string') return;

    const rawArgs = (tc.args ?? tc.input ?? {}) as Record<string, unknown>;

    if (tc.name === 'update_focus') {
      const focusVal = unquoteArg(rawArgs.focus);
      if (typeof focusVal === 'string' && focusVal.trim()) {
        latestFocus = focusVal.trim().slice(0, 100);
      }
      return;
    }

    if (tc.name === 'update_steps') {
      if (rawArgs.steps !== undefined) {
        const stepsVal = unquoteArg(rawArgs.steps);
        if (!Array.isArray(stepsVal)) {
          parseWarnings++;
        } else if (stepsVal.length === 0) {
          stepsProgressPct = undefined;
        } else {
          const doneCount = stepsVal.filter((s) => {
            if (!s || typeof s !== 'object') return false;
            const status = (s as Record<string, unknown>).status;
            return status === 'done' || status === 'skipped';
          }).length;
          stepsProgressPct = Math.round((doneCount / stepsVal.length) * 100);
        }
      }
      return;
    }

    toolNames.push(tc.name);

    const rawFp =
      rawArgs.Path ??
      rawArgs.path ??
      rawArgs.TargetFile ??
      rawArgs.AbsolutePath ??
      rawArgs.file_path;
    const unquotedFp = unquoteArg(rawFp);
    const fp = typeof unquotedFp === 'string' ? unquotedFp.trim() : undefined;

    if (fp) {
      const inRepo = pathWithinRepo(fp, normRepo);
      const isOtherRepo = isAbsolute(fp) && !inRepo && !isSystemConfigPath(fp);
      if (isEditTool(tc.name)) {
        if (inRepo) editedInRepoCount++;
        else if (isOtherRepo) editedOtherRepoCount++;
        if (!isAbsolute(fp) || inRepo) {
          const norm = normalizeFilePath(fp, normRepo);
          editedSet.add(norm);
          fileEditCounts[norm] = (fileEditCounts[norm] ?? 0) + 1;
          if (lineTsMs > 0) {
            fileLastEditedAt[norm] = Math.max(fileLastEditedAt[norm] ?? 0, lineTsMs);
          }
          log.push(`[tool] ${tc.name} ${norm}`);
        }
      } else {
        if (inRepo) readInRepoCount++;
        else if (isOtherRepo) readOtherRepoCount++;
        log.push(`[tool] ${tc.name}`);
      }
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let entry: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        parseWarnings++;
        continue;
      }
      entry = parsed as Record<string, unknown>;
    } catch {
      parseWarnings++;
      continue;
    }

    const isSystemEntry =
      entry.type === 'SYSTEM_MESSAGE' || entry.source === 'SYSTEM_SDK';

    const ts =
      typeof entry.timestamp === 'string'
        ? entry.timestamp
        : typeof entry.created_at === 'string'
          ? entry.created_at
          : undefined;
    let lineTsMs = updatedAtMs;
    if (ts) {
      const tsMs = Date.parse(ts);
      if (Number.isFinite(tsMs)) {
        lineTsMs = tsMs;
        if (tsMs > updatedAtMs) {
          updatedAtMs = tsMs;
          updatedAt = ts;
        }
      }
    }

    const usage = (entry.usage ?? {}) as Record<string, unknown>;
    const inputTokens =
      safeTokens(usage.inputTokens) +
      safeTokens(usage.input_tokens) +
      safeTokens(entry.input_tokens) +
      safeTokens(entry.tokenCount);
    const outputTokens =
      safeTokens(usage.outputTokens) +
      safeTokens(usage.output_tokens) +
      safeTokens(entry.output_tokens);
    const cacheReadTokens =
      safeTokens(usage.cacheReadTokens) +
      safeTokens(usage.cache_read_tokens) +
      safeTokens(entry.cache_read_tokens);
    const cacheWriteTokens =
      safeTokens(usage.cacheWriteTokens) +
      safeTokens(usage.cache_creation_input_tokens) +
      safeTokens(entry.cache_write_tokens);
    const turnTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
    totalTokens += turnTokens;
    const turnModel =
      typeof entry.model === 'string' && entry.model.trim()
        ? entry.model.trim()
        : typeof usage.model === 'string' && usage.model.trim()
          ? usage.model.trim()
          : undefined;

    const role = typeof entry.role === 'string' ? entry.role : '';
    const isUserEntry =
      role === 'user' || entry.type === 'USER_INPUT' || entry.source === 'USER_EXPLICIT';
    const isModelEntry =
      role === 'model' || role === 'assistant' || entry.type === 'PLANNER_RESPONSE';
    const isErrorEntry =
      entry.isError === true || entry.is_error === true || entry.status === 'ERROR';

    const isReworkTurn = (isModelEntry && afterError && turnTokens > 0) || (isErrorEntry && turnTokens > 0);
    if (turnTokens > 0) {
      turns.push({
        timestampMs: lineTsMs > 0 ? lineTsMs : undefined,
        model: turnModel,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        rework: isReworkTurn,
      });
    }

    if (isUserEntry) {
      afterError = false;
      const rawUserText =
        typeof entry.text === 'string'
          ? entry.text
          : typeof entry.content === 'string'
            ? entry.content
            : '';
      const userText = extractUserRequestText(rawUserText);
      if (userText) {
        if (!sawFirstUserInput) {
          sawFirstUserInput = true;
          if (textReferencesRepo(userText, normRepo)) {
            firstUserInputMatchesRepo = true;
          }
        }
        lastTurnRole = 'user';
        recentUserAnswers.push(userText.slice(0, 300));
        if (!summary) summary = firstSummaryLine(userText);
        if (!ticket) ticket = extractTicket(userText);
        log.push(`[user] ${firstSummaryLine(userText).slice(0, 180)}`);
      }
    } else if (isModelEntry) {
      if (afterError && turnTokens > 0) {
        reworkTokens += turnTokens;
        afterError = false;
      }
      const modelText = (
        typeof entry.text === 'string'
          ? entry.text
          : typeof entry.response === 'string'
            ? entry.response
            : entry.type === 'PLANNER_RESPONSE' && typeof entry.content === 'string'
              ? entry.content
              : ''
      ).trim();
      if (modelText) {
        lastTurnRole = 'model';
        lastModelText = modelText;
        if (!ticket) ticket = extractTicket(modelText);
        log.push(`[agy] ${modelText.slice(0, 180)}`);
      }
      const singleToolCall = entry.toolCall ?? entry.tool_call;
      if (singleToolCall) {
        processToolCall(singleToolCall, lineTsMs);
      }
      if (Array.isArray(entry.tool_calls)) {
        for (const tc of entry.tool_calls) {
          processToolCall(tc, lineTsMs);
        }
      }
    } else if (!isErrorEntry && !isSystemEntry) {
      afterError = false;
    }

    if (isErrorEntry) {
      failedToolRuns++;
      reworkTokens += turnTokens;
      afterError = true;
      const errText = (
        typeof entry.text === 'string'
          ? entry.text
          : typeof entry.content === 'string'
            ? entry.content
            : ''
      ).trim();
      log.push(`[err] ${errText.slice(0, 140) || 'Tool error'}`);
    }
  }

  const matchesRepo =
    editedInRepoCount > 0 || editedOtherRepoCount > 0
      ? editedInRepoCount > editedOtherRepoCount ||
        (editedInRepoCount === editedOtherRepoCount &&
          (readInRepoCount > readOtherRepoCount ||
            (readInRepoCount === readOtherRepoCount && firstUserInputMatchesRepo)))
      : readInRepoCount > 0 || readOtherRepoCount > 0
        ? readInRepoCount > readOtherRepoCount ||
          (readInRepoCount === readOtherRepoCount && firstUserInputMatchesRepo)
        : firstUserInputMatchesRepo;

  if (!matchesRepo) return null;

  const pendingQuestion =
    lastTurnRole === 'model' && isQuestionText(lastModelText)
      ? lastModelText.slice(0, 280)
      : undefined;

  const active = updatedAtMs > 0 && Date.now() - updatedAtMs < 15 * 60 * 1000;

  return {
    id: convId,
    name: `agy-${convId.slice(0, 8)}`,
    tool: 'agy',
    active,
    editedFiles: [...editedSet],
    fileEditCounts,
    fileLastEditedAt,
    totalTokens,
    reworkTokens,
    turns,
    failedToolRuns,
    pendingQuestion,
    recentUserAnswers: recentUserAnswers.slice(-10),
    ticket: ticket ?? 'GENERAL',
    summary:
      (active ? latestFocus || summary : summary || latestFocus) ||
      (pendingQuestion ? cleanChatBrief(pendingQuestion, 80) : undefined) ||
      (editedSet.size > 0 ? `Editing ${[...editedSet][0]}` : 'Antigravity session'),
    workType: inferWorkType(toolNames, Boolean(pendingQuestion)),
    progressPct:
      stepsProgressPct !== undefined ? stepsProgressPct : pendingQuestion ? 70 : active ? 50 : 100,
    log: log.slice(-20),
    parseWarnings,
    updatedAt,
    deepLink: `conversation://${convId}`,
  };
}

export async function fetchAntigravityConversations(opts: {
  lsAddress?: string;
  csrfToken?: string;
  projectId?: string;
  fetchFn?: typeof fetch;
}): Promise<AntigravityConversationMeta[]> {
  const lsAddress = opts.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = opts.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddress) return [];

  let endpointUrl: URL;
  try {
    endpointUrl = new URL(`http://${lsAddress}/product.v1.ConversationService/ListConversations`);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpointUrl.hostname)) {
      return [];
    }
  } catch {
    return [];
  }

  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const res = await fetchFn(endpointUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        ...(csrfToken ? { 'x-antigravity-csrf-token': csrfToken } : {}),
      },
      body: JSON.stringify(opts.projectId ? { projectId: opts.projectId } : {}),
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as Record<string, unknown>;
    const rawList = Array.isArray(data.conversations)
      ? (data.conversations as Array<Record<string, unknown>>)
      : [];
    return rawList
      .filter((c) => typeof c.id === 'string' || typeof c.conversationId === 'string')
      .map((c) => ({
        id: String(c.id ?? c.conversationId),
        summary: typeof c.summary === 'string' ? c.summary : undefined,
        runState: typeof c.runState === 'string' ? c.runState : undefined,
        updateTime: typeof c.updateTime === 'string' ? c.updateTime : undefined,
        workspacePath: typeof c.workspacePath === 'string' ? c.workspacePath : undefined,
      }));
  } catch {
    return [];
  }
}

export async function collectAntigravitySessions(
  repoPath: string,
  opts: {
    brainDir?: string;
    lsAddress?: string;
    csrfToken?: string;
    projectId?: string;
    fetchFn?: typeof fetch;
  } = {},
): Promise<RawSession[]> {
  const brainDir =
    opts.brainDir ?? join(homedir(), '.gemini', 'antigravity', 'brain');

  const metaList = await fetchAntigravityConversations(opts);
  const metaMap = new Map<string, AntigravityConversationMeta>(
    metaList.map((m) => [m.id, m]),
  );

  let convDirs: string[];
  try {
    convDirs = await readdir(brainDir);
  } catch {
    convDirs = [];
  }

  const sessions: RawSession[] = [];
  const seenIds = new Set<string>();

  for (const convId of convDirs) {
    const transcriptPath = join(
      brainDir,
      convId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    try {
      const [content, info] = await Promise.all([
        readFile(transcriptPath, 'utf8'),
        stat(transcriptPath),
      ]);
      const meta = metaMap.get(convId);
      if (meta?.workspacePath && normalizeRepoPath(meta.workspacePath) !== normalizeRepoPath(repoPath)) {
        continue;
      }
      const parsed = parseAntigravityTranscript(content, convId, repoPath);
      if (!parsed) continue;
      if (parsed.updatedAt === new Date(0).toISOString()) {
        parsed.updatedAt = info.mtime.toISOString();
      }
      if (meta) {
        if (meta.summary) parsed.summary = meta.summary;
        if (meta.updateTime && meta.updateTime > parsed.updatedAt) {
          parsed.updatedAt = meta.updateTime;
        }
        if (meta.runState) {
          parsed.active = meta.runState === 'RUN_STATE_RUNNING';
        }
      }
      parsed.filePath = transcriptPath;
      sessions.push(parsed);
      seenIds.add(convId);
    } catch {
      // Skip conversations without a readable transcript
    }
  }

  // Include live conversations from ConversationService that matched workspacePath even if no local transcript yet
  const normRepo = normalizeRepoPath(repoPath);
  for (const meta of metaList) {
    if (seenIds.has(meta.id)) continue;
    if (meta.workspacePath && normalizeRepoPath(meta.workspacePath) === normRepo) {
      sessions.push({
        id: meta.id,
        name: `agy-${meta.id.slice(0, 8)}`,
        tool: 'agy',
        active: meta.runState === 'RUN_STATE_RUNNING',
        editedFiles: [],
        totalTokens: 0,
        failedToolRuns: 0,
        summary: meta.summary ? cleanChatBrief(meta.summary, 100) : 'Antigravity session',
        ticket: 'GENERAL',
        workType: meta.runState === 'RUN_STATE_RUNNING' ? 'Coding' : 'Planning',
        progressPct: meta.runState === 'RUN_STATE_RUNNING' ? 50 : 100,
        log: [],
        parseWarnings: 0,
        updatedAt: meta.updateTime ?? new Date().toISOString(),
        deepLink: `conversation://${meta.id}`,
      });
    }
  }

  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
