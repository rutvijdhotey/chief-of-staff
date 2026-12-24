import { isAbsolute, relative } from 'node:path';
import type { WorkType } from '../types.js';

export function normalizeFilePath(filePath: string, repoPath?: string): string {
  if (!repoPath || !isAbsolute(filePath)) return filePath;
  const rel = relative(repoPath, filePath);
  return rel.startsWith('..') ? filePath : rel;
}

export function extractTicket(text: string): string | undefined {
  const match = text.match(/\b([A-Z]{1,6}-\d+|#\d+|T-\d+|D\d+)\b/);
  return match?.[1];
}

export function isQuestionText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const lines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? '';
  if (!lastLine) return false;

  // Reject markdown headings / bold section labels (e.g., "**What's in driftbook-brand?**")
  if (/^(?:#{1,6}\s|\*\*[^*]+\*\*:?$)/.test(lastLine)) return false;

  if (lastLine.endsWith('?')) {
    // Reject rhetorical inline heading questions followed by bullets/details on the same line
    if (/\*\*[^*]+\?\*\*/.test(lastLine) && !/\?\s*$/.test(lastLine.replace(/\*\*[^*]+\*\*/g, ''))) {
      return false;
    }
    return true;
  }

  return /\b(should (?:i|we)|would you like|do you want(?: me to)?|please confirm|which option|ready to proceed|want me to)\b/i.test(
    lastLine,
  );
}

export function isEditTool(toolName: string): boolean {
  return /edit|write|replace/i.test(toolName);
}

const BOILERPLATE_BRIEF_RE =
  /^(?:linked sessions now\b|top\s*=\s*local_[a-f0-9-]+|parent\s*=\s*local_[a-f0-9-]+|---+|\*{3,}|\/[a-z0-9_:-]+(?:\s|$))/i;

export function extractHandoffGroupKey(text: string): string | undefined {
  const raw = String(text ?? '');
  const topMatch = raw.match(/\btop\s*=\s*(local_[a-zA-Z0-9_-]+|[a-f0-9]{8,}(?:-[a-f0-9]+)*)/i);
  if (topMatch?.[1]) {
    return `handoff:${topMatch[1].toLowerCase()}`;
  }
  return undefined;
}

export function cleanChatBrief(text: string, maxLen = 100): string {
  const withoutTags = String(text ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r/g, '');
  const lines = withoutTags
    .split('\n')
    .map((l) => l.trim().replace(/^[#*\-\s]+/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0);
  const meaningful = lines.find((l) => !BOILERPLATE_BRIEF_RE.test(l));
  if (!meaningful) return '';
  return meaningful.slice(0, maxLen).trim();
}

/**
 * Shortens text to at most `maxLen` characters, ending on a whole sentence where one
 * fits, else on a whole word followed by an ellipsis.
 */
export function clipAtSentence(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  // One extra character so a sentence that ends exactly at the limit still counts.
  const head = text.slice(0, maxLen + 1);
  let end = 0;
  // A lowercase letter after the stop means an abbreviation ("e.g. this"), not a sentence end.
  for (const m of head.matchAll(/[.!?]["'”’)`]*(?=\s)/g)) {
    const stop = m.index + m[0].length;
    if (!/^\s+[a-z]/.test(text.slice(stop, stop + 8))) end = stop;
  }
  if (end > 0) return text.slice(0, end);
  const words = text.slice(0, maxLen - 1);
  const lastSpace = words.lastIndexOf(' ');
  return `${(lastSpace > 0 ? words.slice(0, lastSpace) : words).trimEnd()}…`;
}

export function inferWorkType(toolNames: string[], hasPendingQuestion: boolean): WorkType {
  if (hasPendingQuestion) return 'Blocked';
  const last = toolNames[toolNames.length - 1]?.toLowerCase() ?? '';
  if (last.includes('bash') || last.includes('command') || last.includes('test')) return 'Testing';
  if (isEditTool(last)) return 'Coding';
  if (
    last.includes('read') ||
    last.includes('grep') ||
    last.includes('glob') ||
    last.includes('find')
  ) {
    return 'Reviewing';
  }
  return 'Planning';
}
