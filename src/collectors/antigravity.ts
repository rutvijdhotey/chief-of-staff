import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import type { RawSession, WorkType } from '../types.js';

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
  const re = new RegExp(`(^|[^A-Za-z0-9._-])${escapeRegExp(normRepo)}(?=$|[/\\\\"'\`\\s,;:)])`);
  return re.test(text);
}

function pathWithinRepo(fp: string, normRepo: string): boolean {
  return fp === normRepo || fp.startsWith(normRepo + '/') || fp.startsWith(normRepo + '\\');
}

function normalizeFilePath(filePath: string, repoPath: string): string {
  if (!isAbsolute(filePath)) return filePath;
  const rel = relative(repoPath, filePath);
  return rel.startsWith('..') ? filePath : rel;
}

function isQuestionText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith('?')) return true;
  const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? '';
  if (lastLine.endsWith('?')) return true;
  return /\b(should we|would you like|do you want|please confirm|approve|which option)\b/i.test(lastLine);
}

function extractTicket(text: string): string | undefined {
  const match = text.match(/\b([A-Z]{1,6}-\d+|#\d+|T-\d+|D\d+)\b/);
  return match?.[1];
}

function inferWorkType(toolNames: string[], hasPendingQuestion: boolean): WorkType {
  if (hasPendingQuestion) return 'Blocked';
  const last = toolNames[toolNames.length - 1]?.toLowerCase() ?? '';
  if (last.includes('command') || last.includes('test')) return 'Testing';
  if (last.includes('edit') || last.includes('write')) return 'Coding';
  if (last.includes('read') || last.includes('grep') || last.includes('find')) return 'Reviewing';
  return 'Planning';
}

export function parseAntigravityTranscript(
  content: string,
  convId: string,
  repoPath: string,
): RawSession | null {
  const normRepo = normalizeRepoPath(repoPath);
  const lines = content.split('\n');
  let matchesRepo = false;
  let totalTokens = 0;
  let reworkTokens = 0;
  let failedToolRuns = 0;
  let parseWarnings = 0;
  let updatedAt = new Date(0).toISOString();
  let lastTurnRole: 'user' | 'model' | null = null;
  let lastModelText = '';
  let ticket: string | undefined;
  let summary: string | undefined;

  const editedSet = new Set<string>();
  const fileEditCounts: Record<string, number> = {};
  const recentUserAnswers: string[] = [];
  const toolNames: string[] = [];
  const log: string[] = [];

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

    if (textReferencesRepo(trimmed, normRepo)) {
      matchesRepo = true;
    }

    if (typeof entry.timestamp === 'string' && entry.timestamp > updatedAt) {
      updatedAt = entry.timestamp;
    }

    const usage = (entry.usage ?? {}) as Record<string, unknown>;
    const turnTokens =
      (typeof usage.inputTokens === 'number' ? usage.inputTokens : 0) +
      (typeof usage.outputTokens === 'number' ? usage.outputTokens : 0) +
      (typeof usage.input_tokens === 'number' ? usage.input_tokens : 0) +
      (typeof usage.output_tokens === 'number' ? usage.output_tokens : 0) +
      (typeof entry.tokenCount === 'number' ? entry.tokenCount : 0);
    totalTokens += turnTokens;

    const role = typeof entry.role === 'string' ? entry.role : '';
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';

    if (role === 'user' && text) {
      lastTurnRole = 'user';
      recentUserAnswers.push(text.slice(0, 300));
      if (!summary) summary = text.slice(0, 100);
      if (!ticket) ticket = extractTicket(text);
      log.push(`[user] ${text.slice(0, 180)}`);
    } else if (role === 'model' || role === 'assistant') {
      if (text) {
        lastTurnRole = 'model';
        lastModelText = text;
        if (!ticket) ticket = extractTicket(text);
        log.push(`[agy] ${text.slice(0, 180)}`);
      }
      const toolCall = (entry.toolCall ?? entry.tool_call) as Record<string, unknown> | undefined;
      if (toolCall && typeof toolCall.name === 'string') {
        toolNames.push(toolCall.name);
        const args = (toolCall.args ?? toolCall.input ?? {}) as Record<string, unknown>;
        const fp =
          typeof args.Path === 'string'
            ? args.Path
            : typeof args.path === 'string'
              ? args.path
              : typeof args.TargetFile === 'string'
                ? args.TargetFile
                : undefined;
        if (fp) {
          if (pathWithinRepo(fp, normRepo)) matchesRepo = true;
          if (/edit|write|replace/i.test(toolCall.name)) {
            const norm = normalizeFilePath(fp, normRepo);
            editedSet.add(norm);
            fileEditCounts[norm] = (fileEditCounts[norm] ?? 0) + 1;
            log.push(`[tool] ${toolCall.name} ${norm}`);
          } else {
            log.push(`[tool] ${toolCall.name}`);
          }
        }
      }
    }

    if (entry.isError === true || entry.is_error === true) {
      failedToolRuns++;
      reworkTokens += turnTokens;
      log.push(`[err] ${text.slice(0, 140) || 'Tool error'}`);
    }
  }

  if (!matchesRepo) return null;

  const pendingQuestion =
    lastTurnRole === 'model' && isQuestionText(lastModelText)
      ? lastModelText.slice(0, 280)
      : undefined;

  const updatedMs = Date.parse(updatedAt);
  const active = Number.isFinite(updatedMs) && Date.now() - updatedMs < 15 * 60 * 1000;

  return {
    id: convId,
    name: `agy-${convId.slice(0, 8)}`,
    tool: 'agy',
    active,
    editedFiles: [...editedSet],
    fileEditCounts,
    totalTokens,
    reworkTokens,
    failedToolRuns,
    pendingQuestion,
    recentUserAnswers: recentUserAnswers.slice(-10),
    ticket: ticket ?? 'GENERAL',
    summary: summary ?? (pendingQuestion ? pendingQuestion.slice(0, 80) : `Antigravity ${convId.slice(0, 8)}`),
    workType: inferWorkType(toolNames, Boolean(pendingQuestion)),
    progressPct: pendingQuestion ? 70 : active ? 50 : 100,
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
      const parsed = parseAntigravityTranscript(content, convId, repoPath);
      if (!parsed) continue;
      if (parsed.updatedAt === new Date(0).toISOString()) {
        parsed.updatedAt = info.mtime.toISOString();
      }
      const meta = metaMap.get(convId);
      if (meta) {
        if (meta.summary) parsed.summary = meta.summary;
        if (meta.updateTime && meta.updateTime > parsed.updatedAt) {
          parsed.updatedAt = meta.updateTime;
        }
        if (meta.runState === 'RUN_STATE_RUNNING') {
          parsed.active = true;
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
        summary: meta.summary ?? `Antigravity ${meta.id.slice(0, 8)}`,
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
