import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import chokidar from 'chokidar';
import type { HookEvent, ProjectSnapshot, ToolKind } from '../types.js';
import { collectClaudeSessions, encodeClaudeProjectPath } from '../collectors/claude.js';
import { collectAntigravitySessions } from '../collectors/antigravity.js';
import { collectGitState, collectPrs24h, fetchPrCiStatus, mergePullRequest } from '../collectors/git-gh.js';
import { detectProjectProgress } from '../collectors/tracker.js';
import {
  buildAgentTasks,
  computeEfficiency,
  detectCollisions,
  detectStaleWork,
} from './rework.js';
import { computeNextMoves, DedupEngine } from './dedup.js';
import { sendSessionReply } from '../bridge/reply.js';

export interface CosAggregatorOptions {
  projects: string[];
  cacheDir?: string;
  staleHours?: number;
}

export class CosAggregator {
  private readonly projects: string[];
  private readonly cacheDir: string;
  private readonly staleHours: number;
  private readonly dedupEngines = new Map<string, DedupEngine>();
  private hookEvents: HookEvent[] = [];

  constructor(opts: CosAggregatorOptions) {
    this.projects = opts.projects.map((p) => resolve(p));
    this.cacheDir = opts.cacheDir ?? join(homedir(), '.cos-dash');
    this.staleHours = opts.staleHours ?? 16;
  }

  listProjects(): string[] {
    return [...this.projects];
  }

  private getDedupEngine(repoPath: string): DedupEngine {
    const resolved = resolve(repoPath);
    let engine = this.dedupEngines.get(resolved);
    if (!engine) {
      const hash = createHash('sha256').update(resolved).digest('hex').slice(0, 12);
      engine = new DedupEngine({
        cachePath: join(this.cacheDir, `dedup-${hash}.json`),
      });
      this.dedupEngines.set(resolved, engine);
    }
    return engine;
  }

  ingestHookEvent(ev: HookEvent): void {
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    this.hookEvents = this.hookEvents.filter((e) => {
      const ts = Date.parse(e.timestamp);
      return Number.isFinite(ts) && ts >= cutoff;
    });
    this.hookEvents.push(ev);
    if (this.hookEvents.length > 100) {
      this.hookEvents = this.hookEvents.slice(-100);
    }
  }

  async getSnapshot(repoPath?: string): Promise<ProjectSnapshot> {
    const target = resolve(repoPath ?? this.projects[0] ?? process.cwd());

    const [claudeSessions, agySessions, gitState, prData] = await Promise.all([
      collectClaudeSessions(target),
      collectAntigravitySessions(target),
      collectGitState(target),
      collectPrs24h(target),
    ]);

    const sessions = [...claudeSessions, ...agySessions].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );

    const progress = await detectProjectProgress(target, {
      openPrs: prData.open,
      mergedPrs: prData.merged,
      sessions,
    });

    const { alerts: collisionAlerts, collidingFiles } = detectCollisions(sessions);
    const staleAlerts = detectStaleWork({
      openPrs: prData.open,
      lastCommitIso: gitState.lastCommitIso,
      staleHours: this.staleHours,
    });
    const alerts = [...collisionAlerts, ...staleAlerts];

    const telemetry = computeEfficiency(sessions, prData.merged.length);
    const agents = buildAgentTasks(sessions, collidingFiles);

    const scopedHooks = this.hookEvents.filter(
      (ev) => !ev.repoPath || resolve(ev.repoPath) === target,
    );
    const dedup = this.getDedupEngine(target);
    const { needsMe, autoResolved } = await dedup.evaluate({
      sessions,
      mergedPrs: prData.merged,
      hookEvents: scopedHooks,
    });

    const moves = computeNextMoves({
      needsMe,
      openPrs: prData.open,
      alerts,
    });

    return {
      project: basename(target),
      repoPath: target,
      branch: gitState.branch,
      generatedAt: new Date().toISOString(),
      ghAvailable: prData.ghAvailable,
      needsMe,
      autoResolved,
      prsOpen: prData.open,
      prsMerged: prData.merged,
      agents,
      alerts,
      moves,
      progress,
      telemetry,
    };
  }

  async mergePr(
    repoPath: string,
    prNumber: number,
    force: boolean,
  ): Promise<{ ok: boolean; status: number; message: string }> {
    const target = resolve(repoPath);
    const ciStatus = await fetchPrCiStatus(target, prNumber);
    if (ciStatus === null && !force) {
      return {
        ok: false,
        status: 503,
        message: 'Unable to verify PR CI status via gh; refusing unforced merge (fail-closed).',
      };
    }
    return mergePullRequest(target, prNumber, { ciStatus: ciStatus ?? 'fail', force });
  }

  async replyToSession(
    repoPath: string,
    opts: {
      tool: ToolKind;
      sessionId: string;
      text: string;
      itemId?: string;
      question?: string;
      ticket?: string;
      mode?: 'reply' | 'spawn_followup';
    },
  ): Promise<{
    ok: boolean;
    mode: 'resumed' | 'deeplink_copy' | 'spawned';
    deepLink?: string;
    output?: string;
    error?: string;
  }> {
    const target = resolve(repoPath);
    const result = await sendSessionReply({
      tool: opts.tool,
      sessionId: opts.sessionId,
      repoPath: target,
      text: opts.text,
      mode: opts.mode,
    });
    if (result.ok && opts.itemId && opts.question) {
      await this.getDedupEngine(target).recordUserAnswer(
        opts.itemId,
        opts.question,
        opts.text,
        opts.ticket,
      );
    }
    return result;
  }

  async dismissNeedsMe(repoPath: string, id: string): Promise<void> {
    await this.getDedupEngine(repoPath).dismissNeedsMe(id);
  }

  async restoreAutoResolved(repoPath: string, id: string): Promise<void> {
    await this.getDedupEngine(repoPath).restoreAutoResolved(id);
  }

  watch(repoPath: string, onChange: () => void): () => void {
    const target = resolve(repoPath);
    const watchPaths: string[] = [];

    const claudeDir = join(
      homedir(),
      '.claude',
      'projects',
      encodeClaudeProjectPath(target),
    );
    if (existsSync(claudeDir)) watchPaths.push(claudeDir);

    const docsDir = join(target, 'docs');
    if (existsSync(docsDir)) watchPaths.push(docsDir);

    if (watchPaths.length === 0) {
      return () => {};
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    const trigger = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onChange();
      }, 350);
    };

    const watcher = chokidar.watch(watchPaths, {
      ignoreInitial: true,
      depth: 2,
      awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    });
    watcher.on('add', trigger);
    watcher.on('change', trigger);
    watcher.on('unlink', trigger);

    return () => {
      if (timer) clearTimeout(timer);
      void watcher.close();
    };
  }
}
