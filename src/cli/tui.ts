import type { ProjectSnapshot } from '../types.js';
import { renderCockpit, renderConnectingScreen } from './tui-render.js';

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
  resolveDaemonState?: () => Promise<DaemonConnectionInfo | null>;
  fetchImpl?: typeof fetch;
  stdout?: TuiStdoutLike;
  stdin?: TuiStdinLike;
  openBrowser?: (url: string) => Promise<void>;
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
    });
    stdout.write(`${frame}\n`);
    return;
  }

  let projects: string[] = [opts.initialRepo];
  let activeIndex = 0;
  let currentSnapshot: ProjectSnapshot | null = null;
  let connectionState: 'live' | 'reconnecting' = 'reconnecting';
  let lastError: string | undefined;
  let generation = 0;
  let closing = false;
  let enteredAltScreen = false;
  let activeSseController: AbortController | null = null;
  let activeFetchController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveExit: (() => void) | null = null;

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
    const frame = currentSnapshot
      ? renderCockpit(currentSnapshot, {
          width,
          height,
          projects,
          activeProjectIndex: activeIndex,
          connectionState,
          lastError,
          noColor,
          hyperlinks: !noColor,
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
    connectionState = 'reconnecting';
    renderFrame();
    void refreshActiveRepo(gen).then(() => {
      if (!closing && gen === generation) {
        void connectSse(gen, 0);
      }
    });
  };

  const onKeyData = (chunk: Buffer | string) => {
    const key = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (key === 'q' || key === 'Q' || key === '\x03') {
      cleanup();
      return;
    }
    if (key === 'p' || key === 'P') {
      if (projects.length > 1) {
        activeIndex = (activeIndex + 1) % projects.length;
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
