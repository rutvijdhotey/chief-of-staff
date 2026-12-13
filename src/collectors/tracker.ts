import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MergedPrItem, PhaseProgress, PrItem, ProjectProgress, RawSession } from '../types.js';

export interface GhMilestone {
  title: string;
  openIssues: number;
  closedIssues: number;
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
  // 1. docs/TRACKER.md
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

  // 2. docs/plans/*.md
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

  // 3. GitHub Milestones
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

  // 4. Root task.md checklist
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

  // 5. Zero-config fallback: PRs + sessions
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
