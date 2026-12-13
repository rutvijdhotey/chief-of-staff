import type { ProjectSnapshot } from '../types.js';
import { renderCockpit } from './tui-render.js';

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

  constructor(private readonly onEvent: (ev: SseEvent) => void) {}

  push(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_SSE_BUFFER_BYTES) {
      // Drop oversized runaway buffer safely
      this.buffer = '';
      this.eventName = 'message';
      this.dataLines = [];
      return;
    }

    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      let line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);

      if (line === '') {
        if (this.dataLines.length > 0) {
          this.onEvent({
            event: this.eventName,
            data: this.dataLines.join('\n'),
          });
        }
        this.eventName = 'message';
        this.dataLines = [];
        continue;
      }

      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        this.eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        const val = line.slice(5);
        this.dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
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

export interface RunTerminalCockpitOptions {
  daemonUrl: string;
  token: string;
  initialRepo: string;
  fetchImpl?: typeof fetch;
  stdout?: TuiStdoutLike;
  stdin?: TuiStdinLike;
  openBrowser?: (url: string) => Promise<void>;
  reconnectDelayMs?: number;
  noColor?: boolean;
}

export async function runTerminalCockpit(opts: RunTerminalCockpitOptions): Promise<void> {
  const baseUrl = assertLoopbackDaemonUrl(opts.daemonUrl);
  const fetchFn = opts.fetchImpl ?? fetch;
  const stdout = opts.stdout ?? process.stdout;
  const stdin = opts.stdin ?? process.stdin;
  const noColor = opts.noColor ?? Boolean(process.env.NO_COLOR);
  const baseReconnectMs = Math.max(20, opts.reconnectDelayMs ?? 1000);

  const authHeaders = {
    Authorization: `Bearer ${opts.token}`,
  };

  async function fetchProjects(signal?: AbortSignal): Promise<string[]> {
    const res = await fetchFn(`${baseUrl}/api/projects`, {
      headers: authHeaders,
      redirect: 'error',
      signal,
    });
    if (!res.ok) throw new Error(`Failed to fetch projects (HTTP ${res.status})`);
    const body = (await res.json()) as { projects?: unknown };
    if (Array.isArray(body.projects)) {
      const list = body.projects.filter((p): p is string => typeof p === 'string' && p.length > 0);
      if (list.length > 0) return list;
    }
    return [opts.initialRepo];
  }

  async function fetchSnapshot(repoPath: string, signal?: AbortSignal): Promise<ProjectSnapshot> {
    const res = await fetchFn(`${baseUrl}/api/snapshot?repo=${encodeURIComponent(repoPath)}`, {
      headers: authHeaders,
      redirect: 'error',
      signal,
    });
    if (!res.ok) throw new Error(`Failed to fetch snapshot (HTTP ${res.status})`);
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
  let activeSseController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveExit: (() => void) | null = null;

  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const renderFrame = () => {
    if (closing || !currentSnapshot) return;
    const frame = renderCockpit(currentSnapshot, {
      width: stdout.columns ?? 100,
      height: stdout.rows ?? 30,
      projects,
      activeProjectIndex: activeIndex,
      connectionState,
      lastError,
      noColor,
      hyperlinks: !noColor,
    });
    stdout.write(`${HOME_CLEAR}${frame}`);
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

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    closing = true;
    abortSse();
    stdin.off('data', onKeyData);
    stdout.off('resize', onResize);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    try {
      if (stdin.isTTY) stdin.setRawMode?.(false);
    } catch {
      // Ignore raw mode restore errors on closed TTY
    }
    stdin.pause();
    stdout.write(LEAVE_ALT_SCREEN);
    resolveExit?.();
  };

  const onSignal = () => {
    cleanup();
  };

  const onResize = () => {
    renderFrame();
  };

  const refreshActiveRepo = async (expectedGen: number) => {
    const repo = projects[activeIndex] ?? opts.initialRepo;
    try {
      const [projList, snap] = await Promise.all([
        fetchProjects().catch(() => projects),
        fetchSnapshot(repo),
      ]);
      if (closing || expectedGen !== generation) return;
      if (projList.length > 0) {
        projects = projList;
        const found = projects.indexOf(repo);
        activeIndex = found >= 0 ? found : 0;
      }
      currentSnapshot = snap;
      lastError = undefined;
      renderFrame();
    } catch (err) {
      if (closing || expectedGen !== generation) return;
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
          ...authHeaders,
          Accept: 'text/event-stream',
        },
        redirect: 'error',
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`SSE stream failed (HTTP ${res.status})`);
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
    abortSse();
    connectionState = 'reconnecting';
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

  stdout.write(ENTER_ALT_SCREEN);
  if (stdin.isTTY) stdin.setRawMode?.(true);
  stdin.resume();
  stdin.on('data', onKeyData);
  stdout.on('resize', onResize);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const initialGen = generation;
    try {
      const list = await fetchProjects();
      if (list.length > 0) {
        projects = list;
        const found = projects.indexOf(opts.initialRepo);
        activeIndex = found >= 0 ? found : 0;
      }
    } catch {
      projects = [opts.initialRepo];
      activeIndex = 0;
    }

    await refreshActiveRepo(initialGen);
    if (!closing) {
      void connectSse(initialGen, 0);
    }
    await exitPromise;
  } finally {
    cleanup();
  }
}
