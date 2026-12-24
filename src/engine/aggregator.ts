import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import chokidar from 'chokidar';
import type { BranchEvidence, HookEvent, ProjectSnapshot, ToolKind } from '../types.js';
import { collectClaudeSessions, encodeClaudeProjectPath } from '../collectors/claude.js';
import { collectAntigravitySessions } from '../collectors/antigravity.js';
import {
  collectGhMilestones,
  collectGitState,
  collectGitWorktrees,
  collectPrs24h,
  defaultExec,
  fetchPrCiStatus,
  mergePullRequest,
  type ExecFn,
} from '../collectors/git-gh.js';
import {
  collectBranchEvidence,
  collectProjectRemote,
  countUnmergedCommits,
  filterExistingRefs,
  type ProjectRemote,
} from '../collectors/project-git.js';
import { detectProjectProgress } from '../collectors/tracker.js';
import {
  collectAccountRollingUsage,
  computeCapacityTelemetry,
  loadCapturedRateLimits,
  loadManualLimits,
  type RollingHarnessUsage,
} from '../collectors/limits.js';
import { loadPricingOverrides } from './pricing.js';
import {
  buildAgentTasks,
  computeEfficiency,
  detectCollisions,
  detectStaleWork,
} from './rework.js';
import { hookBelongsToProject } from './hook-scope.js';
import { buildWorkstreamLanes } from './lanes.js';
import { computeNextMoves, DedupEngine } from './dedup.js';
import {
  MAX_REGISTERED_PROJECTS,
  resolveCanonicalDir,
  saveRegisteredProjects,
} from './registry.js';
import { sendSessionReply } from '../bridge/reply.js';

const GITHUB_CACHE_MS = 20_000;

interface GithubData {
  prs: Awaited<ReturnType<typeof collectPrs24h>>;
  milestones: Awaited<ReturnType<typeof collectGhMilestones>>;
}

function normalizeInitialProjectPath(p: string): string {
  const resolved = resolve(p);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export interface CosAggregatorOptions {
  projects: string[];
  projectsFile?: string;
  cacheDir?: string;
  staleHours?: number;
  antigravityBrainDir?: string;
  claudeProjectsRoot?: string;
  execFn?: ExecFn;
}

export class CosAggregator {
  private readonly projects: string[];
  private readonly projectsFile?: string;
  private readonly cacheDir: string;
  private readonly staleHours: number;
  private readonly antigravityBrainDir: string;
  private readonly claudeProjectsRoot?: string;
  private readonly execFn: ExecFn;
  private readonly githubCache = new Map<
    string,
    { fetchedAtMs: number; slug?: string; data: Promise<GithubData> }
  >();
  /** The GitHub repo each project's PR numbers came from, so a merge hits the same repo. */
  private readonly remoteByProject = new Map<string, ProjectRemote>();
  private readonly dedupEngines = new Map<string, DedupEngine>();
  private readonly lastWorktreesByRepo = new Map<string, string[]>();
  private readonly stoppedSessions = new Map<string, number>();
  private hookEvents: HookEvent[] = [];
  private registryQueue: Promise<unknown> = Promise.resolve();
  private rollingCache?: {
    fetchedAtMs: number;
    data: { claude: RollingHarnessUsage; agy: RollingHarnessUsage };
  };
  private rollingInFlight?: Promise<{ claude: RollingHarnessUsage; agy: RollingHarnessUsage }>;

  constructor(opts: CosAggregatorOptions) {
    this.projects = Array.from(new Set(opts.projects.map(normalizeInitialProjectPath)));
    this.projectsFile = opts.projectsFile;
    this.cacheDir = opts.cacheDir ?? join(homedir(), '.cos-dash');
    this.staleHours = opts.staleHours ?? 16;
    this.antigravityBrainDir =
      opts.antigravityBrainDir ?? join(homedir(), '.gemini', 'antigravity', 'brain');
    this.claudeProjectsRoot = opts.claudeProjectsRoot;
    this.execFn = opts.execFn ?? defaultExec;
  }

  private async currentBranch(repoPath: string): Promise<string> {
    try {
      const res = await this.execFn('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath });
      return res.stdout.trim() || 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** Snapshots can run every few seconds while chats write; GitHub does not need asking each time. */
  private githubData(target: string, slug: string | undefined): Promise<GithubData> {
    const now = Date.now();
    const cached = this.githubCache.get(target);
    if (cached && cached.slug === slug && now - cached.fetchedAtMs < GITHUB_CACHE_MS) {
      return cached.data;
    }
    const data = Promise.all([
      collectPrs24h(target, this.execFn, new Date(now), slug),
      collectGhMilestones(target, this.execFn, slug),
    ]).then(([prs, milestones]) => ({ prs, milestones }));
    this.githubCache.set(target, { fetchedAtMs: now, slug, data });
    return data;
  }

  private async collectLaneEvidence(
    target: string,
    baseRefs: string[],
    sessionBranches: Array<string | undefined>,
  ): Promise<Map<string, BranchEvidence>> {
    const names = new Set(sessionBranches.filter((b): b is string => Boolean(b)));
    const branches = await collectBranchEvidence(target, baseRefs, this.execFn, names);
    for (const name of names) {
      const ev = branches.get(name);
      if (!ev?.remoteGone || ev.merged) continue;
      ev.unmergedCommits = await countUnmergedCommits(target, name, baseRefs, this.execFn);
    }
    return branches;
  }

  private enqueueRegistryOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.registryQueue.then(fn, fn);
    this.registryQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  listProjects(): string[] {
    return [...this.projects];
  }

  async registerProject(
    repoPath: string,
  ): Promise<{ ok: boolean; repoPath?: string; projects: string[]; error?: string }> {
    return this.enqueueRegistryOp(async () => {
      const canonical = await resolveCanonicalDir(repoPath);
      if (!canonical) {
        return {
          ok: false,
          projects: this.listProjects(),
          error: 'Path does not exist or is not a directory',
        };
      }
      if (!this.projects.includes(canonical)) {
        if (this.projects.length >= MAX_REGISTERED_PROJECTS) {
          return {
            ok: false,
            projects: this.listProjects(),
            error: `Maximum registered projects reached (${MAX_REGISTERED_PROJECTS})`,
          };
        }
        const nextProjects = [...this.projects, canonical];
        if (this.projectsFile) {
          await saveRegisteredProjects(this.projectsFile, nextProjects);
        }
        this.projects.push(canonical);
      }
      return { ok: true, repoPath: canonical, projects: this.listProjects() };
    });
  }

  async unregisterProject(
    repoPath: string,
  ): Promise<{ ok: boolean; repoPath?: string; projects: string[]; error?: string }> {
    return this.enqueueRegistryOp(async () => {
      if (!repoPath || typeof repoPath !== 'string') {
        return { ok: false, projects: this.listProjects(), error: 'Missing repoPath' };
      }
      const canonical = (await resolveCanonicalDir(repoPath)) ?? resolve(repoPath);
      const idx = this.projects.indexOf(canonical);
      if (idx < 0) {
        return { ok: false, projects: this.listProjects(), error: 'Project is not registered' };
      }
      if (this.projects.length <= 1) {
        return {
          ok: false,
          projects: this.listProjects(),
          error: 'Cannot remove the last registered project',
        };
      }
      const nextProjects = this.projects.filter((_, i) => i !== idx);
      if (this.projectsFile) {
        await saveRegisteredProjects(this.projectsFile, nextProjects);
      }
      this.projects.splice(idx, 1);
      this.dedupEngines.delete(canonical);
      return { ok: true, repoPath: canonical, projects: this.listProjects() };
    });
  }

  private getDedupEngine(repoPath: string): DedupEngine {
    const resolved = normalizeInitialProjectPath(repoPath);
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
    const cutoff = Date.now() - 15 * 60 * 1000;
    this.hookEvents = this.hookEvents.filter((e) => {
      const ts = Date.parse(e.timestamp);
      if (!Number.isFinite(ts) || ts < cutoff) return false;
      // A Stop hook clears any earlier pending permission/notification hooks for the same session
      if (ev.event === 'Stop' && e.sessionId === ev.sessionId) return false;
      return true;
    });
    if (ev.event === 'Stop') {
      const stopTs = Date.parse(ev.timestamp);
      const now = Date.now();
      this.stoppedSessions.set(ev.sessionId, Number.isFinite(stopTs) ? stopTs : now);
      const stopCutoff = now - 24 * 60 * 60 * 1000;
      for (const [sid, ts] of this.stoppedSessions.entries()) {
        if (ts < stopCutoff) this.stoppedSessions.delete(sid);
      }
    } else {
      this.stoppedSessions.delete(ev.sessionId);
      this.hookEvents.push(ev);
    }
    if (this.hookEvents.length > 100) {
      this.hookEvents = this.hookEvents.slice(-100);
    }
  }

  async getSnapshot(repoPath?: string): Promise<ProjectSnapshot> {
    const target = normalizeInitialProjectPath(repoPath ?? this.projects[0] ?? process.cwd());

    const [worktrees, checkedOut] = await Promise.all([
      collectGitWorktrees(target, this.execFn),
      this.currentBranch(target),
    ]);
    this.lastWorktreesByRepo.set(
      target,
      worktrees.filter((w) => !w.isMain).map((w) => w.path),
    );
    const remote = await collectProjectRemote(target, checkedOut, this.execFn);
    this.remoteByProject.set(target, remote);
    const { defaultBranch } = remote;
    const [claudeSessions, agySessions, github] =
      await Promise.all([
        collectClaudeSessions(target, {
          claudeProjectsRoot: this.claudeProjectsRoot,
          worktrees,
        }),
        collectAntigravitySessions(target),
        this.githubData(target, remote.slug),
      ]);
    const { prs: prData, milestones: ghMilestones } = github;

    // Branches that PRs merge into are base branches too, whatever is checked out here.
    const prBases = Array.from(
      new Set(prData.mergedRecent.flatMap((p) => (p.baseBranch ? [p.baseBranch] : []))),
    ).filter((b) => !b.includes('/'));
    const baseRefs = Array.from(
      new Set([
        ...remote.baseRefs,
        ...(await filterExistingRefs(
          target,
          remote.remote ? prBases.map((b) => `refs/remotes/${remote.remote}/${b}`) : [],
          this.execFn,
        )),
      ]),
    );
    const gitState = await collectGitState(target, this.execFn, baseRefs);

    const sessions = [...claudeSessions, ...agySessions].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );

    const progress = await detectProjectProgress(target, {
      ghMilestones,
      openPrs: prData.open,
      mergedPrs: prData.merged,
      sessions,
    });

    const {
      alerts: collisionAlerts,
      collidingFiles,
      collidingSessionIds,
    } = detectCollisions(sessions);
    const staleAlerts = detectStaleWork({
      openPrs: prData.open,
      lastCommitIso: gitState.lastCommitIso,
      staleHours: this.staleHours,
    });
    const trackerAlerts = (progress.alerts ?? []).slice(0, 10);
    const seenAlerts = new Set<string>();
    const rawAlerts = [...collisionAlerts, ...trackerAlerts, ...staleAlerts].filter((a) => {
      if (seenAlerts.has(a.id)) return false;
      seenAlerts.add(a.id);
      return true;
    });

    const pricingOverrides = await loadPricingOverrides();
    const nowMs = Date.now();
    const cacheAge = this.rollingCache ? nowMs - this.rollingCache.fetchedAtMs : -1;
    const rollingPromise =
      this.rollingCache && cacheAge >= 0 && cacheAge < 30_000
        ? Promise.resolve(this.rollingCache.data)
        : (this.rollingInFlight ??= collectAccountRollingUsage({
            nowMs,
            claudeProjectsRoot: this.claudeProjectsRoot,
            antigravityBrainDir: this.antigravityBrainDir,
            pricingOverrides,
          })
            .then((data) => {
              this.rollingCache = { fetchedAtMs: Date.now(), data };
              return data;
            })
            .finally(() => {
              this.rollingInFlight = undefined;
            }));
    const [capturedLimits, manualLimits, rolling] = await Promise.all([
      loadCapturedRateLimits(join(this.cacheDir, 'rate-limits.json')),
      loadManualLimits(join(this.cacheDir, 'limits.json')),
      rollingPromise,
    ]);
    const capacity = computeCapacityTelemetry({
      nowMs,
      captured: capturedLimits,
      manualLimits,
      rolling,
    });
    const telemetry = computeEfficiency(sessions, prData.merged.length, new Date(nowMs), pricingOverrides);
    const allAgents = buildAgentTasks(
      sessions,
      collidingFiles,
      collidingSessionIds,
      pricingOverrides,
      capturedLimits?.sessionContextWindows,
      sessions.length,
    );
    const agents = allAgents
      .filter((a) => !a.updatedAt || nowMs - Date.parse(a.updatedAt) <= 24 * 60 * 60 * 1000)
      .slice(0, 12);

    const branches = await this.collectLaneEvidence(
      target,
      baseRefs,
      sessions.map((s) => s.branch),
    );
    const stoppedSessionIds = new Set<string>();
    for (const s of sessions) {
      const stoppedAt = this.stoppedSessions.get(s.id);
      if (stoppedAt === undefined) continue;
      const updatedMs = Date.parse(s.updatedAt);
      if (!Number.isFinite(updatedMs) || stoppedAt >= updatedMs - 5_000) {
        stoppedSessionIds.add(s.id);
      }
    }

    const laneInput = {
      sessions,
      agents: allAgents,
      worktrees,
      defaultBranch,
      baseBranches: prBases,
      stoppedSessionIds,
      mergedPrs: prData.mergedRecent,
      branches,
      nowMs,
    };
    const initialLanes = buildWorkstreamLanes(laneInput);

    const hookScope = {
      target,
      worktreePaths: worktrees.filter((w) => !w.isMain).map((w) => w.path),
      sessionIds: new Set(sessions.map((s) => s.id)),
      otherProjects: this.projects.filter((p) => p !== target),
    };
    const scopedHooks = this.hookEvents.filter((ev) =>
      hookBelongsToProject(
        ev.repoPath ? { ...ev, repoPath: normalizeInitialProjectPath(ev.repoPath) } : ev,
        hookScope,
      ),
    );
    const dedup = this.getDedupEngine(target);
    const alerts = await dedup.filterAlerts(rawAlerts);
    const { needsMe, autoResolved } = await dedup.evaluate({
      sessions,
      mergedPrs: prData.merged,
      hookEvents: scopedHooks,
      nowMs,
      supersededSessionIds: initialLanes.supersededSessionIds,
    });

    const waitingSessionIds = new Set(needsMe.map((nm) => nm.sessionId));
    const { lanes, finishedLanes, parkedLanes, standaloneAgents } =
      waitingSessionIds.size > 0
        ? buildWorkstreamLanes({ ...laneInput, waitingSessionIds })
        : initialLanes;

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
      lanes,
      finishedLanes,
      parkedLanes,
      standaloneAgents,
      alerts,
      moves,
      progress,
      telemetry,
      capacity,
    };
  }

  async mergePr(
    repoPath: string,
    prNumber: number,
    force: boolean,
  ): Promise<{ ok: boolean; status: number; message: string }> {
    const target = normalizeInitialProjectPath(repoPath);
    const { slug } =
      this.remoteByProject.get(target) ??
      (await collectProjectRemote(target, await this.currentBranch(target), this.execFn));
    const ciStatus = await fetchPrCiStatus(target, prNumber, this.execFn, slug);
    if (ciStatus === null && !force) {
      return {
        ok: false,
        status: 503,
        message: 'Unable to verify PR CI status via gh; refusing unforced merge (fail-closed).',
      };
    }
    const result = await mergePullRequest(target, prNumber, {
      ciStatus: ciStatus ?? 'fail',
      force,
      execFn: this.execFn,
      slug,
    });
    this.githubCache.delete(target);
    return result;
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

  async dismissAlert(repoPath: string, id: string, fingerprint: string): Promise<void> {
    await this.getDedupEngine(repoPath).dismissAlert(id, fingerprint);
  }

  async restoreAllAlerts(repoPath: string): Promise<void> {
    await this.getDedupEngine(repoPath).restoreAllAlerts();
  }

  async restoreAutoResolved(repoPath: string, id: string): Promise<void> {
    await this.getDedupEngine(repoPath).restoreAutoResolved(id);
  }

  getWatchPaths(repoPath: string): string[] {
    const target = resolve(repoPath);
    const watchPaths: string[] = [];

    const claudeRoot = this.claudeProjectsRoot ?? join(homedir(), '.claude', 'projects');
    const encodedMain = encodeClaudeProjectPath(target);
    const seenWatch = new Set<string>();
    const addWatch = (p: string) => {
      if (!seenWatch.has(p) && existsSync(p)) {
        seenWatch.add(p);
        watchPaths.push(p);
      }
    };
    addWatch(join(claudeRoot, encodedMain));
    for (const wtPath of this.lastWorktreesByRepo.get(target) ?? []) {
      addWatch(join(claudeRoot, encodeClaudeProjectPath(wtPath)));
    }

    const wtPrefix = `${encodedMain}--claude-worktrees-`;
    if (existsSync(claudeRoot)) {
      try {
        for (const entry of readdirSync(claudeRoot)) {
          if (entry.startsWith(wtPrefix)) {
            addWatch(join(claudeRoot, entry));
          }
        }
      } catch {
        // ignore unreadable projects root
      }
    }

    const docsDir = join(target, 'docs');
    if (existsSync(docsDir)) watchPaths.push(docsDir);

    if (existsSync(this.antigravityBrainDir)) {
      watchPaths.push(this.antigravityBrainDir);
    }

    return watchPaths;
  }

  watch(repoPath: string, onChange: () => void): () => void {
    const watchPaths = this.getWatchPaths(repoPath);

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
