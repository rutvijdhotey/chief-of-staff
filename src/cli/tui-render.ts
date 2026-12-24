import type { ProjectSnapshot, ToolKind, WorkstreamLane } from '../types.js';
import { getAlertFingerprint } from '../engine/dedup.js';

export type HarnessFilter = 'all' | 'claude' | 'agy';

export type SelectableItem =
  | { kind: 'alert'; id: string; fingerprint: string; label: string }
  | {
      kind: 'needsMe';
      id: string;
      tool: ToolKind;
      sessionId: string;
      deepLink?: string;
      label: string;
    }
  | {
      kind: 'lane';
      id: string;
      tool: ToolKind;
      sessionId: string;
      deepLink?: string;
      worktreePath?: string;
      label: string;
    }
  | {
      kind: 'agent';
      id: string;
      tool: ToolKind;
      sessionId: string;
      deepLink?: string;
      label: string;
    };

export interface TuiRenderOptions {
  width: number;
  height: number;
  projects?: string[];
  activeProjectIndex?: number;
  connectionState?: 'live' | 'reconnecting' | 'snapshot';
  lastError?: string;
  statusMessage?: string;
  noColor?: boolean;
  hyperlinks?: boolean;
  selectedIndex?: number;
  expandedLaneId?: string;
  harnessFilter?: HarnessFilter;
  featureFilter?: string;
  showWorkflow?: boolean;
}

const SAFE_CONVERSATION_LINK_RE = /^conversation:\/\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function filterSnapshotView(
  snap: ProjectSnapshot,
  opts: { harnessFilter?: HarnessFilter; featureFilter?: string } = {},
): ProjectSnapshot {
  const harness = opts.harnessFilter ?? 'all';
  const feature = opts.featureFilter?.trim().toLowerCase() || '';

  const matchesFeature = (text: string): boolean => !feature || text.toLowerCase().includes(feature);

  const needsMe = snap.needsMe.filter((nm) => {
    if (harness !== 'all' && nm.tool !== harness) return false;
    if (!feature) return true;
    return (
      matchesFeature(nm.title) ||
      matchesFeature(nm.sessionSummary ?? '') ||
      matchesFeature(nm.ticket)
    );
  });

  const agents = snap.agents.filter((ag) => {
    if (harness !== 'all' && ag.tool !== harness) return false;
    if (!feature) return true;
    return (
      matchesFeature(ag.summary) ||
      matchesFeature(ag.ticket) ||
      matchesFeature(ag.file)
    );
  });

  const matchesLane = (lane: WorkstreamLane): boolean => {
    if (harness !== 'all' && lane.tool !== harness) return false;
    if (!feature) return true;
    return (
      matchesFeature(lane.name) ||
      matchesFeature(lane.branch ?? '') ||
      matchesFeature(lane.tip.summary) ||
      matchesFeature(lane.tip.ticket) ||
      matchesFeature(lane.tip.file)
    );
  };
  const lanes = snap.lanes?.filter(matchesLane);
  const finishedLanes = snap.finishedLanes?.filter(matchesLane);
  const parkedLanes = snap.parkedLanes?.filter(matchesLane);

  const standaloneAgents = snap.standaloneAgents?.filter((ag) => {
    if (harness !== 'all' && ag.tool !== harness) return false;
    if (!feature) return true;
    return (
      matchesFeature(ag.summary) ||
      matchesFeature(ag.ticket) ||
      matchesFeature(ag.file)
    );
  });

  const alerts = feature
    ? snap.alerts.filter((a) => matchesFeature(`${a.title} ${a.detail} ${a.id}`))
    : snap.alerts;

  const phases = feature
    ? snap.progress.phases.filter(
        (ph) => matchesFeature(ph.name) || matchesFeature(ph.folder ?? ''),
      )
    : snap.progress.phases;

  const workflowProgress = snap.progress.workflowProgress
    ? {
        ...snap.progress.workflowProgress,
        phases: feature
          ? snap.progress.workflowProgress.phases.filter(
              (ph) => matchesFeature(ph.name) || matchesFeature(ph.folder ?? ''),
            )
          : snap.progress.workflowProgress.phases,
      }
    : undefined;

  return {
    ...snap,
    needsMe,
    agents,
    lanes,
    finishedLanes,
    parkedLanes,
    standaloneAgents,
    alerts,
    progress: {
      ...snap.progress,
      phases,
      workflowProgress,
    },
  };
}

export function buildSelectableItems(snap: ProjectSnapshot): SelectableItem[] {
  const items: SelectableItem[] = [];
  for (const a of snap.alerts.slice(0, 4)) {
    items.push({
      kind: 'alert',
      id: a.id,
      fingerprint: getAlertFingerprint(a),
      label: sanitizeTerminalText(a.title),
    });
  }
  for (const nm of snap.needsMe.slice(0, 5)) {
    items.push({
      kind: 'needsMe',
      id: nm.id,
      tool: nm.tool,
      sessionId: nm.sessionId,
      deepLink: nm.deepLink,
      label: sanitizeTerminalText(nm.sessionSummary || nm.title),
    });
  }
  if (snap.lanes && snap.lanes.length > 0) {
    for (const lane of snap.lanes.slice(0, 8)) {
      items.push({
        kind: 'lane',
        id: lane.id,
        tool: lane.tool,
        sessionId: lane.tip.id,
        deepLink: lane.tip.deepLink,
        worktreePath: lane.worktreePath,
        label: sanitizeTerminalText(`${lane.name}: ${lane.tip.summary}`),
      });
    }
  } else {
    for (const ag of snap.agents.slice(0, 6)) {
      items.push({
        kind: 'agent',
        id: ag.id,
        tool: ag.tool,
        sessionId: ag.id,
        deepLink: ag.deepLink,
        label: sanitizeTerminalText(ag.summary),
      });
    }
  }
  return items;
}

// Matches CSI (\x1b[...) and OSC (\x1b]...BEL or \x1b]...\x1b\\) sequences
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_PATTERN = /[\x00-\x1f\x7f-\x9f]+/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

export function sanitizeTerminalText(text: string): string {
  return stripAnsi(String(text ?? ''))
    .replace(CONTROL_CHARS_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function osc8Link(url: string | undefined, label: string, enabled: boolean): string {
  const safeLabel = sanitizeTerminalText(label);
  if (!enabled || !url) return safeLabel;
  // Reject any control chars or whitespace in URL before parsing
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f-\x9f\s]/.test(url)) return safeLabel;
  if (SAFE_CONVERSATION_LINK_RE.test(url)) {
    return `\x1b]8;;${url}\x07${safeLabel}\x1b]8;;\x07`;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return safeLabel;
    }
    return `\x1b]8;;${parsed.toString()}\x07${safeLabel}\x1b]8;;\x07`;
  } catch {
    return safeLabel;
  }
}

interface Palette {
  bold: (s: string) => string;
  dim: (s: string) => string;
  cyan: (s: string) => string;
  green: (s: string) => string;
  amber: (s: string) => string;
  red: (s: string) => string;
  magenta: (s: string) => string;
}

function makePalette(noColor: boolean): Palette {
  const wrap = (code: string) => (s: string) => (noColor ? s : `\x1b[${code}m${s}\x1b[0m`);
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    cyan: wrap('36'),
    green: wrap('32'),
    amber: wrap('33'),
    red: wrap('31'),
    magenta: wrap('35'),
  };
}

/**
 * Zero-dependency terminal display width for a single Unicode code point.
 * Handles combining marks (0), ASCII/Latin/box-drawing (1), and CJK/Fullwidth/Emoji (2).
 */
export function charDisplayWidth(cp: number): number {
  if (cp === 0) return 0;
  // Combining marks & variation selectors & ZWJ
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200d
  ) {
    return 0;
  }
  // Wide CJK, Hangul, Fullwidth forms, and common emoji blocks
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x231a && cp <= 0x231b) ||
      (cp >= 0x23e9 && cp <= 0x23f3) ||
      (cp >= 0x25fd && cp <= 0x25fe) ||
      (cp >= 0x2614 && cp <= 0x2615) ||
      (cp >= 0x2648 && cp <= 0x2653) ||
      cp === 0x267f ||
      cp === 0x2693 ||
      cp === 0x26a1 ||
      (cp >= 0x26aa && cp <= 0x26ab) ||
      (cp >= 0x26bd && cp <= 0x26be) ||
      (cp >= 0x26c4 && cp <= 0x26c5) ||
      cp === 0x26ce ||
      cp === 0x26d4 ||
      cp === 0x26ea ||
      (cp >= 0x26f2 && cp <= 0x26f3) ||
      cp === 0x26f5 ||
      cp === 0x26fa ||
      cp === 0x26fd ||
      cp === 0x2705 ||
      (cp >= 0x270a && cp <= 0x270b) ||
      cp === 0x2728 ||
      cp === 0x274c ||
      cp === 0x274e ||
      (cp >= 0x2753 && cp <= 0x2755) ||
      cp === 0x2757 ||
      (cp >= 0x2795 && cp <= 0x2797) ||
      cp === 0x27b0 ||
      cp === 0x27bf ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

export function visibleLength(text: string): number {
  const plain = stripAnsi(text);
  let width = 0;
  for (let i = 0; i < plain.length; ) {
    const cp = plain.codePointAt(i) ?? 0;
    width += charDisplayWidth(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return width;
}

/**
 * Truncates a string (which may contain ANSI SGR & OSC 8 escapes) to at most `maxCols`
 * visible terminal columns without splitting UTF-16 surrogate pairs or leaking open
 * ANSI/OSC 8 sequences.
 */
function truncateAnsi(text: string, maxCols: number): string {
  if (maxCols <= 0) return '';
  if (visibleLength(text) <= maxCols) return text;

  const limit = maxCols > 1 ? maxCols - 1 : maxCols;
  let out = '';
  let vis = 0;
  let i = 0;
  let hasSgr = false;
  let openOsc8 = false;

  while (i < text.length) {
    if (text[i] === '\x1b') {
      ANSI_PATTERN.lastIndex = i;
      const match = ANSI_PATTERN.exec(text);
      if (match && match.index === i) {
        const seq = match[0];
        if (seq.startsWith('\x1b]8;;')) {
          openOsc8 = seq !== '\x1b]8;;\x07' && seq !== '\x1b]8;;\x1b\\';
        } else if (seq.startsWith('\x1b[')) {
          hasSgr = seq !== '\x1b[0m';
        }
        out += seq;
        i += seq.length;
        continue;
      }
    }
    const cp = text.codePointAt(i) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    const cw = charDisplayWidth(cp);
    if (vis + cw > limit) break;
    out += text.slice(i, i + step);
    vis += cw;
    i += step;
  }

  if (openOsc8) out += '\x1b]8;;\x07';
  if (maxCols > 1) out += '…';
  if (hasSgr) out += '\x1b[0m';
  return out;
}

function padRightAnsi(text: string, width: number): string {
  const clamped = truncateAnsi(text, width);
  const pad = Math.max(0, width - visibleLength(clamped));
  return clamped + ' '.repeat(pad);
}

function renderProgressBar(pct: number, barWidth: number, p: Palette): string {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((clamped / 100) * barWidth);
  const empty = Math.max(0, barWidth - filled);
  return p.green('█'.repeat(filled)) + p.dim('░'.repeat(empty));
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return sanitizeTerminalText(iso).slice(0, 8);
  return d.toTimeString().slice(0, 8);
}

function sectionHeader(title: string, width: number, p: Palette): string {
  const clean = ` ${title} `;
  const rem = Math.max(0, width - clean.length - 1);
  return p.bold(p.cyan('─' + clean)) + p.dim('─'.repeat(rem));
}

function renderPhaseRow(
  ph: ProjectSnapshot['progress']['phases'][number],
  p: Palette,
  indent = ' ',
): string[] {
  const out: string[] = [];
  const safeName = sanitizeTerminalText(ph.name);
  const hasBlocked = /[1-9]\d*\s+blocked/.test(ph.state ?? '');
  const glyph =
    ph.pct === 100
      ? p.green('✓')
      : hasBlocked
        ? p.red('✗')
        : ph.current
          ? p.amber('◐')
          : p.dim('○');
  const count = p.dim(`${ph.done}/${ph.total}`);
  const stateTag =
    ph.state && ph.state !== 'done'
      ? ` ${hasBlocked ? p.amber(sanitizeTerminalText(ph.state)) : p.cyan(sanitizeTerminalText(ph.state))}`
      : '';
  out.push(`${indent}${glyph} ${safeName} ${count}${stateTag}`);
  if (ph.sourceBranch) {
    out.push(p.dim(`${indent}  ↳ ${sanitizeTerminalText(ph.sourceBranch)}`));
  }
  return out;
}

function renderPulseLines(
  snap: ProjectSnapshot,
  width: number,
  p: Palette,
  showWorkflow = false,
  compactCapacity = false,
): string[] {
  const lines: string[] = [];

  // Progress (Main roadmap plans; workflow/side plans shown separately behind [w] toggle)
  lines.push(sectionHeader('PROGRESS', width, p));
  const barWidth = Math.max(4, Math.min(16, width - 22));
  const bar = renderProgressBar(snap.progress.overallPct, barWidth, p);
  lines.push(
    ` ${bar} ${p.bold(`${snap.progress.overallPct}%`)} (${snap.progress.ticketsDone}/${snap.progress.ticketsTotal})`,
  );
  if (snap.progress.phases.length > 0 && snap.progress.phases.some((ph) => ph.state || ph.tickets)) {
    const orderedPhases = [
      ...snap.progress.phases.filter((ph) => ph.pct < 100),
      ...snap.progress.phases.filter((ph) => ph.pct >= 100),
    ];
    for (const ph of orderedPhases.slice(0, 6)) {
      lines.push(...renderPhaseRow(ph, p));
    }
  }
  if (snap.progress.workflowProgress) {
    const wf = snap.progress.workflowProgress;
    const summaryParts: string[] = [];
    if (wf.blockedPlans > 0 && wf.activePlans > 0) {
      summaryParts.push(p.amber(`${wf.blockedPlans} blk`));
      summaryParts.push(p.cyan(`${wf.activePlans} act`));
    } else if (wf.blockedPlans > 0) {
      summaryParts.push(p.amber(`${wf.blockedPlans} blocked`));
    } else if (wf.activePlans > 0) {
      summaryParts.push(p.cyan(`${wf.activePlans} active`));
    }
    const detail = summaryParts.length > 0 ? ` (${summaryParts.join(', ')})` : '';
    const caret = showWorkflow ? '▾' : '▸';
    lines.push(
      ` ${p.dim(`${caret} Side ${wf.ticketsDone}/${wf.ticketsTotal}`)}${detail} ${p.dim('[w]')}`,
    );
    if (showWorkflow) {
      const orderedWf = [
        ...wf.phases.filter((ph) => ph.pct < 100),
        ...wf.phases.filter((ph) => ph.pct >= 100),
      ];
      for (const ph of orderedWf.slice(0, 6)) {
        lines.push(...renderPhaseRow(ph, p, '   '));
      }
    }
  }
  lines.push(p.dim(` src: ${sanitizeTerminalText(snap.progress.sourceOfTruth)}`));
  if (snap.progress.paceEta) {
    lines.push(p.dim(` eta: ${sanitizeTerminalText(snap.progress.paceEta)}`));
  }
  lines.push('');

  // Capacity & Limits
  if (snap.capacity) {
    const cl = snap.capacity.claude;
    const ag = snap.capacity.agy;
    if (compactCapacity) {
      lines.push(sectionHeader('CAPACITY', width, p));
      const cl5 = cl.session5h.usedPct !== undefined ? `${cl.session5h.usedPct}%` : sanitizeTerminalText(cl.session5h.label);
      const cl7 = cl.weekly7d.usedPct !== undefined ? `${cl.weekly7d.usedPct}%` : sanitizeTerminalText(cl.weekly7d.label);
      const ag5 = ag.session5h.usedPct !== undefined ? `${ag.session5h.usedPct}%` : sanitizeTerminalText(ag.session5h.label);
      const ag7 = ag.weekly7d.usedPct !== undefined ? `${ag.weekly7d.usedPct}%` : sanitizeTerminalText(ag.weekly7d.label);
      lines.push(` ${p.magenta('CLD')} 5h ${cl5} · 7d ${cl7} | ${p.cyan('AGY')} 5h ${ag5} · 7d ${ag7}`);
      lines.push('');
    } else {
      lines.push(sectionHeader('CAPACITY & LIMITS', width, p));
      const fmtWin = (
        prefix: string,
        w: NonNullable<ProjectSnapshot['capacity']>['claude']['session5h'],
      ): string => {
        if (w.usedPct !== undefined) {
          const pctStr = `${w.usedPct}%`;
          const coloredPct =
            w.usedPct >= 90 ? p.red(pctStr) : w.usedPct >= 75 ? p.amber(pctStr) : p.bold(pctStr);
          const resetPart = w.resetLabel ? p.dim(` (${sanitizeTerminalText(w.resetLabel)})`) : '';
          const leftPart = w.remainingPct !== undefined ? p.dim(` ${w.remainingPct}% left`) : '';
          return ` ${prefix}: ${coloredPct}${leftPart}${resetPart}`;
        }
        return ` ${prefix}: ${p.dim(sanitizeTerminalText(w.label))}`;
      };
      lines.push(p.magenta(' Claude'));
      lines.push(fmtWin(' 5h', cl.session5h));
      lines.push(fmtWin(' 7d', cl.weekly7d));
      lines.push(p.cyan(' Antigravity'));
      lines.push(fmtWin(' 5h', ag.session5h));
      lines.push(fmtWin(' 7d', ag.weekly7d));
      lines.push('');
    }
  }

  // Burn & Rework
  lines.push(sectionHeader('BURN & REWORK', width, p));
  lines.push(
    ` 24h: ${p.bold(sanitizeTerminalText(snap.telemetry.spend24h))} ${p.dim(`(${sanitizeTerminalText(snap.telemetry.tokens24h)} tok)`)}`,
  );
  lines.push(
    ` Eff: ${p.green(`${snap.telemetry.efficiencyPct}%`)} · Rework: ${
      snap.telemetry.reworkPct >= 25
        ? p.red(`${snap.telemetry.reworkPct}%`)
        : p.amber(`${snap.telemetry.reworkPct}%`)
    }`,
  );
  lines.push(
    p.dim(` $/PR: ${sanitizeTerminalText(snap.telemetry.costPerPr)}`),
  );

  return lines.map((l) => padRightAnsi(l, width));
}

function isRawSessionHash(label: string): boolean {
  return /^(?:agy|claude)-[a-f0-9]{6,}$/i.test(label.trim());
}

function splitByDisplayCols(text: string, maxCols: number): [string, string] {
  let vis = 0;
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    const cw = charDisplayWidth(cp);
    if (vis + cw > maxCols) {
      if (i === 0) {
        i += step;
      }
      break;
    }
    vis += cw;
    i += step;
  }
  return [text.slice(0, i), text.slice(i).trim()];
}

/** Wraps text at word boundaries, splitting only words wider than a whole line. */
function wrapText(text: string, maxCols: number): string[] {
  const cols = Math.max(1, maxCols);
  const lines: string[] = [];
  let line = '';
  for (const word of sanitizeTerminalText(text).split(' ')) {
    const candidate = line ? `${line} ${word}` : word;
    if (visibleLength(candidate) <= cols) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    while (visibleLength(line) > cols) {
      const [head, rest] = splitByDisplayCols(line, cols);
      lines.push(head);
      line = rest;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function renderMainLines(
  snap: ProjectSnapshot,
  width: number,
  p: Palette,
  hyperlinks: boolean,
  selectedIndex?: number,
  expandedLaneId?: string,
): string[] {
  const lines: string[] = [];
  let rowIdx = 0;
  const cursorPrefix = (isSelected: boolean): string =>
    isSelected ? p.bold(p.cyan('▸ ')) : '  ';

  // Alerts (only when present)
  if (snap.alerts.length > 0) {
    lines.push(sectionHeader(`ALERTS (${snap.alerts.length})`, width, p));
    for (const a of snap.alerts.slice(0, 4)) {
      const isSelected = selectedIndex === rowIdx;
      rowIdx++;
      const safeKind = sanitizeTerminalText(a.kind).toUpperCase();
      const badge = a.severity === 'red' ? p.red(`[${safeKind}]`) : p.amber(`[${safeKind}]`);
      lines.push(
        `${cursorPrefix(isSelected)}${badge} ${sanitizeTerminalText(a.title)} ${p.dim(`— ${sanitizeTerminalText(a.detail)}`)}`,
      );
    }
    lines.push('');
  }

  // Needs Me
  const autoNote =
    snap.autoResolved.length > 0 ? ` · ${snap.autoResolved.length} auto-resolved` : '';
  lines.push(sectionHeader(`NEEDS ME (${snap.needsMe.length}${autoNote})`, width, p));
  if (snap.needsMe.length === 0) {
    lines.push(p.green(' ✓ All clear — nothing waiting on you'));
  } else {
    for (const item of snap.needsMe.slice(0, 5)) {
      const isSelected = selectedIndex === rowIdx;
      rowIdx++;
      const toolTag = item.tool === 'claude' ? p.magenta('CLAUDE') : p.cyan('AGY');
      const safeKind = sanitizeTerminalText(item.kind);
      const kindTag =
        item.kind === 'Permission' || item.kind === 'Thrash Escalation'
          ? p.red(safeKind)
          : p.amber(safeKind);
      const age = p.dim(sanitizeTerminalText(item.age));
      const cleanSummary = sanitizeTerminalText(item.sessionSummary ?? '');
      const cleanName = sanitizeTerminalText(item.sessionName ?? '');
      const rawBrief =
        cleanSummary && !isRawSessionHash(cleanSummary)
          ? cleanSummary
          : cleanName && !isRawSessionHash(cleanName)
            ? cleanName
            : item.tool === 'claude'
              ? 'Claude chat'
              : 'Antigravity chat';
      const convBrief = rawBrief.slice(0, 42);
      const linkedBrief = osc8Link(item.deepLink, convBrief, hyperlinks);
      lines.push(
        `${cursorPrefix(isSelected)}[${toolTag}] ${kindTag} ${p.bold(linkedBrief)} ${age} — ${sanitizeTerminalText(item.title)}`,
      );
    }
  }
  lines.push('');

  // Parallel Lanes (Variant A: Vertical Road Lanes) when lanes exist; fallback to Active Agents
  if (snap.lanes && snap.lanes.length > 0) {
    const visibleLanes = snap.lanes.slice(0, 8);
    const liveCount = visibleLanes.filter((l) => l.status === 'live').length;
    lines.push(
      sectionHeader(
        `PARALLEL LANES (${visibleLanes.length} workstream${visibleLanes.length === 1 ? '' : 's'} · ${liveCount} live)`,
        width,
        p,
      ),
    );

    const maxCols = width >= 112 ? 4 : width >= 82 ? 3 : width >= 54 ? 2 : 1;
    const cols = Math.min(maxCols, visibleLanes.length);
    const divider = ` ${p.dim('┆')} `;
    const dividerWidth = 3;
    const colWidth = Math.max(18, Math.floor((width - (cols - 1) * dividerWidth) / cols));

    for (let rowStart = 0; rowStart < visibleLanes.length; rowStart += cols) {
      const rowLanes = visibleLanes.slice(rowStart, rowStart + cols);
      const colBlocks: string[][] = [];
      let expandedInRow: NonNullable<ProjectSnapshot['lanes']>[number] | undefined;

      for (let c = 0; c < rowLanes.length; c++) {
        const lane = rowLanes[c];
        const laneNum = rowStart + c + 1;
        const isSelected = selectedIndex === rowIdx;
        rowIdx++;
        if (expandedLaneId && lane.id === expandedLaneId) {
          expandedInRow = lane;
        }

        const statusGlyph =
          lane.status === 'live'
            ? p.green('●')
            : lane.status === 'waiting'
              ? p.amber('◐')
              : p.cyan('○');
        const statusText =
          lane.status === 'live'
            ? p.green(sanitizeTerminalText(lane.statusLabel))
            : lane.status === 'waiting'
              ? p.amber(sanitizeTerminalText(lane.statusLabel))
              : p.dim(sanitizeTerminalText(lane.statusLabel));
        const ctxPlain = lane.tip.contextPct !== undefined ? ` ctx ${lane.tip.contextPct}%` : '';
        const ctxColored =
          lane.tip.contextPct === undefined
            ? ''
            : lane.tip.contextPct >= 85
              ? p.red(ctxPlain)
              : lane.tip.contextPct >= 70
                ? p.amber(ctxPlain)
                : p.dim(ctxPlain);
        const costPart = lane.totalCostLabel ? p.dim(` ${sanitizeTerminalText(lane.totalCostLabel)}`) : '';
        const safeName = sanitizeTerminalText(lane.name);
        const headerPrefix = isSelected ? p.bold(p.cyan('▸')) : ' ';
        const nameLines = wrapText(`L${laneNum} · ${safeName}`, colWidth - 3).map(
          (l, i) => `${i === 0 ? `${headerPrefix}${statusGlyph}` : '  '} ${p.bold(l)}`,
        );
        const statusLine = `  ${statusText}${ctxColored}${costPart}`;

        const body = (text: string, style: (s: string) => string): string[] =>
          wrapText(text, colWidth - 2).map((l) => `  ${style(l)}`);
        const titleLines = body(lane.tip.summary, (l) => {
          const linked = osc8Link(lane.tip.deepLink, l, hyperlinks);
          return isSelected ? p.bold(linked) : linked;
        });
        const activityLines = lane.reason ? body(lane.reason, p.amber) : body(lane.activity, p.dim);
        const fileLines = body(lane.tip.file || '—', p.dim);
        const chainWord = lane.handoffCount === 1 ? 'chat' : 'handoffs';
        const chainLine = `  ${p.dim(`↳ ${lane.handoffCount} ${chainWord} · ${sanitizeTerminalText(lane.age)}`)}`;

        colBlocks.push(
          [...nameLines, statusLine, ...titleLines, ...activityLines, ...fileLines, chainLine].map(
            (l) => padRightAnsi(l, colWidth),
          ),
        );
      }

      const rowHeight = Math.max(...colBlocks.map((b) => b.length));
      for (let lineIdx = 0; lineIdx < rowHeight; lineIdx++) {
        lines.push(colBlocks.map((b) => b[lineIdx] ?? ' '.repeat(colWidth)).join(divider));
      }

      if (expandedInRow) {
        lines.push(
          p.cyan(`  ↳ Trail (${sanitizeTerminalText(expandedInRow.name)} · ${expandedInRow.handoffCount} chats):`),
        );
        const trailItems = expandedInRow.trail.slice(-6);
        for (let ti = 0; ti < trailItems.length; ti++) {
          const item = trailItems[ti];
          const isTip = ti === trailItems.length - 1;
          const bullet = isTip ? p.green('●') : p.dim('✓');
          const cost = item.costLabel ? p.dim(` (${sanitizeTerminalText(item.costLabel)})`) : '';
          const age = p.dim(` · ${sanitizeTerminalText(item.age)}`);
          const title = sanitizeTerminalText(item.title);
          lines.push(`    ${bullet} ${isTip ? p.bold(title) : p.dim(title)}${cost}${age}`);
        }
      }

      if (rowStart + cols < visibleLanes.length) {
        lines.push(p.dim('─'.repeat(Math.max(10, width))));
      }
    }

    if (snap.standaloneAgents && snap.standaloneAgents.length > 0) {
      const chips = snap.standaloneAgents.slice(0, 3).map((ag) => {
        const title = sanitizeTerminalText(ag.summary).slice(0, 26);
        const cost = ag.costLabel ? ` (${sanitizeTerminalText(ag.costLabel)})` : '';
        return `${title}${cost}`;
      });
      const extra =
        snap.standaloneAgents.length > 3 ? ` · +${snap.standaloneAgents.length - 3}` : '';
      lines.push('');
      lines.push(
        p.dim(` Standalone (${snap.standaloneAgents.length}): ${chips.join(' · ')}${extra}`),
      );
    }
  } else {
    // Active Agents fallback
    const activeAgentCount = snap.agents.filter((ag) => ag.active).length;
    lines.push(sectionHeader(`ACTIVE AGENTS (${activeAgentCount})`, width, p));
    if (snap.agents.length === 0) {
      lines.push(p.dim(' No active agents'));
    } else {
      for (const ag of snap.agents.slice(0, 6)) {
        const isSelected = selectedIndex === rowIdx;
        rowIdx++;
        const rawSummary = sanitizeTerminalText(ag.summary);
        const safeSummary =
          rawSummary && !isRawSessionHash(rawSummary)
            ? rawSummary
            : ag.tool === 'claude'
              ? 'Claude session'
              : 'Antigravity session';
        const linkedSummary = osc8Link(ag.deepLink, safeSummary, hyperlinks);
        const safeFile = ag.file && ag.file !== '—' ? ` (${sanitizeTerminalText(ag.file)})` : '';
        const costTag = ag.costLabel ? ` ${sanitizeTerminalText(ag.costLabel)}` : '';
        const ctxPlain = ag.contextPct !== undefined ? ` ctx ${ag.contextPct}%` : '';
        const ctxColored =
          ag.contextPct === undefined
            ? ''
            : ag.contextPct >= 85
              ? p.red(ctxPlain)
              : ag.contextPct >= 70
                ? p.amber(ctxPlain)
                : p.dim(ctxPlain);
        if (!ag.active) {
          const plainTool = ag.tool === 'claude' ? 'CLD' : 'AGY';
          lines.push(
            `${cursorPrefix(isSelected)}${p.dim(`[${plainTool}] Done${ctxPlain}${costTag} — `)}${p.dim(linkedSummary)}${p.dim(safeFile)}`,
          );
          continue;
        }
        const toolTag = ag.tool === 'claude' ? p.magenta('CLD') : p.cyan('AGY');
        const safeWorkType = sanitizeTerminalText(ag.workType);
        const wt =
          ag.workType === 'Blocked'
            ? p.red(safeWorkType)
            : ag.workType === 'Reviewing' || ag.workType === 'Testing'
              ? p.green(safeWorkType)
              : p.amber(safeWorkType);
        const colFlag = ag.collision ? p.red(' [COLLISION]') : '';
        const pct = p.dim(`${Math.round(ag.progressPct)}%`);
        const costPart = costTag ? p.dim(costTag) : '';
        const filePart = safeFile ? p.dim(safeFile) : '';
        lines.push(
          `${cursorPrefix(isSelected)}[${toolTag}] ${wt} ${pct}${ctxColored}${costPart}${colFlag} — ${p.bold(linkedSummary)}${filePart}`,
        );
      }
    }
  }

  for (const [label, closed] of [
    ['✓ Done 24h', snap.finishedLanes],
    ['Parked', snap.parkedLanes],
  ] as const) {
    if (!closed?.length) continue;
    const shown = closed
      .slice(0, 3)
      .map((l) => {
        const name = l.name.slice(0, 26).trimEnd();
        return sanitizeTerminalText(l.reason ? `${name} — ${l.reason}` : name);
      });
    const extra = closed.length > 3 ? ` · +${closed.length - 3}` : '';
    lines.push(p.dim(` ${label} (${closed.length}): ${shown.join(' · ')}${extra}`));
  }
  lines.push('');

  // Open PRs
  lines.push(sectionHeader(`OPEN PRS (${snap.prsOpen.length})`, width, p));
  if (!snap.ghAvailable) {
    lines.push(p.dim(' GitHub CLI unavailable (degraded mode)'));
  } else if (snap.prsOpen.length === 0) {
    lines.push(p.dim(' No open PRs'));
  } else {
    for (const pr of snap.prsOpen.slice(0, 5)) {
      const ciBadge =
        pr.ci === 'pass' ? p.green('PASS') : pr.ci === 'fail' ? p.red('FAIL') : p.amber('PEND');
      const numLink = osc8Link(pr.url, `#${pr.num}`, hyperlinks);
      const diff = p.dim(sanitizeTerminalText(pr.diff));
      lines.push(` ${p.bold(numLink)} [${ciBadge}] ${sanitizeTerminalText(pr.title)} ${diff}`);
    }
  }
  lines.push('');

  // Shipped 24h
  lines.push(sectionHeader(`SHIPPED 24H (${snap.prsMerged.length})`, width, p));
  if (snap.prsMerged.length === 0) {
    lines.push(p.dim(' None in the last 24h'));
  } else {
    for (const m of snap.prsMerged.slice(0, 4)) {
      const numLink = osc8Link(m.url, `#${m.num}`, hyperlinks);
      lines.push(` ${p.green('✓')} ${p.bold(numLink)} ${sanitizeTerminalText(m.title)}`);
    }
  }

  return lines.map((l) => padRightAnsi(l, width));
}

export function renderConnectingScreen(
  repoPath: string,
  opts: TuiRenderOptions,
): string {
  const width = Math.max(1, Math.floor(opts.width || 80));
  const height = Math.max(4, Math.floor(opts.height || 24));
  const p = makePalette(Boolean(opts.noColor));
  const repoLabel = sanitizeTerminalText(repoPath.split(/[\\/]/).filter(Boolean).pop() || repoPath);

  const leftHeader = `${p.bold(p.cyan('cos://'))} ${p.bold(repoLabel)}`;
  const rightHeader = p.amber('◌ RECONNECTING');
  const gap = Math.max(1, width - visibleLength(leftHeader) - visibleLength(rightHeader));
  const headerLine = truncateAnsi(leftHeader + ' '.repeat(gap) + rightHeader, width);
  const dividerLine = p.dim('═'.repeat(width));

  const body: string[] = [
    p.amber(' Connecting to Chief of Staff daemon…'),
  ];
  if (opts.lastError) {
    body.push(p.amber(` ! ${sanitizeTerminalText(opts.lastError)}`));
  }

  const footerSep = p.dim('─'.repeat(width));
  const footerText = truncateAnsi(
    ` ${p.dim('READ-ONLY')}  ${p.bold('[r]')} retry  ${p.bold('[q]')} quit`,
    width,
  );

  const maxBody = Math.max(1, height - 4);
  return [headerLine, dividerLine, ...body.slice(0, maxBody), footerSep, footerText]
    .map((line) => truncateAnsi(line, width))
    .join('\n');
}

export function renderCockpit(rawSnapshot: ProjectSnapshot, opts: TuiRenderOptions): string {
  const width = Math.max(1, Math.floor(opts.width || 80));
  const height = Math.max(4, Math.floor(opts.height || 24));
  const noColor = Boolean(opts.noColor);
  const hyperlinks = Boolean(opts.hyperlinks) && !noColor;
  const p = makePalette(noColor);
  const harnessFilter = opts.harnessFilter ?? 'all';
  const featureFilter = opts.featureFilter?.trim() || undefined;
  const snapshot = filterSnapshotView(rawSnapshot, { harnessFilter, featureFilter });

  // Header
  const projectName = sanitizeTerminalText(snapshot.project);
  const branchName = sanitizeTerminalText(snapshot.branch);
  const projCount = opts.projects && opts.projects.length > 0 ? opts.projects.length : 1;
  const projIdx =
    typeof opts.activeProjectIndex === 'number' && opts.activeProjectIndex >= 0
      ? (opts.activeProjectIndex % projCount) + 1
      : 1;
  const projBadge = projCount > 1 ? ` [${projIdx}/${projCount}]` : '';
  const harnessBadge =
    harnessFilter !== 'all'
      ? ` ${harnessFilter === 'claude' ? p.magenta('[CLAUDE]') : p.cyan('[AGY]')}`
      : '';
  const featureBadge = featureFilter
    ? ` ${p.amber(`[${sanitizeTerminalText(featureFilter)}]`)}`
    : '';

  const connState = opts.connectionState ?? 'live';
  const statusBadge =
    connState === 'live'
      ? p.green('● LIVE')
      : connState === 'reconnecting'
        ? p.amber('◌ RECONNECTING')
        : p.cyan('◉ SNAPSHOT');

  const leftHeader = `${p.bold(p.cyan('cos://'))} ${p.bold(projectName)} ${p.dim(`(${branchName})`)}${p.dim(projBadge)}${harnessBadge}${featureBadge}`;
  const rightHeader = `${statusBadge} ${p.dim(formatTime(snapshot.generatedAt))}`;
  const gap = Math.max(1, width - visibleLength(leftHeader) - visibleLength(rightHeader));
  const headerLine = truncateAnsi(leftHeader + ' '.repeat(gap) + rightHeader, width);
  const dividerLine = p.dim('═'.repeat(width));

  const statusBanner: string[] = [];
  if (opts.lastError) {
    statusBanner.push(
      truncateAnsi(p.amber(` ! ${sanitizeTerminalText(opts.lastError)}`), width),
    );
  } else if (opts.statusMessage) {
    statusBanner.push(
      truncateAnsi(p.cyan(` · ${sanitizeTerminalText(opts.statusMessage)}`), width),
    );
  }

  // Body
  const showWorkflow = Boolean(opts.showWorkflow);
  const compactCapacity = width < 110 || height < 36;
  let bodyLines: string[];
  if (width >= 110) {
    const leftWidth = Math.min(40, Math.max(32, Math.floor(width * 0.32)));
    const rightWidth = width - leftWidth - 3; // " │ "
    const leftLines = renderPulseLines(snapshot, leftWidth, p, showWorkflow, compactCapacity);
    const rightLines = renderMainLines(
      snapshot,
      rightWidth,
      p,
      hyperlinks,
      opts.selectedIndex,
      opts.expandedLaneId,
    );
    const totalRows = Math.max(leftLines.length, rightLines.length);
    const sep = p.dim(' │ ');
    bodyLines = [];
    for (let i = 0; i < totalRows; i++) {
      const l = leftLines[i] ?? ' '.repeat(leftWidth);
      const r = rightLines[i] ?? ' '.repeat(rightWidth);
      bodyLines.push(truncateAnsi(`${l}${sep}${r}`, width));
    }
  } else {
    const pulse = renderPulseLines(snapshot, width, p, showWorkflow, compactCapacity);
    const main = renderMainLines(
      snapshot,
      width,
      p,
      hyperlinks,
      opts.selectedIndex,
      opts.expandedLaneId,
    );
    bodyLines = [...pulse, '', ...main];
  }

  // Footer
  const footerSep = p.dim('─'.repeat(width));
  const wfKey = snapshot.progress.workflowProgress ? `  ${p.bold('[w]')} side` : '';
  const laneKey = snapshot.lanes && snapshot.lanes.length > 0 ? `  ${p.bold('[l]')} trail` : '';
  const footerText = truncateAnsi(
    ` ${p.bold('[↑/↓/←/→]')} select  ${p.bold('[↵]')} open  ${p.bold('[d]')} dismiss${laneKey}  ${p.bold('[u]')} restore  ${p.bold('[h]')} harness  ${p.bold('[f]')} feature${wfKey}  ${p.bold('[p]')} proj  ${p.bold('[o]')} web  ${p.bold('[r]')} refresh  ${p.bold('[q]')} quit`,
    width,
  );

  const overhead = 2 + statusBanner.length + 2; // header + divider + banner + footerSep + footer
  const maxBody = Math.max(1, height - overhead);
  const visibleBody = bodyLines.slice(0, maxBody);

  return [headerLine, dividerLine, ...statusBanner, ...visibleBody, footerSep, footerText]
    .map((line) => truncateAnsi(line, width))
    .join('\n');
}
