import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, isAbsolute } from 'node:path';
import type { RawSession, WorkType } from '../types.js';

export function encodeClaudeProjectPath(repoPath: string): string {
  const normalized = repoPath.replace(/[/\\]+$/, '');
  return normalized.replace(/[/\\]/g, '-');
}

function normalizeFilePath(filePath: string, repoPath?: string): string {
  if (!repoPath || !isAbsolute(filePath)) return filePath;
  const rel = relative(repoPath, filePath);
  return rel.startsWith('..') ? filePath : rel;
}

function extractTicket(text: string): string | undefined {
  const match = text.match(/\b([A-Z]{1,6}-\d+|#\d+|T-\d+|D\d+)\b/);
  return match?.[1];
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

function inferWorkType(toolNames: string[], hasPendingQuestion: boolean): WorkType {
  if (hasPendingQuestion) return 'Blocked';
  const last = toolNames[toolNames.length - 1]?.toLowerCase() ?? '';
  if (last.includes('bash') || last.includes('test')) return 'Testing';
  if (last.includes('edit') || last.includes('write')) return 'Coding';
  if (last.includes('read') || last.includes('grep') || last.includes('glob')) return 'Reviewing';
  return 'Planning';
}

export function parseClaudeJsonl(
  content: string,
  sessionId: string,
  filePath: string,
  repoPath?: string,
): RawSession {
  const lines = content.split('\n');
  let totalTokens = 0;
  let reworkTokens = 0;
  let failedToolRuns = 0;
  let parseWarnings = 0;
  let updatedAt = new Date(0).toISOString();
  let lastTurnRole: 'user' | 'assistant' | null = null;
  let lastAssistantText = '';
  let ticket: string | undefined;
  let summary: string | undefined;

  const editedSet = new Set<string>();
  const fileEditCounts: Record<string, number> = {};
  const recentUserAnswers: string[] = [];
  const toolNames: string[] = [];
  const log: string[] = [];
  let consecutiveFailures = 0;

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

    if (typeof entry.timestamp === 'string' && entry.timestamp > updatedAt) {
      updatedAt = entry.timestamp;
    }

    const type = typeof entry.type === 'string' ? entry.type : '';
    const message = (entry.message ?? {}) as Record<string, unknown>;
    const usage = (message.usage ?? {}) as Record<string, unknown>;

    const turnTokens =
      (typeof usage.input_tokens === 'number' ? usage.input_tokens : 0) +
      (typeof usage.output_tokens === 'number' ? usage.output_tokens : 0) +
      (typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0) +
      (typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0);

    totalTokens += turnTokens;
    if (consecutiveFailures > 0 && turnTokens > 0) {
      reworkTokens += turnTokens;
    }

    const contentBlocks = Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>)
      : typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : [];

    if (type === 'assistant') {
      let assistantTextParts: string[] = [];
      for (const block of contentBlocks) {
        if (block.type === 'tool_use' && typeof block.name === 'string') {
          toolNames.push(block.name);
          const input = (block.input ?? {}) as Record<string, unknown>;
          const fp =
            typeof input.file_path === 'string'
              ? input.file_path
              : typeof input.path === 'string'
                ? input.path
                : undefined;
          if (fp && /^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(block.name)) {
            const norm = normalizeFilePath(fp, repoPath);
            editedSet.add(norm);
            fileEditCounts[norm] = (fileEditCounts[norm] ?? 0) + 1;
            log.push(`[tool] ${block.name} ${norm}`);
          } else {
            log.push(`[tool] ${block.name}`);
          }
        } else if (block.type === 'text' && typeof block.text === 'string') {
          assistantTextParts.push(block.text.trim());
        }
      }
      if (assistantTextParts.length > 0) {
        const joined = assistantTextParts.join(' ').trim();
        lastAssistantText = joined;
        lastTurnRole = 'assistant';
        if (!ticket) ticket = extractTicket(joined);
        log.push(`[claude] ${joined.slice(0, 180)}`);
      }
    } else if (type === 'user') {
      let hasUserText = false;
      for (const block of contentBlocks) {
        if (block.type === 'tool_result') {
          if (block.is_error === true) {
            failedToolRuns++;
            consecutiveFailures++;
            const errStr = typeof block.content === 'string' ? block.content.slice(0, 140) : 'Tool error';
            log.push(`[err] ${errStr}`);
          } else {
            consecutiveFailures = 0;
          }
        } else if (block.type === 'text' && typeof block.text === 'string') {
          const text = block.text.trim();
          if (text) {
            hasUserText = true;
            recentUserAnswers.push(text.slice(0, 300));
            if (!summary) summary = text.slice(0, 100);
            if (!ticket) ticket = extractTicket(text);
            log.push(`[user] ${text.slice(0, 180)}`);
          }
        }
      }
      if (hasUserText) {
        lastTurnRole = 'user';
      }
    }
  }

  const pendingQuestion =
    lastTurnRole === 'assistant' && isQuestionText(lastAssistantText)
      ? lastAssistantText.slice(0, 280)
      : undefined;

  const updatedMs = Date.parse(updatedAt);
  const active = Number.isFinite(updatedMs) && Date.now() - updatedMs < 15 * 60 * 1000;

  return {
    id: sessionId,
    name: `claude-${sessionId.slice(0, 8)}`,
    tool: 'claude',
    active,
    editedFiles: [...editedSet],
    fileEditCounts,
    totalTokens,
    reworkTokens,
    failedToolRuns,
    pendingQuestion,
    recentUserAnswers: recentUserAnswers.slice(-10),
    ticket: ticket ?? 'GENERAL',
    summary: summary ?? (pendingQuestion ? pendingQuestion.slice(0, 80) : `Claude session ${sessionId.slice(0, 8)}`),
    workType: inferWorkType(toolNames, Boolean(pendingQuestion)),
    progressPct: pendingQuestion ? 70 : active ? 50 : 100,
    log: log.slice(-20),
    parseWarnings,
    updatedAt,
    filePath,
  };
}

export async function collectClaudeSessions(
  repoPath: string,
  claudeProjectsDir?: string,
): Promise<RawSession[]> {
  const dir =
    claudeProjectsDir ??
    join(homedir(), '.claude', 'projects', encodeClaudeProjectPath(repoPath));

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const jsonlFiles = entries.filter((f) => f.endsWith('.jsonl'));
  const sessions: RawSession[] = [];

  for (const file of jsonlFiles) {
    const fullPath = join(dir, file);
    try {
      const [content, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
      const sessionId = basename(file, '.jsonl');
      const parsed = parseClaudeJsonl(content, sessionId, fullPath, repoPath);
      if (parsed.updatedAt === new Date(0).toISOString()) {
        parsed.updatedAt = info.mtime.toISOString();
      }
      sessions.push(parsed);
    } catch {
      // Skip unreadable or vanished files cleanly
    }
  }

  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
