import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type {
  AlertItem,
  MergedPrItem,
  PhaseProgress,
  PrItem,
  ProjectProgress,
  RawSession,
  TicketItem,
  TicketStatus,
} from '../types.js';

const execFileAsync = promisify(execFile);

export interface GhMilestone {
  title: string;
  openIssues: number;
  closedIssues: number;
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const STATUS_RE = /^(to do|in progress|in review|blocked|done)\b\s*(?:\((.*)\))?/i;
const COMMIT_TAG_RE = /^Commit tag:\s*`?([\w-]+)`?/im;
const TICKET_CELL_RE = /^\[?(\d+):?\s+(.*?)(?:\]\(([^)]*)\))?$/;
const BLOCKER_RE = /(\d+)\s*(?:to|–|-)\s*(\d+)|(\d+)/g;
const LINK_RE = /^\[(.*?)\]\((.*?)\)$/;
const MAX_BLOCKER_RANGE_SPAN = 500;
const MAX_DOC_BYTES = 1024 * 1024;

interface ParsedTicketRow extends TicketItem {
  file?: string;
}

interface ParsedPlanIndex {
  name: string;
  folder: string;
  tickets: ParsedTicketRow[];
  commitTag?: string;
  group?: 'main' | 'other';
  sourceBranch?: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function capitalizeState(state: string | null): string {
  if (!state) return 'Unreadable';
  return state.charAt(0).toUpperCase() + state.slice(1);
}

function pad2(num: number): string {
  return String(num).padStart(2, '0');
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.every((c) => /^[-:\s]*$/.test(c));
}

function parseTableRows(text: string, neededHeaders: string[]): Record<string, string>[] {
  let head: string[] | null = null;
  const rows: Record<string, string>[] = [];

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) {
      if (rows.length > 0) break;
      head = null;
      continue;
    }
    const cells = trimmed
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());

    if (head === null) {
      head = cells.map((c) => c.toLowerCase());
      continue;
    }
    if (!neededHeaders.every((h) => head!.includes(h)) || isSeparatorRow(cells)) {
      continue;
    }
    if (cells.length === head.length) {
      const row: Record<string, string> = {};
      for (let i = 0; i < head.length; i++) {
        row[head[i]] = cells[i];
      }
      rows.push(row);
    }
  }
  return rows;
}

function isTicketReady(ticket: ParsedTicketRow, doneNums: Set<number>): boolean {
  if (ticket.state !== 'to do') return false;
  const raw = (ticket.blockers ?? '').trim();
  if (!raw || raw.toLowerCase() === 'none') return true;

  let hasAny = false;
  BLOCKER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BLOCKER_RE.exec(raw)) !== null) {
    if (match[3]) {
      hasAny = true;
      if (!doneNums.has(Number(match[3]))) return false;
    } else if (match[1] && match[2]) {
      const lo = Number(match[1]);
      const hi = Number(match[2]);
      if (hi < lo || hi - lo > MAX_BLOCKER_RANGE_SPAN) return false;
      for (let n = lo; n <= hi; n++) {
        hasAny = true;
        if (!doneNums.has(n)) return false;
      }
    }
  }
  return hasAny;
}

function buildFullyDoneSet(tickets: ParsedTicketRow[]): Set<number> {
  const doneNums = new Set<number>();
  const notDoneNums = new Set<number>();
  for (const t of tickets) {
    if (t.state === 'done') doneNums.add(t.num);
    else notDoneNums.add(t.num);
  }
  for (const n of notDoneNums) doneNums.delete(n);
  return doneNums;
}

function computePlanState(tickets: ParsedTicketRow[], doneNums: Set<number>): string {
  const doneCount = tickets.filter((t) => t.state === 'done').length;
  if (doneCount === tickets.length && tickets.length > 0) {
    return 'done';
  }
  const active = tickets.filter((t) => t.state === 'in progress' || t.state === 'in review').length;
  const blocked = tickets.filter((t) => t.state === 'blocked').length;
  if (active > 0 && blocked > 0) {
    return `${active} in progress · ${blocked} blocked`;
  }
  if (active > 0) {
    return `${active} in progress`;
  }
  if (blocked > 0) {
    return `${blocked} blocked`;
  }
  const readyNums = tickets
    .filter((t) => t.state === 'to do' && isTicketReady(t, doneNums))
    .map((t) => t.num);
  if (readyNums.length > 0) {
    return `next: ${pad2(Math.min(...readyNums))}`;
  }
  return 'waiting';
}

function parsePlanIndex(text: string, folder: string): ParsedPlanIndex | null {
  const lines = text.split('\n');
  let rawTitle = '';
  for (const line of lines) {
    const m = line.replace(/\r$/, '').match(HEADING_RE);
    if (m) {
      rawTitle = m[2].trim();
      break;
    }
  }
  const cleanedTitle = rawTitle
    .replace(/(?:\s+[—–-]\s*|\s*:\s*|\s+)\btickets\b.*$/i, '')
    .replace(/`/g, '')
    .trim();
  const name = cleanedTitle || folder;

  const rows = parseTableRows(text, ['ticket', 'status']);
  if (rows.length === 0) return null;

  const tickets: ParsedTicketRow[] = [];
  for (const row of rows) {
    const m = row.ticket.match(TICKET_CELL_RE);
    if (!m) continue;
    const num = Number(m[1]);
    if (!Number.isInteger(num)) continue;
    const title = m[2].replace(/`/g, '').trim();
    const file = m[3]?.trim() || undefined;
    const statusMatch = row.status.match(STATUS_RE);
    const state = statusMatch ? (statusMatch[1].toLowerCase() as TicketStatus) : null;
    const ref = statusMatch?.[2]?.replace(/`/g, '').trim() || undefined;
    const blockers = row['blocked by']?.trim() || undefined;

    tickets.push({
      num,
      title,
      state,
      ref,
      blockers,
      ready: false,
      file,
    });
  }

  if (tickets.length === 0) return null;

  const doneNums = buildFullyDoneSet(tickets);
  for (const t of tickets) {
    t.ready = isTicketReady(t, doneNums);
  }

  const tagMatch = text.match(COMMIT_TAG_RE);
  return {
    name,
    folder,
    tickets,
    commitTag: tagMatch?.[1],
  };
}

function parseRoadmapMainFolders(content: string): {
  orderedMain: string[];
  mainFolders: Set<string>;
} {
  const rows = parseTableRows(content, ['#', 'plan', 'status']);
  const orderedMain: string[] = [];
  const mainFolders = new Set<string>();
  for (const row of rows) {
    const link = row.plan.match(LINK_RE);
    if (!link) continue;
    const target = link[2].split(/[?#]/)[0];
    const stem = basename(target, extname(target));
    const folder = `${stem}-tickets`;
    if (!mainFolders.has(folder)) {
      orderedMain.push(folder);
      mainFolders.add(folder);
    }
  }
  return { orderedMain, mainFolders };
}

async function readRoadmapOrder(
  plansDirReal: string,
  availableFolders: string[],
): Promise<{ ordered: string[]; mainFolders: Set<string> }> {
  const content = await safeReadContainedFile(plansDirReal, join(plansDirReal, 'README.md'));
  if (!content) return { ordered: availableFolders, mainFolders: new Set() };
  const { orderedMain, mainFolders: roadmapMain } = parseRoadmapMainFolders(content);
  const folderSet = new Set(availableFolders);
  const ordered: string[] = [];
  const mainFolders = new Set<string>();
  for (const folder of orderedMain) {
    if (folderSet.has(folder) && !ordered.includes(folder)) {
      ordered.push(folder);
      mainFolders.add(folder);
    }
  }
  for (const folder of availableFolders) {
    if (!ordered.includes(folder)) ordered.push(folder);
  }
  return { ordered, mainFolders };
}

function planProgressScore(tickets: ParsedTicketRow[]): number {
  let done = 0;
  let inReview = 0;
  let inProgress = 0;
  for (const t of tickets) {
    if (t.state === 'done') done++;
    else if (t.state === 'in review') inReview++;
    else if (t.state === 'in progress') inProgress++;
  }
  return done * 1000 + inReview * 20 + inProgress * 10;
}

const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/@+-]+$/;

async function listOtherWorktrees(
  repoPath: string,
  repoRootReal: string,
): Promise<Array<{ path: string; branch: string }>> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-pager', '--no-optional-locks', 'worktree', 'list', '--porcelain'],
      { cwd: repoPath, timeout: 3000, maxBuffer: 512 * 1024 },
    );
    const worktrees: Array<{ path: string; branch: string }> = [];
    let currentPath: string | null = null;
    let currentBranch: string | null = null;
    const flush = async () => {
      if (!currentPath || !currentBranch) return;
      try {
        const realWt = await realpath(currentPath);
        if (realWt !== repoRootReal) {
          worktrees.push({ path: realWt, branch: currentBranch });
        }
      } catch {
        // Ignore vanished worktree
      }
    };
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.replace(/\r$/, '').trim();
      if (!line) {
        await flush();
        currentPath = null;
        currentBranch = null;
        continue;
      }
      if (line.startsWith('worktree ')) {
        currentPath = line.slice('worktree '.length).trim();
      } else if (line.startsWith('branch refs/heads/')) {
        currentBranch = line.slice('branch refs/heads/'.length).trim();
      }
    }
    await flush();
    return worktrees;
  } catch {
    return [];
  }
}

async function listOtherLocalBranches(repoPath: string): Promise<string[]> {
  try {
    const [headRes, refsRes] = await Promise.all([
      execFileAsync(
        'git',
        ['--no-pager', '--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'],
        { cwd: repoPath, timeout: 2000, maxBuffer: 64 * 1024 },
      ),
      execFileAsync(
        'git',
        [
          '--no-pager',
          '--no-optional-locks',
          'for-each-ref',
          '--sort=-committerdate',
          '--count=20',
          '--format=%(refname:short)',
          'refs/heads',
        ],
        { cwd: repoPath, timeout: 3000, maxBuffer: 256 * 1024 },
      ),
    ]);
    const current = headRes.stdout.trim();
    return refsRes.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((b) => b && b !== current && SAFE_GIT_REF_RE.test(b) && !b.startsWith('-'));
  } catch {
    return [];
  }
}

async function listGitPlanTicketFoldersAtRef(
  repoPath: string,
  ref: string,
): Promise<string[]> {
  if (!SAFE_GIT_REF_RE.test(ref) || ref.startsWith('-')) return [];
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-pager', '--no-optional-locks', 'ls-tree', '--name-only', ref, 'docs/plans/'],
      { cwd: repoPath, timeout: 2500, maxBuffer: 256 * 1024 },
    );
    return stdout
      .split('\n')
      .map((line) => basename(line.replace(/\r$/, '').trim()))
      .filter((name) => name.endsWith('-tickets'));
  } catch {
    return [];
  }
}

async function readGitFileAtRef(
  repoPath: string,
  ref: string,
  relPath: string,
): Promise<string | null> {
  if (!SAFE_GIT_REF_RE.test(ref) || ref.startsWith('-')) return null;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-pager', '--no-optional-locks', 'show', `${ref}:${relPath}`],
      { cwd: repoPath, timeout: 2500, maxBuffer: MAX_DOC_BYTES },
    );
    return stdout;
  } catch {
    return null;
  }
}

async function safeReadContainedFile(baseDirReal: string, candidatePath: string): Promise<string | null> {
  try {
    const real = await realpath(candidatePath);
    if (real !== baseDirReal && !real.startsWith(baseDirReal + sep)) {
      return null;
    }
    const st = await stat(real);
    if (!st.isFile() || st.size > MAX_DOC_BYTES) {
      return null;
    }
    return await readFile(real, 'utf8');
  } catch {
    return null;
  }
}

async function readRecentGitLog(repoPath: string): Promise<Array<{ sha: string; subject: string }>> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-pager', '--no-optional-locks', 'log', '--format=%h\t%s', '-n', '500', 'HEAD'],
      { cwd: repoPath, timeout: 4000, maxBuffer: 1024 * 1024 },
    );
    const entries: Array<{ sha: string; subject: string }> = [];
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (!line) continue;
      const tabIdx = line.indexOf('\t');
      if (tabIdx <= 0) continue;
      entries.push({
        sha: line.slice(0, tabIdx),
        subject: line.slice(tabIdx + 1),
      });
    }
    return entries;
  } catch {
    return [];
  }
}

async function detectTicketTableProgress(repoPath: string): Promise<ProjectProgress | null> {
  const plansDir = join(repoPath, 'docs', 'plans');
  let repoRootReal: string;
  let plansDirReal: string;
  let dirEntries: string[];
  try {
    repoRootReal = await realpath(repoPath);
    plansDirReal = await realpath(plansDir);
    if (plansDirReal !== repoRootReal && !plansDirReal.startsWith(repoRootReal + sep)) {
      return null;
    }
    const entries = await readdir(plansDirReal, { withFileTypes: true });
    dirEntries = entries
      .filter((e) => e.isDirectory() && e.name.endsWith('-tickets'))
      .map((e) => e.name)
      .sort();
  } catch {
    return null;
  }

  const { ordered: orderedFolders, mainFolders } = await readRoadmapOrder(plansDirReal, dirEntries);
  const parsedPlans: ParsedPlanIndex[] = [];
  const plansByFolder = new Map<string, ParsedPlanIndex>();
  const bestScoreByFolder = new Map<string, number>();
  const workingTreeDoneFolders = new Set<string>();

  for (const folder of orderedFolders) {
    const readmePath = join(plansDirReal, folder, 'README.md');
    const content = await safeReadContainedFile(plansDirReal, readmePath);
    if (!content) continue;
    const parsed = parsePlanIndex(content, folder);
    if (parsed) {
      parsedPlans.push(parsed);
      plansByFolder.set(folder, parsed);
      bestScoreByFolder.set(folder, planProgressScore(parsed.tickets));
      if (parsed.tickets.every((t) => t.state === 'done')) {
        workingTreeDoneFolders.add(folder);
      }
    }
  }

  // Overlay newer ticket-table progress AND discover new *-tickets plans from active local worktrees or local branches
  const [worktrees, otherBranches] = await Promise.all([
    listOtherWorktrees(repoPath, repoRootReal),
    listOtherLocalBranches(repoPath),
  ]);
  const worktreeBranches = new Set(worktrees.map((w) => w.branch));

  for (const wt of worktrees) {
    let wtFolders: string[] = [];
    const wtPlansDir = join(wt.path, 'docs', 'plans');
    try {
      const wtPlansReal = await realpath(wtPlansDir);
      if (wtPlansReal === wt.path || wtPlansReal.startsWith(wt.path + sep)) {
        const entries = await readdir(wtPlansReal, { withFileTypes: true });
        wtFolders = entries
          .filter((e) => e.isDirectory() && e.name.endsWith('-tickets'))
          .map((e) => e.name)
          .sort();
      }
    } catch {
      continue;
    }

    let wtRoadmapLoaded = false;
    let wtMainFolders = new Set<string>();
    const ensureWtRoadmap = async () => {
      if (wtRoadmapLoaded) return;
      wtRoadmapLoaded = true;
      const roadmapContent = await safeReadContainedFile(wt.path, join(wtPlansDir, 'README.md'));
      if (roadmapContent) {
        wtMainFolders = parseRoadmapMainFolders(roadmapContent).mainFolders;
      }
    };

    for (const folder of wtFolders) {
      if (workingTreeDoneFolders.has(folder)) continue;
      const wtContent = await safeReadContainedFile(
        wt.path,
        join(wtPlansDir, folder, 'README.md'),
      );
      if (!wtContent) continue;
      const candidate = parsePlanIndex(wtContent, folder);
      if (!candidate) continue;
      const score = planProgressScore(candidate.tickets);
      const existing = plansByFolder.get(folder);
      if (!existing) {
        await ensureWtRoadmap();
        if (wtMainFolders.has(folder)) mainFolders.add(folder);
        candidate.sourceBranch = wt.branch;
        parsedPlans.push(candidate);
        plansByFolder.set(folder, candidate);
        bestScoreByFolder.set(folder, score);
      } else if (score > (bestScoreByFolder.get(folder) ?? -1)) {
        bestScoreByFolder.set(folder, score);
        existing.tickets = candidate.tickets;
        existing.sourceBranch = wt.branch;
      }
    }
  }

  for (const branch of otherBranches) {
    if (worktreeBranches.has(branch)) continue;
    const branchFolders = await listGitPlanTicketFoldersAtRef(repoPath, branch);
    if (branchFolders.length === 0) continue;

    let branchRoadmapLoaded = false;
    let branchMainFolders = new Set<string>();
    const ensureBranchRoadmap = async () => {
      if (branchRoadmapLoaded) return;
      branchRoadmapLoaded = true;
      const roadmapContent = await readGitFileAtRef(repoPath, branch, 'docs/plans/README.md');
      if (roadmapContent) {
        branchMainFolders = parseRoadmapMainFolders(roadmapContent).mainFolders;
      }
    };

    for (const folder of branchFolders) {
      if (workingTreeDoneFolders.has(folder)) continue;
      const refContent = await readGitFileAtRef(
        repoPath,
        branch,
        `docs/plans/${folder}/README.md`,
      );
      if (!refContent) continue;
      const candidate = parsePlanIndex(refContent, folder);
      if (!candidate) continue;
      const score = planProgressScore(candidate.tickets);
      const existing = plansByFolder.get(folder);
      if (!existing) {
        await ensureBranchRoadmap();
        if (branchMainFolders.has(folder)) mainFolders.add(folder);
        candidate.sourceBranch = branch;
        parsedPlans.push(candidate);
        plansByFolder.set(folder, candidate);
        bestScoreByFolder.set(folder, score);
      } else if (score > (bestScoreByFolder.get(folder) ?? -1)) {
        bestScoreByFolder.set(folder, score);
        existing.tickets = candidate.tickets;
        existing.sourceBranch = branch;
      }
    }
  }

  if (parsedPlans.length === 0) return null;

  const hasMainGroup = mainFolders.size > 0;
  for (const plan of parsedPlans) {
    plan.group = hasMainGroup ? (mainFolders.has(plan.folder) ? 'main' : 'other') : undefined;
  }

  const needsGitLog = parsedPlans.some(
    (p) => p.commitTag && p.tickets.some((t) => t.state !== 'done'),
  );
  const gitCommits = needsGitLog ? await readRecentGitLog(repoPath) : [];

  const phases: PhaseProgress[] = [];
  const alerts: AlertItem[] = [];
  const seenAlertIds = new Set<string>();
  const pushAlert = (alert: AlertItem) => {
    let id = alert.id;
    let suffix = 2;
    while (seenAlertIds.has(id)) {
      id = `${alert.id}-${suffix++}`;
    }
    seenAlertIds.add(id);
    alerts.push({
      ...alert,
      id,
      fingerprint: (alert.fingerprint ?? `${id}:${alert.detail}`).trim().slice(0, 512),
    });
  };
  let totalDone = 0;
  let totalTickets = 0;

  for (const plan of parsedPlans) {
    const doneNums = buildFullyDoneSet(plan.tickets);
    const doneCount = plan.tickets.filter((t) => t.state === 'done').length;
    const planTotal = plan.tickets.length;
    totalDone += doneCount;
    totalTickets += planTotal;

    const pct = planTotal > 0 ? Math.round((doneCount / planTotal) * 100) : 0;
    const state = computePlanState(plan.tickets, doneNums);

    // 1. README vs ticket file **Status:** drift + Blocked alerts
    for (const t of plan.tickets) {
      if (t.state === 'blocked') {
        pushAlert({
          id: `blocked-${plan.folder}-${t.num}`,
          kind: 'Blocked',
          severity: 'amber',
          title: `${plan.name} #${pad2(t.num)} blocked`,
          detail: t.ref ? `${t.title} (${t.ref})` : t.title,
        });
      }

      if (plan.sourceBranch || !t.file || !t.state) continue;
      const cleanRel = t.file.split(/[?#]/)[0];
      if (!cleanRel || cleanRel.includes('\0') || isAbsolute(cleanRel)) continue;

      const candidate = resolve(plansDirReal, plan.folder, cleanRel);
      const ticketContent = await safeReadContainedFile(plansDirReal, candidate);
      if (!ticketContent) continue;

      const statusLine = ticketContent.split('\n').find((l) => l.includes('**Status:**'));
      if (!statusLine) continue;
      const said = statusLine.split('**Status:**', 2)[1]?.trim() ?? '';
      const fileStatus = said.match(STATUS_RE);
      if (!fileStatus) continue;
      const fileState = fileStatus[1].toLowerCase() as TicketStatus;
      if (fileState !== t.state) {
        pushAlert({
          id: `drift-file-${plan.folder}-${t.num}`,
          kind: 'Drift',
          severity: 'amber',
          title: `${plan.name} #${pad2(t.num)} status drift`,
          detail: `README says ${capitalizeState(t.state)}, ticket file says ${capitalizeState(fileState)}`,
        });
      }
    }

    // 2. README vs tagged git commit drift
    if (!plan.sourceBranch && plan.commitTag && gitCommits.length > 0) {
      const tagRe = new RegExp(`\\(${escapeRegExp(plan.commitTag)}-(\\d+)\\)`);
      const firstCommitByTicket = new Map<number, { sha: string; subject: string }>();
      for (const c of gitCommits) {
        const m = c.subject.match(tagRe);
        if (!m) continue;
        const num = Number(m[1]);
        if (!firstCommitByTicket.has(num)) {
          firstCommitByTicket.set(num, c);
        }
      }
      for (const t of plan.tickets) {
        if (t.state === 'done') continue;
        const hit = firstCommitByTicket.get(t.num);
        if (hit) {
          pushAlert({
            id: `drift-git-${plan.folder}-${t.num}`,
            kind: 'Drift',
            severity: 'amber',
            title: `${plan.name} #${pad2(t.num)} commit drift`,
            detail: `README says ${capitalizeState(t.state)}, but ${hit.sha} (${hit.subject}) is on HEAD`,
          });
        }
      }
    }

    phases.push({
      name: plan.name,
      folder: plan.folder,
      done: doneCount,
      total: planTotal,
      pct,
      state,
      group: plan.group,
      sourceBranch: plan.sourceBranch,
      tickets: plan.tickets.map(({ num, title, state: tState, ref, blockers, ready }) => ({
        num,
        title,
        state: tState,
        ref,
        blockers,
        ready,
      })),
    });
  }

  // Sort helper: incomplete phases ahead of completed phases while preserving relative order
  const sortActiveFirst = (list: PhaseProgress[]): PhaseProgress[] => [
    ...list.filter((p) => p.pct < 100),
    ...list.filter((p) => p.pct >= 100),
  ];

  const markCurrent = (list: PhaseProgress[]): void => {
    const idx = list.findIndex((p) => p.pct < 100);
    if (idx >= 0) {
      list[idx].current = true;
    } else if (list.length > 0) {
      list[list.length - 1].current = true;
    }
  };

  // Separate Main roadmap plans from non-roadmap workflow/side plans when both groups exist
  const mainPhases = sortActiveFirst(phases.filter((p) => p.group === 'main'));
  const otherPhases = sortActiveFirst(phases.filter((p) => p.group === 'other'));

  if (mainPhases.length > 0 && otherPhases.length > 0) {
    markCurrent(mainPhases);
    markCurrent(otherPhases);
    const mainDone = mainPhases.reduce((acc, p) => acc + p.done, 0);
    const mainTotal = mainPhases.reduce((acc, p) => acc + p.total, 0);
    const otherDone = otherPhases.reduce((acc, p) => acc + p.done, 0);
    const otherTotal = otherPhases.reduce((acc, p) => acc + p.total, 0);
    const blockedPlans = otherPhases.filter((p) => /[1-9]\d*\s+blocked/.test(p.state ?? '')).length;
    const activePlans = otherPhases.filter(
      (p) => p.pct < 100 && !/[1-9]\d*\s+blocked/.test(p.state ?? ''),
    ).length;

    return {
      overallPct: mainTotal > 0 ? Math.round((mainDone / mainTotal) * 100) : 0,
      ticketsDone: mainDone,
      ticketsTotal: mainTotal,
      workflowProgress: {
        overallPct: otherTotal > 0 ? Math.round((otherDone / otherTotal) * 100) : 0,
        ticketsDone: otherDone,
        ticketsTotal: otherTotal,
        activePlans,
        blockedPlans,
        phases: otherPhases,
      },
      sourceOfTruth: 'docs/plans/*-tickets',
      phases: mainPhases,
      alerts,
    };
  }

  const sortedPhases = sortActiveFirst(phases);
  markCurrent(sortedPhases);

  return {
    overallPct: totalTickets > 0 ? Math.round((totalDone / totalTickets) * 100) : 0,
    ticketsDone: totalDone,
    ticketsTotal: totalTickets,
    sourceOfTruth: 'docs/plans/*-tickets',
    phases: sortedPhases,
    alerts,
  };
}

function parseCheckboxes(content: string): { done: number; total: number; phases: PhaseProgress[] } {
  let done = 0;
  let total = 0;
  const phases: PhaseProgress[] = [];
  let currentPhase: { name: string; done: number; total: number } | null = null;

  for (const line of content.split('\n')) {
    const heading = line.match(/^#{2,3}\s+(.+)$/);
    if (heading) {
      if (currentPhase && currentPhase.total > 0) {
        phases.push({
          name: currentPhase.name,
          done: currentPhase.done,
          total: currentPhase.total,
          pct: Math.round((currentPhase.done / currentPhase.total) * 100),
        });
      }
      currentPhase = { name: heading[1].trim().slice(0, 32), done: 0, total: 0 };
      continue;
    }

    const cb = line.match(/^\s*[-*]\s+\[([ xX])\]\s+/);
    if (cb) {
      const isDone = cb[1].toLowerCase() === 'x';
      total++;
      if (isDone) done++;
      if (currentPhase) {
        currentPhase.total++;
        if (isDone) currentPhase.done++;
      }
    }
  }

  if (currentPhase && currentPhase.total > 0) {
    phases.push({
      name: currentPhase.name,
      done: currentPhase.done,
      total: currentPhase.total,
      pct: Math.round((currentPhase.done / currentPhase.total) * 100),
    });
  }

  // Mark the first non-100% phase as current
  const activeIdx = phases.findIndex((p) => p.pct < 100);
  if (activeIdx >= 0) {
    phases[activeIdx].current = true;
  } else if (phases.length > 0) {
    phases[phases.length - 1].current = true;
  }

  return { done, total, phases };
}

export async function detectProjectProgress(
  repoPath: string,
  ctx: {
    openPrs: PrItem[];
    mergedPrs: MergedPrItem[];
    sessions: RawSession[];
    ghMilestones?: GhMilestone[];
  },
): Promise<ProjectProgress> {
  // 1. docs/plans/*-tickets/README.md (D15)
  const ticketTableProgress = await detectTicketTableProgress(repoPath);
  if (ticketTableProgress) {
    return ticketTableProgress;
  }

  // 2. docs/TRACKER.md
  try {
    const trackerContent = await readFile(join(repoPath, 'docs', 'TRACKER.md'), 'utf8');
    const parsed = parseCheckboxes(trackerContent);
    if (parsed.total > 0) {
      const overallPct = Math.round((parsed.done / parsed.total) * 100);
      return {
        overallPct,
        ticketsDone: parsed.done,
        ticketsTotal: parsed.total,
        sourceOfTruth: 'docs/TRACKER.md',
        phases:
          parsed.phases.length > 0
            ? parsed.phases
            : [{ name: 'Tracker', done: parsed.done, total: parsed.total, pct: overallPct, current: true }],
      };
    }
  } catch {
    // No docs/TRACKER.md
  }

  // 3. docs/plans/*.md
  try {
    const plansDir = join(repoPath, 'docs', 'plans');
    const entries = (await readdir(plansDir)).filter((f) => f.endsWith('.md') && f !== 'README.md');
    let totalDone = 0;
    let totalCount = 0;
    const allPhases: PhaseProgress[] = [];

    for (const file of entries) {
      const content = await readFile(join(plansDir, file), 'utf8');
      const parsed = parseCheckboxes(content);
      if (parsed.total > 0) {
        totalDone += parsed.done;
        totalCount += parsed.total;
        allPhases.push(...parsed.phases);
      }
    }

    if (totalCount > 0) {
      const overallPct = Math.round((totalDone / totalCount) * 100);
      return {
        overallPct,
        ticketsDone: totalDone,
        ticketsTotal: totalCount,
        sourceOfTruth: 'docs/plans/*.md',
        phases: allPhases.slice(0, 6),
      };
    }
  } catch {
    // No docs/plans/*.md
  }

  // 4. GitHub Milestones
  if (ctx.ghMilestones && ctx.ghMilestones.length > 0) {
    let done = 0;
    let total = 0;
    const phases: PhaseProgress[] = ctx.ghMilestones.map((m) => {
      const mTotal = m.openIssues + m.closedIssues;
      done += m.closedIssues;
      total += mTotal;
      return {
        name: m.title.slice(0, 32),
        done: m.closedIssues,
        total: mTotal,
        pct: mTotal > 0 ? Math.round((m.closedIssues / mTotal) * 100) : 0,
      };
    });
    const activeIdx = phases.findIndex((p) => p.pct < 100);
    if (activeIdx >= 0) phases[activeIdx].current = true;
    return {
      overallPct: total > 0 ? Math.round((done / total) * 100) : 0,
      ticketsDone: done,
      ticketsTotal: total,
      sourceOfTruth: 'GitHub Milestones',
      phases,
    };
  }

  // 5. Root task.md checklist
  try {
    const taskContent = await readFile(join(repoPath, 'task.md'), 'utf8');
    const parsed = parseCheckboxes(taskContent);
    if (parsed.total > 0) {
      const overallPct = Math.round((parsed.done / parsed.total) * 100);
      return {
        overallPct,
        ticketsDone: parsed.done,
        ticketsTotal: parsed.total,
        sourceOfTruth: 'task.md',
        phases: parsed.phases,
      };
    }
  } catch {
    // No task.md
  }

  // 6. Zero-config fallback: PRs + sessions
  const mergedCount = ctx.mergedPrs.length;
  const openCount = ctx.openPrs.length;
  const activeSessions = ctx.sessions.filter((s) => s.active).length;
  const total = mergedCount + openCount + (openCount === 0 && mergedCount === 0 ? activeSessions : 0);
  const overallPct = total > 0 ? Math.round((mergedCount / total) * 100) : 0;

  return {
    overallPct,
    ticketsDone: mergedCount,
    ticketsTotal: total,
    sourceOfTruth: 'git/PR/session fallback',
    phases: [
      {
        name: '24h Delivery',
        done: mergedCount,
        total,
        pct: overallPct,
        current: true,
      },
    ],
  };
}
