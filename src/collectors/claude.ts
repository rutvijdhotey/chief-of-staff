import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { GitWorktreeInfo, RawSession, TurnUsage } from '../types.js';
import {
  cleanChatBrief,
  clipAtSentence,
  extractHandoffGroupKey,
  extractTicket,
  inferWorkType,
  isQuestionText,
  normalizeFilePath,
} from './shared.js';

export function encodeClaudeProjectPath(repoPath: string): string {
  const normalized = repoPath.replace(/[/\\]+$/, '');
  return normalized.replace(/[^a-zA-Z0-9-]/g, '-');
}

export interface ParseClaudeMeta {
  worktreePath?: string;
  defaultBranch?: string;
}

export function parseClaudeJsonl(
  content: string,
  sessionId: string,
  filePath: string,
  repoPath?: string,
  meta?: ParseClaudeMeta,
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
  let customTitle: string | undefined;
  let branch: string | undefined = meta?.defaultBranch;
  let handoffGroupKey: string | undefined;
  let parentSessionId: string | undefined;
  let lastActivity: string | undefined;

  const editedSet = new Set<string>();
  const fileEditCounts: Record<string, number> = Object.create(null);
  const fileLastEditedAt: Record<string, number> = Object.create(null);
  const recentUserAnswers: string[] = [];
  const toolNames: string[] = [];
  const log: string[] = [];
  const turns: TurnUsage[] = [];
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

    let lineTsMs = 0;
    if (typeof entry.timestamp === 'string') {
      const parsedMs = Date.parse(entry.timestamp);
      if (Number.isFinite(parsedMs) && parsedMs > 0) {
        lineTsMs = parsedMs;
      }
      if (entry.timestamp > updatedAt) {
        updatedAt = entry.timestamp;
      }
    }

    const type = typeof entry.type === 'string' ? entry.type : '';
    if (typeof entry.gitBranch === 'string' && entry.gitBranch.trim()) {
      branch = entry.gitBranch.trim();
    }
    if (typeof entry.parentSessionId === 'string' && entry.parentSessionId.trim()) {
      parentSessionId = entry.parentSessionId.trim();
    }
    if (type === 'custom-title' || type === 'summary') {
      const candidate =
        typeof entry.customTitle === 'string'
          ? entry.customTitle
          : typeof entry.title === 'string'
            ? entry.title
            : typeof entry.summary === 'string'
              ? entry.summary
              : '';
      const cleanedTitle = cleanChatBrief(candidate, 100);
      if (cleanedTitle) {
        customTitle = cleanedTitle;
      }
    } else if (typeof entry.customTitle === 'string' && entry.customTitle.trim()) {
      const cleanedTitle = cleanChatBrief(entry.customTitle, 100);
      if (cleanedTitle) customTitle = cleanedTitle;
    }

    const message = (entry.message ?? {}) as Record<string, unknown>;
    const usage = (message.usage ?? {}) as Record<string, unknown>;

    const inputTokens =
      typeof usage.input_tokens === 'number' && Number.isFinite(usage.input_tokens) && usage.input_tokens > 0
        ? usage.input_tokens
        : 0;
    const outputTokens =
      typeof usage.output_tokens === 'number' && Number.isFinite(usage.output_tokens) && usage.output_tokens > 0
        ? usage.output_tokens
        : 0;
    const cacheReadTokens =
      typeof usage.cache_read_input_tokens === 'number' &&
      Number.isFinite(usage.cache_read_input_tokens) &&
      usage.cache_read_input_tokens > 0
        ? usage.cache_read_input_tokens
        : 0;
    const cacheWriteTokens =
      typeof usage.cache_creation_input_tokens === 'number' &&
      Number.isFinite(usage.cache_creation_input_tokens) &&
      usage.cache_creation_input_tokens > 0
        ? usage.cache_creation_input_tokens
        : 0;

    const turnTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;

    totalTokens += turnTokens;
    const isReworkTurn = consecutiveFailures > 0 && turnTokens > 0;
    if (isReworkTurn) {
      reworkTokens += turnTokens;
    }
    if (turnTokens > 0) {
      turns.push({
        timestampMs: lineTsMs > 0 ? lineTsMs : undefined,
        model: typeof message.model === 'string' && message.model.trim() ? message.model.trim() : undefined,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        rework: isReworkTurn,
      });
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
            if (lineTsMs > 0) {
              fileLastEditedAt[norm] = Math.max(fileLastEditedAt[norm] ?? 0, lineTsMs);
            }
            log.push(`[tool] ${block.name} ${norm}`);
            lastActivity = `${block.name} ${norm}`;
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
        const briefAct = clipAtSentence(cleanChatBrief(joined, Infinity), 280);
        if (briefAct) lastActivity = briefAct;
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
            if (!handoffGroupKey) {
              handoffGroupKey = extractHandoffGroupKey(text);
            }
            if (!summary) {
              const cleaned = cleanChatBrief(text, 100);
              if (cleaned) summary = cleaned;
            }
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
    fileLastEditedAt,
    totalTokens,
    reworkTokens,
    turns,
    failedToolRuns,
    pendingQuestion,
    recentUserAnswers: recentUserAnswers.slice(-10),
    ticket: ticket ?? 'GENERAL',
    summary:
      customTitle ||
      summary ||
      (pendingQuestion ? cleanChatBrief(pendingQuestion, 80) : undefined) ||
      (editedSet.size > 0 ? `Editing ${[...editedSet][0]}` : 'Claude session'),
    customTitle,
    branch,
    worktreePath: meta?.worktreePath,
    handoffGroupKey,
    parentSessionId,
    lastActivity,
    workType: inferWorkType(toolNames, Boolean(pendingQuestion)),
    progressPct: pendingQuestion ? 70 : active ? 50 : 100,
    log: log.slice(-20),
    parseWarnings,
    updatedAt,
    filePath,
  };
}

export interface CollectClaudeOptions {
  claudeProjectsDir?: string;
  claudeProjectsRoot?: string;
  worktrees?: GitWorktreeInfo[];
}

async function collectFromSingleClaudeDir(
  dir: string,
  repoPath: string,
  meta?: ParseClaudeMeta,
): Promise<RawSession[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const jsonlFiles = entries.filter((f) => f.endsWith('.jsonl'));
  const statted = (
    await Promise.all(
      jsonlFiles.map(async (file) => {
        const fullPath = join(dir, file);
        try {
          const info = await stat(fullPath);
          return { file, fullPath, mtimeMs: info.mtimeMs, mtimeIso: info.mtime.toISOString() };
        } catch {
          return null;
        }
      }),
    )
  ).filter((item): item is NonNullable<typeof item> => item !== null);

  statted.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
  const MAX_RECENT_FILES = 50;
  const MIN_FILES = 12;
  const selected = statted
    .filter((item, idx) => idx < MIN_FILES || item.mtimeMs >= cutoff24h)
    .slice(0, MAX_RECENT_FILES);

  const sessions: RawSession[] = [];

  for (const { file, fullPath, mtimeIso } of selected) {
    try {
      const content = await readFile(fullPath, 'utf8');
      const sessionId = basename(file, '.jsonl');
      const parsed = parseClaudeJsonl(content, sessionId, fullPath, repoPath, meta);
      if (parsed.updatedAt === new Date(0).toISOString()) {
        parsed.updatedAt = mtimeIso;
      }
      sessions.push(parsed);
    } catch {
      // Skip unreadable or vanished files cleanly
    }
  }

  return sessions;
}

export async function collectClaudeSessions(
  repoPath: string,
  claudeProjectsDirOrOpts?: string | CollectClaudeOptions,
): Promise<RawSession[]> {
  if (typeof claudeProjectsDirOrOpts === 'string') {
    const sessions = await collectFromSingleClaudeDir(claudeProjectsDirOrOpts, repoPath);
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  const opts = claudeProjectsDirOrOpts ?? {};
  if (opts.claudeProjectsDir) {
    const sessions = await collectFromSingleClaudeDir(opts.claudeProjectsDir, repoPath);
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  const projectsRoot = opts.claudeProjectsRoot ?? join(homedir(), '.claude', 'projects');
  const mainEncoded = encodeClaudeProjectPath(repoPath);
  const dirsToScan = new Map<string, ParseClaudeMeta>();
  dirsToScan.set(join(projectsRoot, mainEncoded), {});

  for (const wt of opts.worktrees ?? []) {
    const wtEncoded = encodeClaudeProjectPath(wt.path);
    const wtDir = join(projectsRoot, wtEncoded);
    dirsToScan.set(wtDir, {
      worktreePath: wt.isMain ? undefined : wt.path,
      defaultBranch: wt.branch && wt.branch !== 'unknown' ? wt.branch : undefined,
    });
  }

  // Bounded prefix scan for `.claude/worktrees/*` dirs under this repo modified within 24h
  const nestedWorktreePrefix = `${mainEncoded}--claude-worktrees-`;
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
  try {
    const rootEntries = await readdir(projectsRoot);
    for (const entry of rootEntries) {
      if (!entry.startsWith(nestedWorktreePrefix)) continue;
      const fullDir = join(projectsRoot, entry);
      if (dirsToScan.has(fullDir)) continue;
      const wtSlug = entry.slice(nestedWorktreePrefix.length);
      if (!wtSlug) continue;
      try {
        const dirInfo = await stat(fullDir);
        if (dirInfo.mtimeMs < cutoff24h) continue;
      } catch {
        continue;
      }
      dirsToScan.set(fullDir, {
        worktreePath: join(repoPath, '.claude', 'worktrees', wtSlug),
      });
    }
  } catch {
    // ~/.claude/projects unavailable
  }

  const nestedResults = await Promise.all(
    [...dirsToScan.entries()].map(([dir, meta]) => collectFromSingleClaudeDir(dir, repoPath, meta)),
  );

  const byId = new Map<string, RawSession>();
  for (const list of nestedResults) {
    for (const sess of list) {
      const existing = byId.get(sess.id);
      if (!existing || sess.updatedAt > existing.updatedAt) {
        byId.set(sess.id, sess);
      }
    }
  }

  return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
