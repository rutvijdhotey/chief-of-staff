import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import type { ProjectSnapshot, ToolKind } from '../types.js';
import {
  buildSelectableItems,
  filterSnapshotView,
  renderCockpit,
  renderConnectingScreen,
  type HarnessFilter,
  type SelectableItem,
} from './tui-render.js';

const execFileAsync = promisify(execFile);
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
// eslint-disable-next-line no-control-regex
const UNSAFE_PATH_CHARS_RE = /[\x00-\x1f\x7f]/;

export function shellSingleQuote(str: string): string {
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

export interface OpenChatTarget {
  tool: ToolKind;
  sessionId: string;
  repoPath: string;
  deepLink?: string;
}

export interface OpenChatDeps {
  platform?: NodeJS.Platform;
  execFileFn?: (cmd: string, args: string[]) => Promise<unknown>;
  copyFn?: (text: string) => Promise<boolean>;
}

async function defaultCopyToClipboard(text: string): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  try {
    const { spawn } = await import('node:child_process');
    return await new Promise<boolean>((resolve) => {
      const child = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('error', () => resolve(false));
      child.stdin.on('error', () => {});
      child.on('close', (code) => resolve(code === 0));
      child.stdin.end(text);
    });
  } catch {
    return false;
  }
}

export async function openChatSession(
  target: OpenChatTarget,
  deps: OpenChatDeps = {},
): Promise<{ ok: boolean; message: string }> {
  if (typeof target.sessionId !== 'string' || !SAFE_SESSION_ID_RE.test(target.sessionId)) {
    return { ok: false, message: 'Refused to open chat: invalid session ID' };
  }
  if (
    typeof target.repoPath !== 'string' ||
    !target.repoPath ||
    !isAbsolute(target.repoPath) ||
    UNSAFE_PATH_CHARS_RE.test(target.repoPath)
  ) {
    return { ok: false, message: 'Refused to open chat: invalid repository path' };
  }

  const platform = deps.platform ?? process.platform;
  const runExec =
    deps.execFileFn ??
    ((cmd: string, args: string[]) => execFileAsync(cmd, args, { timeout: 5000 }));
  const copy = deps.copyFn ?? defaultCopyToClipboard;

  if (target.tool === 'claude') {
    const resumeCmd = `cd ${shellSingleQuote(target.repoPath)} && claude --resume ${target.sessionId}`;
    if (platform === 'darwin') {
      try {
        await runExec('osascript', [
          '-e',
          'on run argv',
          '-e',
          'tell application "Terminal" to do script (item 1 of argv)',
          '-e',
          'tell application "Terminal" to activate',
          '-e',
          'end run',
          '--',
          resumeCmd,
        ]);
        return { ok: true, message: `Opened Claude session in Terminal (${target.sessionId.slice(0, 8)})` };
      } catch {
        const copied = await copy(resumeCmd);
        return copied
          ? { ok: true, message: 'Copied claude --resume command to clipboard' }
          : { ok: false, message: 'Could not launch Terminal for Claude session' };
      }
    }
    const copied = await copy(resumeCmd);
    return copied
      ? { ok: true, message: 'Copied claude --resume command to clipboard' }
      : { ok: false, message: `Run: ${resumeCmd}` };
  }

  // Antigravity
  const deepLink = `conversation://${target.sessionId}`;
  const copied = await copy(deepLink);
  const opener = platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    await runExec(opener, [deepLink]);
    return {
      ok: true,
      message: copied ? `Opened ${deepLink} (also copied)` : `Opened ${deepLink}`,
    };
  } catch {
    return copied
      ? { ok: true, message: `Copied ${deepLink} to clipboard` }
      : { ok: false, message: `Antigravity link: ${deepLink}` };
  }
}

const MAX_SSE_BUFFER_BYTES = 2 * 1024 * 1024;
const ENTER_ALT_SCREEN = '\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H';
const LEAVE_ALT_SCREEN = '\x1b[?25h\x1b[?1049l';
const HOME_CLEAR = '\x1b[H\x1b[2J';

export interface SseEvent {
  event: string;
  data: string;
}

export class SseEventParser {
  private buffer = '';
  private eventName = 'message';
  private dataLines: string[] = [];
  private dataBytes = 0;
  private droppingEvent = false;

  constructor(
    private readonly onEvent: (ev: SseEvent) => void,
    private readonly maxBytes = MAX_SSE_BUFFER_BYTES,
  ) {}

  push(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > this.maxBytes) {
      this.buffer = '';
      this.eventName = 'message';
      this.dataLines = [];
      this.dataBytes = 0;
      this.droppingEvent = true;
      return;
    }

    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      let line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);

      if (line === '') {
        if (!this.droppingEvent && this.dataLines.length > 0) {
          this.onEvent({
            event: this.eventName,
            data: this.dataLines.join('\n'),
          });
        }
        this.eventName = 'message';
        this.dataLines = [];
        this.dataBytes = 0;
        this.droppingEvent = false;
        continue;
      }

      if (this.droppingEvent || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        this.eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        const val = line.slice(5);
        const text = val.startsWith(' ') ? val.slice(1) : val;
        this.dataBytes += text.length + 1;
        if (this.dataBytes > this.maxBytes) {
          this.dataLines = [];
          this.dataBytes = 0;
          this.droppingEvent = true;
          continue;
        }
        this.dataLines.push(text);
      }
    }
  }
}

export function assertLoopbackDaemonUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid daemon URL: ${rawUrl}`);
  }
  const portNum = Number(parsed.port);
  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '127.0.0.1' ||
    !Number.isInteger(portNum) ||
    portNum < 1 ||
    portNum > 65535 ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`Refusing non-loopback or malformed daemon URL: ${rawUrl}`);
  }
  return `http://127.0.0.1:${portNum}`;
}

export interface TuiStdoutLike {
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write(chunk: string): boolean;
  on(event: 'resize', listener: () => void): unknown;
  off(event: 'resize', listener: () => void): unknown;
}

export interface TuiStdinLike {
  isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  off(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
}

export interface DaemonConnectionInfo {
  daemonUrl: string;
  token: string;
}

export interface RunTerminalCockpitOptions {
  daemonUrl: string;
  token: string;
  initialRepo: string;
  initialHarness?: HarnessFilter;
  initialFeature?: string;
  resolveDaemonState?: () => Promise<DaemonConnectionInfo | null>;
  fetchImpl?: typeof fetch;
  stdout?: TuiStdoutLike;
  stdin?: TuiStdinLike;
  openBrowser?: (url: string) => Promise<void>;
  openChat?: (target: OpenChatTarget) => Promise<{ ok: boolean; message: string }>;
  reconnectDelayMs?: number;
  fetchTimeoutMs?: number;
  noColor?: boolean;
}

class HttpStatusError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function runTerminalCockpit(opts: RunTerminalCockpitOptions): Promise<void> {
  let baseUrl = assertLoopbackDaemonUrl(opts.daemonUrl);
  let activeToken = opts.token;
  const fetchFn = opts.fetchImpl ?? fetch;
  const stdout = opts.stdout ?? process.stdout;
  const stdin = opts.stdin ?? process.stdin;
  const noColor = opts.noColor ?? Boolean(process.env.NO_COLOR);
  const baseReconnectMs = Math.max(20, opts.reconnectDelayMs ?? 1000);
  const fetchTimeoutMs = Math.max(100, opts.fetchTimeoutMs ?? 5000);

  const lifecycle = new AbortController();

  const authHeaders = () => ({
    Authorization: `Bearer ${activeToken}`,
  });

  const makeRequestSignal = (extraSignal?: AbortSignal): AbortSignal => {
    const signals: AbortSignal[] = [lifecycle.signal, AbortSignal.timeout(fetchTimeoutMs)];
    if (extraSignal) signals.push(extraSignal);
    return AbortSignal.any(signals);
  };

  async function reloadDaemonStateIfAvailable(): Promise<boolean> {
    if (!opts.resolveDaemonState) return false;
    try {
      const next = await opts.resolveDaemonState();
      if (!next || !next.token.trim()) return false;
      const validated = assertLoopbackDaemonUrl(next.daemonUrl);
      const changed = validated !== baseUrl || next.token !== activeToken;
      baseUrl = validated;
      activeToken = next.token;
      return changed;
    } catch {
      return false;
    }
  }

  async function fetchProjects(extraSignal?: AbortSignal): Promise<string[]> {
    const res = await fetchFn(`${baseUrl}/api/projects`, {
      headers: authHeaders(),
      redirect: 'error',
      signal: makeRequestSignal(extraSignal),
    });
    if (!res.ok) {
      throw new HttpStatusError(res.status, `Failed to fetch projects (HTTP ${res.status})`);
    }
    const body = (await res.json()) as { projects?: unknown };
    if (Array.isArray(body.projects)) {
      const list = body.projects.filter((p): p is string => typeof p === 'string' && p.length > 0);
      if (list.length > 0) return list;
    }
    return [opts.initialRepo];
  }

  async function fetchSnapshot(
    repoPath: string,
    extraSignal?: AbortSignal,
  ): Promise<ProjectSnapshot> {
    const res = await fetchFn(`${baseUrl}/api/snapshot?repo=${encodeURIComponent(repoPath)}`, {
      headers: authHeaders(),
      redirect: 'error',
      signal: makeRequestSignal(extraSignal),
    });
    if (!res.ok) {
      throw new HttpStatusError(res.status, `Failed to fetch snapshot (HTTP ${res.status})`);
    }
    return (await res.json()) as ProjectSnapshot;
  }

  // Non-TTY fallback: render one clean snapshot frame and exit
  if (!stdout.isTTY) {
    const projects = await fetchProjects().catch(() => [opts.initialRepo]);
    const idx = Math.max(0, projects.indexOf(opts.initialRepo));
    const repo = projects[idx] ?? opts.initialRepo;
    const snap = await fetchSnapshot(repo);
    const frame = renderCockpit(snap, {
      width: stdout.columns ?? 100,
      height: stdout.rows ?? 40,
      projects,
      activeProjectIndex: idx,
      connectionState: 'snapshot',
      noColor,
      hyperlinks: false,
      harnessFilter: opts.initialHarness ?? 'all',
      featureFilter: opts.initialFeature,
    });
    stdout.write(`${frame}\n`);
    return;
  }

  let projects: string[] = [opts.initialRepo];
  let activeIndex = 0;
  let currentSnapshot: ProjectSnapshot | null = null;
  let connectionState: 'live' | 'reconnecting' = 'reconnecting';
  let lastError: string | undefined;
  let statusMessage: string | undefined;
  let selectedIndex = 0;
  let expandedLaneId: string | undefined;
  let harnessFilter: HarnessFilter = opts.initialHarness ?? 'all';
  let featureFilter: string | undefined = opts.initialFeature?.trim() || undefined;
  let showWorkflow = false;
  let generation = 0;
  let closing = false;
  let enteredAltScreen = false;
  let activeSseController: AbortController | null = null;
  let activeFetchController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveExit: (() => void) | null = null;
  const openChatFn = opts.openChat ?? openChatSession;

  const getFilteredSelectable = (): SelectableItem[] => {
    if (!currentSnapshot) return [];
    const filtered = filterSnapshotView(currentSnapshot, { harnessFilter, featureFilter });
    return buildSelectableItems(filtered);
  };

  const clampSelection = (): SelectableItem[] => {
    const items = getFilteredSelectable();
    if (items.length === 0) {
      selectedIndex = 0;
    } else if (selectedIndex >= items.length) {
      selectedIndex = items.length - 1;
    } else if (selectedIndex < 0) {
      selectedIndex = 0;
    }
    return items;
  };

  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const safeWrite = (chunk: string) => {
    try {
      stdout.write(chunk);
    } catch {
      // Ignore EPIPE/closed stdout errors during render/shutdown
    }
  };

  const renderFrame = () => {
    if (closing) return;
    const width = stdout.columns ?? 100;
    const height = stdout.rows ?? 30;
    const items = clampSelection();
    const frame = currentSnapshot
      ? renderCockpit(currentSnapshot, {
          width,
          height,
          projects,
          activeProjectIndex: activeIndex,
          connectionState,
          lastError,
          statusMessage,
          noColor,
          hyperlinks: !noColor,
          selectedIndex: items.length > 0 ? selectedIndex : undefined,
          expandedLaneId,
          harnessFilter,
          featureFilter,
          showWorkflow,
        })
      : renderConnectingScreen(projects[activeIndex] ?? opts.initialRepo, {
          width,
          height,
          projects,
          activeProjectIndex: activeIndex,
          connectionState: 'reconnecting',
          lastError,
          noColor,
        });
    safeWrite(`${HOME_CLEAR}${frame}`);
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const abortSse = () => {
    clearReconnectTimer();
    if (activeSseController) {
      activeSseController.abort();
      activeSseController = null;
    }
  };

  const abortInFlightFetch = () => {
    if (activeFetchController) {
      activeFetchController.abort();
      activeFetchController = null;
    }
  };

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    closing = true;
    lifecycle.abort();
    abortInFlightFetch();
    abortSse();
    stdin.off('data', onKeyData);
    stdout.off('resize', onResize);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
    process.off('exit', cleanup);
    try {
      if (stdin.isTTY) stdin.setRawMode?.(false);
    } catch {
      // Ignore raw mode restore errors on closed TTY
    }
    try {
      stdin.pause();
    } catch {
      // Ignore pause errors
    }
    if (enteredAltScreen) {
      safeWrite(LEAVE_ALT_SCREEN);
    }
    resolveExit?.();
  };

  const onSignal = () => {
    cleanup();
  };

  const onResize = () => {
    renderFrame();
  };

  const refreshActiveRepo = async (expectedGen: number): Promise<void> => {
    abortInFlightFetch();
    const fetchCtrl = new AbortController();
    activeFetchController = fetchCtrl;
    const repo = projects[activeIndex] ?? opts.initialRepo;

    const attemptLoad = async () => {
      const [projList, snap] = await Promise.all([
        fetchProjects(fetchCtrl.signal).catch(() => projects),
        fetchSnapshot(repo, fetchCtrl.signal),
      ]);
      return { projList, snap };
    };

    try {
      let result: { projList: string[]; snap: ProjectSnapshot };
      try {
        result = await attemptLoad();
      } catch (err) {
        if (closing || expectedGen !== generation || fetchCtrl.signal.aborted) return;
        const rotated = await reloadDaemonStateIfAvailable();
        if (!rotated) throw err;
        result = await attemptLoad();
      }

      if (closing || expectedGen !== generation) return;
      if (result.projList.length > 0) {
        projects = result.projList;
        const found = projects.indexOf(repo);
        activeIndex = found >= 0 ? found : 0;
      }
      currentSnapshot = result.snap;
      lastError = undefined;
      renderFrame();
    } catch (err) {
      if (closing || expectedGen !== generation || fetchCtrl.signal.aborted) return;
      connectionState = 'reconnecting';
      lastError = err instanceof Error ? err.message : 'Unable to reach daemon';
      renderFrame();
    }
  };

  const connectSse = async (expectedGen: number, attempt = 0): Promise<void> => {
    if (closing || expectedGen !== generation) return;
    abortSse();
    const controller = new AbortController();
    activeSseController = controller;
    const repo = projects[activeIndex] ?? opts.initialRepo;

    try {
      const res = await fetchFn(`${baseUrl}/api/events?repo=${encodeURIComponent(repo)}`, {
        headers: {
          ...authHeaders(),
          Accept: 'text/event-stream',
        },
        redirect: 'error',
        signal: AbortSignal.any([lifecycle.signal, controller.signal]),
      });

      if (!res.ok || !res.body) {
        throw new HttpStatusError(res.status, `SSE stream failed (HTTP ${res.status})`);
      }

      if (closing || expectedGen !== generation) return;
      connectionState = 'live';
      lastError = undefined;
      renderFrame();

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SseEventParser((ev) => {
        if (closing || expectedGen !== generation) return;
        if (ev.event !== 'snapshot') return;
        try {
          const parsed = JSON.parse(ev.data) as ProjectSnapshot;
          if (parsed && typeof parsed.project === 'string') {
            currentSnapshot = parsed;
            connectionState = 'live';
            lastError = undefined;
            renderFrame();
          }
        } catch {
          // Skip malformed SSE JSON frame cleanly
        }
      });

      while (!closing && expectedGen === generation) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          parser.push(decoder.decode(value, { stream: true }));
        }
      }
    } catch (err) {
      if (closing || expectedGen !== generation || controller.signal.aborted) return;
      connectionState = 'reconnecting';
      lastError = err instanceof Error ? err.message : 'Stream disconnected';
      renderFrame();
    }

    if (closing || expectedGen !== generation) return;
    await reloadDaemonStateIfAvailable();
    connectionState = 'reconnecting';
    renderFrame();
    const delay = Math.min(10_000, baseReconnectMs * 2 ** Math.min(attempt, 4));
    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      void connectSse(expectedGen, attempt + 1);
    }, delay);
  };

  const switchToRepo = () => {
    generation += 1;
    const gen = generation;
    abortInFlightFetch();
    abortSse();
    currentSnapshot = null;
    selectedIndex = 0;
    connectionState = 'reconnecting';
    renderFrame();
    void refreshActiveRepo(gen).then(() => {
      if (!closing && gen === generation) {
        void connectSse(gen, 0);
      }
    });
  };

  async function postDaemonMutation(
    path: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    const attempt = async () => {
      const res = await fetchFn(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          ...authHeaders(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: makeRequestSignal(),
      });
      if (!res.ok) {
        throw new HttpStatusError(res.status, `Action failed (HTTP ${res.status})`);
      }
    };
    try {
      await attempt();
    } catch (err) {
      if (closing) throw err;
      const shouldRetry = !(err instanceof HttpStatusError) || err.status === 401;
      if (!shouldRetry) throw err;
      const rotated = await reloadDaemonStateIfAvailable();
      if (!rotated) throw err;
      await attempt();
    }
  }

  const dismissSelected = async (): Promise<void> => {
    if (!currentSnapshot) return;
    const items = clampSelection();
    const item = items[selectedIndex];
    if (!item) return;
    const gen = generation;
    const repo = currentSnapshot.repoPath;
    try {
      if (item.kind === 'alert') {
        await postDaemonMutation('/api/alerts/dismiss', {
          repo,
          id: item.id,
          fingerprint: item.fingerprint,
        });
        if (closing || gen !== generation) return;
        statusMessage = `Dismissed alert: ${item.label}`;
      } else if (item.kind === 'needsMe') {
        await postDaemonMutation(`/api/needs-me/${encodeURIComponent(item.id)}/dismiss`, {
          repo,
        });
        if (closing || gen !== generation) return;
        statusMessage = `Cleared Needs Me: ${item.label}`;
      } else {
        statusMessage = 'Only Alerts and Needs Me items can be dismissed';
        renderFrame();
        return;
      }
      lastError = undefined;
      renderFrame();
      await refreshActiveRepo(gen);
    } catch (err) {
      if (closing || gen !== generation) return;
      lastError = err instanceof Error ? err.message : 'Failed to dismiss item';
      renderFrame();
    }
  };

  const restoreAllAlerts = async (): Promise<void> => {
    if (!currentSnapshot) return;
    const gen = generation;
    const repo = currentSnapshot.repoPath;
    try {
      await postDaemonMutation('/api/alerts/restore-all', { repo });
      if (closing || gen !== generation) return;
      lastError = undefined;
      statusMessage = 'Restored dismissed alerts';
      renderFrame();
      await refreshActiveRepo(gen);
    } catch (err) {
      if (closing || gen !== generation) return;
      lastError = err instanceof Error ? err.message : 'Failed to restore alerts';
      renderFrame();
    }
  };

  const openSelectedChat = async (): Promise<void> => {
    if (!currentSnapshot) return;
    const items = clampSelection();
    const item = items[selectedIndex];
    if (!item) return;
    if (item.kind === 'alert') {
      statusMessage = 'Press [d] to dismiss alerts, or select a chat row to open';
      renderFrame();
      return;
    }
    const gen = generation;
    const repo = currentSnapshot.repoPath;
    const targetRepoPath =
      item.kind === 'lane' && item.worktreePath && existsSync(item.worktreePath)
        ? item.worktreePath
        : repo;
    try {
      const res = await openChatFn({
        tool: item.tool,
        sessionId: item.sessionId,
        repoPath: targetRepoPath,
        deepLink: item.deepLink,
      });
      if (closing || gen !== generation) return;
      if (res.ok) {
        lastError = undefined;
        statusMessage = res.message;
      } else {
        lastError = res.message;
      }
    } catch (err) {
      if (closing || gen !== generation) return;
      lastError = err instanceof Error ? err.message : 'Failed to open chat';
    }
    renderFrame();
  };

  const onKeyData = (chunk: Buffer | string) => {
    const key = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (key === 'q' || key === 'Q' || key === '\x03') {
      cleanup();
      return;
    }
    if (key === '\x1b[A' || key === '\x1bOA' || key === '\x1b[D' || key === '\x1bOD' || key === 'k' || key === 'K') {
      const items = clampSelection();
      if (items.length > 0) {
        selectedIndex = (selectedIndex - 1 + items.length) % items.length;
        statusMessage = undefined;
        renderFrame();
      }
      return;
    }
    if (key === '\x1b[B' || key === '\x1bOB' || key === '\x1b[C' || key === '\x1bOC' || key === 'j' || key === 'J') {
      const items = clampSelection();
      if (items.length > 0) {
        selectedIndex = (selectedIndex + 1) % items.length;
        statusMessage = undefined;
        renderFrame();
      }
      return;
    }
    if (key === 'l' || key === 'L') {
      const items = clampSelection();
      const item = items[selectedIndex];
      if (item && item.kind === 'lane') {
        expandedLaneId = expandedLaneId === item.id ? undefined : item.id;
        statusMessage = expandedLaneId ? `Expanded trail: ${item.label}` : 'Collapsed lane trail';
        renderFrame();
      }
      return;
    }
    if (key === 'd' || key === 'D' || key === '\x7f' || key === '\x08') {
      void dismissSelected();
      return;
    }
    if (key === 'u' || key === 'U') {
      void restoreAllAlerts();
      return;
    }
    if (key === '\r' || key === '\n') {
      void openSelectedChat();
      return;
    }
    if (key === 'h' || key === 'H') {
      harnessFilter =
        harnessFilter === 'all' ? 'claude' : harnessFilter === 'claude' ? 'agy' : 'all';
      selectedIndex = 0;
      statusMessage = `Harness filter: ${harnessFilter.toUpperCase()}`;
      renderFrame();
      return;
    }
    if (key === 'f' || key === 'F') {
      const phaseNames = Array.from(
        new Set(
          (currentSnapshot?.progress.phases ?? [])
            .map((ph) => ph.name)
            .filter(Boolean),
        ),
      );
      if (phaseNames.length === 0) {
        if (featureFilter) {
          featureFilter = undefined;
          selectedIndex = 0;
          statusMessage = 'Feature filter: ALL';
          renderFrame();
        }
        return;
      }
      if (!featureFilter) {
        featureFilter = phaseNames[0];
      } else {
        const idx = phaseNames.indexOf(featureFilter);
        featureFilter = idx >= 0 && idx + 1 < phaseNames.length ? phaseNames[idx + 1] : undefined;
      }
      selectedIndex = 0;
      statusMessage = featureFilter ? `Feature filter: ${featureFilter}` : 'Feature filter: ALL';
      renderFrame();
      return;
    }
    if (key === 'w' || key === 'W') {
      if (currentSnapshot?.progress.workflowProgress) {
        showWorkflow = !showWorkflow;
        statusMessage = showWorkflow
          ? 'Workflow/side plans: SHOWN'
          : 'Workflow/side plans: HIDDEN';
        renderFrame();
      }
      return;
    }
    if (key === 'p' || key === 'P') {
      if (projects.length > 1) {
        activeIndex = (activeIndex + 1) % projects.length;
        selectedIndex = 0;
        expandedLaneId = undefined;
        featureFilter = undefined;
        showWorkflow = false;
        statusMessage = undefined;
        switchToRepo();
      }
      return;
    }
    if (key === 'r' || key === 'R') {
      void refreshActiveRepo(generation);
      return;
    }
    if (key === 'o' || key === 'O') {
      const repo = projects[activeIndex] ?? opts.initialRepo;
      const targetUrl = `${baseUrl}/?repo=${encodeURIComponent(repo)}`;
      if (opts.openBrowser) {
        void opts.openBrowser(targetUrl).catch(() => {
          // Never crash TUI if browser opener fails
        });
      }
    }
  };

  try {
    safeWrite(ENTER_ALT_SCREEN);
    enteredAltScreen = true;
    if (stdin.isTTY) stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on('data', onKeyData);
    stdout.on('resize', onResize);
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    process.on('SIGHUP', onSignal);
    process.on('exit', cleanup);

    // Immediately render connecting screen so startup never shows a blank terminal
    renderFrame();

    const initialGen = generation;
    try {
      const list = await fetchProjects();
      if (!closing && list.length > 0) {
        projects = list;
        const found = projects.indexOf(opts.initialRepo);
        activeIndex = found >= 0 ? found : 0;
      }
    } catch {
      projects = [opts.initialRepo];
      activeIndex = 0;
    }

    if (!closing) {
      await refreshActiveRepo(initialGen);
    }
    if (!closing) {
      void connectSse(initialGen, 0);
    }
    await exitPromise;
  } finally {
    cleanup();
  }
}
