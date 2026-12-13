import type { ProjectSnapshot } from '../types.js';

export interface TuiRenderOptions {
  width: number;
  height: number;
  projects?: string[];
  activeProjectIndex?: number;
  connectionState?: 'live' | 'reconnecting' | 'snapshot';
  lastError?: string;
  noColor?: boolean;
  hyperlinks?: boolean;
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

function renderPulseLines(snap: ProjectSnapshot, width: number, p: Palette): string[] {
  const lines: string[] = [];

  // Next 3 Moves
  lines.push(sectionHeader('NEXT 3 MOVES', width, p));
  if (snap.moves.length === 0) {
    lines.push(p.green(' ✓ All clear — no urgent moves'));
  } else {
    for (let i = 0; i < Math.min(3, snap.moves.length); i++) {
      const m = snap.moves[i];
      const tag =
        m.type === 'pr' ? p.green('PR') : m.type === 'alert' ? p.red('AL') : p.amber('NM');
      lines.push(` ${p.bold(`${i + 1}.`)} [${tag}] ${sanitizeTerminalText(m.label)}`);
    }
  }
  lines.push('');

  // Progress
  lines.push(sectionHeader('PROGRESS', width, p));
  const barWidth = Math.max(4, Math.min(18, width - 20));
  const bar = renderProgressBar(snap.progress.overallPct, barWidth, p);
  lines.push(
    ` ${bar} ${p.bold(`${snap.progress.overallPct}%`)} (${snap.progress.ticketsDone}/${snap.progress.ticketsTotal})`,
  );
  if (snap.progress.phases.length > 0 && snap.progress.phases.some((ph) => ph.state || ph.tickets)) {
    for (const ph of snap.progress.phases.slice(0, 4)) {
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
      lines.push(` ${glyph} ${safeName} ${count}${stateTag}`);
    }
  }
  lines.push(p.dim(` src: ${sanitizeTerminalText(snap.progress.sourceOfTruth)}`));
  if (snap.progress.paceEta) {
    lines.push(p.dim(` eta: ${sanitizeTerminalText(snap.progress.paceEta)}`));
  }
  lines.push('');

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
    p.dim(
      ` $/PR: ${sanitizeTerminalText(snap.telemetry.costPerPr)} (${sanitizeTerminalText(snap.telemetry.costDelta)})`,
    ),
  );
  if (snap.telemetry.thrashCallouts.length > 0) {
    for (const t of snap.telemetry.thrashCallouts.slice(0, 2)) {
      lines.push(
        ` ${p.red('!')} ${sanitizeTerminalText(t.sessionName)}: ${sanitizeTerminalText(t.detail)}`,
      );
    }
  } else {
    lines.push(p.dim(' Thrash: none'));
  }

  return lines.map((l) => padRightAnsi(l, width));
}

function renderMainLines(
  snap: ProjectSnapshot,
  width: number,
  p: Palette,
  hyperlinks: boolean,
): string[] {
  const lines: string[] = [];

  // Alerts (only when present)
  if (snap.alerts.length > 0) {
    lines.push(sectionHeader(`ALERTS (${snap.alerts.length})`, width, p));
    for (const a of snap.alerts.slice(0, 4)) {
      const safeKind = sanitizeTerminalText(a.kind).toUpperCase();
      const badge = a.severity === 'red' ? p.red(`[${safeKind}]`) : p.amber(`[${safeKind}]`);
      lines.push(
        ` ${badge} ${sanitizeTerminalText(a.title)} ${p.dim(`— ${sanitizeTerminalText(a.detail)}`)}`,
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
      const toolTag = item.tool === 'claude' ? p.magenta('CLAUDE') : p.cyan('AGY');
      const safeKind = sanitizeTerminalText(item.kind);
      const kindTag =
        item.kind === 'Permission' || item.kind === 'Thrash Escalation'
          ? p.red(safeKind)
          : p.amber(safeKind);
      const age = p.dim(sanitizeTerminalText(item.age));
      const convLabel = item.sessionSummary
        ? sanitizeTerminalText(item.sessionSummary).slice(0, 42)
        : sanitizeTerminalText(item.sessionName);
      lines.push(
        ` [${toolTag}] ${kindTag} ${p.bold(convLabel)} ${age} — ${sanitizeTerminalText(item.title)}`,
      );
    }
  }
  lines.push('');

  // Active Agents
  const activeAgentCount = snap.agents.filter((ag) => ag.active).length;
  lines.push(sectionHeader(`ACTIVE AGENTS (${activeAgentCount})`, width, p));
  if (snap.agents.length === 0) {
    lines.push(p.dim(' No active agents'));
  } else {
    for (const ag of snap.agents.slice(0, 6)) {
      const safeName = sanitizeTerminalText(ag.name);
      const safeSummary = sanitizeTerminalText(ag.summary);
      const safeFile = ag.file ? ` (${sanitizeTerminalText(ag.file)})` : '';
      if (!ag.active) {
        const plainTool = ag.tool === 'claude' ? 'CLD' : 'AGY';
        lines.push(p.dim(` [${plainTool}] ${safeName} Done — ${safeSummary}${safeFile}`));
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
      const filePart = safeFile ? p.dim(safeFile) : '';
      lines.push(
        ` [${toolTag}] ${p.bold(safeName)} ${wt} ${pct}${colFlag} — ${safeSummary}${filePart}`,
      );
    }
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

export function renderCockpit(snapshot: ProjectSnapshot, opts: TuiRenderOptions): string {
  const width = Math.max(1, Math.floor(opts.width || 80));
  const height = Math.max(4, Math.floor(opts.height || 24));
  const noColor = Boolean(opts.noColor);
  const hyperlinks = Boolean(opts.hyperlinks) && !noColor;
  const p = makePalette(noColor);

  // Header
  const projectName = sanitizeTerminalText(snapshot.project);
  const branchName = sanitizeTerminalText(snapshot.branch);
  const projCount = opts.projects && opts.projects.length > 0 ? opts.projects.length : 1;
  const projIdx =
    typeof opts.activeProjectIndex === 'number' && opts.activeProjectIndex >= 0
      ? (opts.activeProjectIndex % projCount) + 1
      : 1;
  const projBadge = projCount > 1 ? ` [${projIdx}/${projCount}]` : '';

  const connState = opts.connectionState ?? 'live';
  const statusBadge =
    connState === 'live'
      ? p.green('● LIVE')
      : connState === 'reconnecting'
        ? p.amber('◌ RECONNECTING')
        : p.cyan('◉ SNAPSHOT');

  const leftHeader = `${p.bold(p.cyan('cos://'))} ${p.bold(projectName)} ${p.dim(`(${branchName})`)}${p.dim(projBadge)}`;
  const rightHeader = `${statusBadge} ${p.dim(formatTime(snapshot.generatedAt))}`;
  const gap = Math.max(1, width - visibleLength(leftHeader) - visibleLength(rightHeader));
  const headerLine = truncateAnsi(leftHeader + ' '.repeat(gap) + rightHeader, width);
  const dividerLine = p.dim('═'.repeat(width));

  const statusBanner: string[] = [];
  if (opts.lastError) {
    statusBanner.push(
      truncateAnsi(p.amber(` ! ${sanitizeTerminalText(opts.lastError)}`), width),
    );
  }

  // Body
  let bodyLines: string[];
  if (width >= 110) {
    const leftWidth = Math.min(40, Math.max(32, Math.floor(width * 0.32)));
    const rightWidth = width - leftWidth - 3; // " │ "
    const leftLines = renderPulseLines(snapshot, leftWidth, p);
    const rightLines = renderMainLines(snapshot, rightWidth, p, hyperlinks);
    const totalRows = Math.max(leftLines.length, rightLines.length);
    const sep = p.dim(' │ ');
    bodyLines = [];
    for (let i = 0; i < totalRows; i++) {
      const l = leftLines[i] ?? ' '.repeat(leftWidth);
      const r = rightLines[i] ?? ' '.repeat(rightWidth);
      bodyLines.push(truncateAnsi(`${l}${sep}${r}`, width));
    }
  } else {
    const pulse = renderPulseLines(snapshot, width, p);
    const main = renderMainLines(snapshot, width, p, hyperlinks);
    bodyLines = [...pulse, '', ...main];
  }

  // Footer
  const footerSep = p.dim('─'.repeat(width));
  const footerText = truncateAnsi(
    ` ${p.dim('READ-ONLY')}  ${p.bold('[p]')} project  ${p.bold('[o]')} open browser  ${p.bold('[r]')} refresh  ${p.bold('[q]')} quit`,
    width,
  );

  const overhead = 2 + statusBanner.length + 2; // header + divider + banner + footerSep + footer
  const maxBody = Math.max(1, height - overhead);
  const visibleBody = bodyLines.slice(0, maxBody);

  return [headerLine, dividerLine, ...statusBanner, ...visibleBody, footerSep, footerText]
    .map((line) => truncateAnsi(line, width))
    .join('\n');
}
