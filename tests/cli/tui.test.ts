import { EventEmitter } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  assertLoopbackDaemonUrl,
  openChatSession,
  runTerminalCockpit,
  SseEventParser,
} from '../../src/cli/tui.js';
import type { ProjectSnapshot } from '../../src/types.js';

function makeSnapshot(project = 'chief-of-staff', repoPath = '/tmp/cos'): ProjectSnapshot {
  return {
    project,
    repoPath,
    branch: 'main',
    generatedAt: '2026-12-13T18:30:00.000Z',
    ghAvailable: true,
    needsMe: [],
    autoResolved: [],
    prsOpen: [],
    prsMerged: [],
    agents: [],
    alerts: [],
    moves: [],
    progress: {
      overallPct: 50,
      ticketsDone: 1,
      ticketsTotal: 2,
      sourceOfTruth: 'docs/TRACKER.md',
      phases: [],
    },
    telemetry: {
      spend24h: '$0.10',
      tokens24h: '10k',
      claudeSpend: '$0.10',
      agySpend: '$0.00',
      costPerPr: '$0.10',
      costDelta: '0%',
      efficiencyPct: 100,
      reworkPct: 0,
      thrashCallouts: [],
    },
  };
}

class FakeStdout extends EventEmitter {
  isTTY: boolean;
  columns: number;
  rows: number;
  chunks: string[] = [];

  constructor(opts: { isTTY: boolean; columns?: number; rows?: number }) {
    super();
    this.isTTY = opts.isTTY;
    this.columns = opts.columns ?? 120;
    this.rows = opts.rows ?? 32;
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  get output(): string {
    return this.chunks.join('');
  }
}

class FakeStdin extends EventEmitter {
  isTTY = true;
  rawModeHistory: boolean[] = [];
  paused = false;

  setRawMode(flag: boolean): void {
    this.rawModeHistory.push(flag);
  }

  resume(): void {
    this.paused = false;
  }

  pause(): void {
    this.paused = true;
  }
}

describe('SseEventParser', () => {
  it('parses chunked SSE frames, ignores ping comments, and handles CRLF', () => {
    const events: Array<{ event: string; data: string }> = [];
    const parser = new SseEventParser((ev) => events.push(ev));

    parser.push(': ping\r\n\r\n');
    parser.push('event: snap');
    parser.push('shot\ndata: {"project":"cos"');
    parser.push('}\n\n');

    expect(events).toEqual([{ event: 'snapshot', data: '{"project":"cos"}' }]);
  });

  it('drops oversized multi-line data accumulation and resumes cleanly on next event', () => {
    const events: Array<{ event: string; data: string }> = [];
    const parser = new SseEventParser((ev) => events.push(ev), 40);

    parser.push('event: snapshot\n');
    parser.push('data: 0123456789012345678901234\n');
    parser.push('data: 0123456789012345678901234\n');
    parser.push('\n');
    parser.push('event: snapshot\ndata: {"ok":true}\n\n');

    expect(events).toEqual([{ event: 'snapshot', data: '{"ok":true}' }]);
  });
});

describe('assertLoopbackDaemonUrl', () => {
  it('accepts strict 127.0.0.1 loopback URLs and rejects remote or credentialed URLs', () => {
    expect(assertLoopbackDaemonUrl('http://127.0.0.1:4848')).toBe('http://127.0.0.1:4848');
    expect(assertLoopbackDaemonUrl('http://127.0.0.1:4848/')).toBe('http://127.0.0.1:4848');
    expect(() => assertLoopbackDaemonUrl('http://evil.com:4848')).toThrow();
    expect(() => assertLoopbackDaemonUrl('https://127.0.0.1:4848')).toThrow();
    expect(() => assertLoopbackDaemonUrl('http://user:pass@127.0.0.1:4848')).toThrow();
  });
});

describe('runTerminalCockpit', () => {
  it('renders a single snapshot frame and exits without alt-screen when stdout is not a TTY', async () => {
    const stdout = new FakeStdout({ isTTY: false, columns: 100, rows: 30 });
    const stdin = new FakeStdin();
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/cos'] }), { status: 200 });
      }
      if (s.includes('/api/snapshot')) {
        return new Response(JSON.stringify(makeSnapshot('chief-of-staff', '/tmp/cos')), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${s}`);
    });

    await runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'secret-token',
      initialRepo: '/tmp/cos',
      fetchImpl: fetchMock as unknown as typeof fetch,
      stdout,
      stdin,
    });

    expect(stdout.output).toContain('chief-of-staff');
    expect(stdout.output).toContain('SNAPSHOT');
    expect(stdout.output).not.toContain('\x1b[?1049h');
    expect(stdin.rawModeHistory).toEqual([]);
  });

  it('handles live SSE snapshots, skips malformed JSON, supports p/o/r/q keys, and restores terminal', async () => {
    const stdout = new FakeStdout({ isTTY: true, columns: 120, rows: 32 });
    const stdin = new FakeStdin();
    const openBrowser = vi.fn(async () => {});
    const encoder = new TextEncoder();

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/cos', '/tmp/other'] }), {
          status: 200,
        });
      }
      if (s.includes('/api/snapshot')) {
        const isOther = s.includes(encodeURIComponent('/tmp/other'));
        return new Response(
          JSON.stringify(
            isOther ? makeSnapshot('other-repo', '/tmp/other') : makeSnapshot('chief-of-staff', '/tmp/cos'),
          ),
          { status: 200 },
        );
      }
      if (s.includes('/api/events')) {
        const isOther = s.includes(encodeURIComponent('/tmp/other'));
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            // Send malformed frame first, then valid frame
            controller.enqueue(encoder.encode('event: snapshot\ndata: {bad-json\n\n'));
            const snap = isOther
              ? makeSnapshot('other-repo-live', '/tmp/other')
              : makeSnapshot('cos-live', '/tmp/cos');
            controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`));
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.close();
              } catch {
                // already closed
              }
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      throw new Error(`Unexpected URL: ${s}`);
    });

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'secret-token',
      initialRepo: '/tmp/cos',
      fetchImpl: fetchMock as unknown as typeof fetch,
      stdout,
      stdin,
      openBrowser,
      reconnectDelayMs: 50,
    });

    // Wait for initial SSE frame
    await vi.waitFor(() => {
      expect(stdout.output).toContain('cos-live');
    });

    // Press 'p' to cycle to /tmp/other
    stdin.emit('data', Buffer.from('p'));
    await vi.waitFor(() => {
      expect(stdout.output).toContain('other-repo-live');
    });

    // Press 'o' to open interactive browser for /tmp/other
    stdin.emit('data', Buffer.from('o'));
    await vi.waitFor(() => {
      expect(openBrowser).toHaveBeenCalledWith(
        `http://127.0.0.1:4848/?repo=${encodeURIComponent('/tmp/other')}`,
      );
    });

    // Press 'q' to exit cleanly
    stdin.emit('data', Buffer.from('q'));
    await runPromise;

    expect(stdout.output).toContain('\x1b[?1049h');
    expect(stdout.output.endsWith('\x1b[?25h\x1b[?1049l')).toBe(true);
    expect(stdin.rawModeHistory).toEqual([true, false]);
    expect(stdin.paused).toBe(true);
  });

  it('shows reconnecting state when SSE drops and recovers cleanly on retry', async () => {
    const stdout = new FakeStdout({ isTTY: true, columns: 100, rows: 30 });
    const stdin = new FakeStdin();
    const encoder = new TextEncoder();
    let sseAttempts = 0;

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/cos'] }), { status: 200 });
      }
      if (s.includes('/api/snapshot')) {
        return new Response(JSON.stringify(makeSnapshot('cos', '/tmp/cos')), { status: 200 });
      }
      if (s.includes('/api/events')) {
        sseAttempts += 1;
        if (sseAttempts === 1) {
          throw new Error('ECONNRESET');
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `event: snapshot\ndata: ${JSON.stringify(makeSnapshot('cos-recovered', '/tmp/cos'))}\n\n`,
              ),
            );
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.close();
              } catch {
                // already closed
              }
            });
          },
        });
        return new Response(stream, { status: 200 });
      }
      throw new Error(`Unexpected URL: ${s}`);
    });

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'secret-token',
      initialRepo: '/tmp/cos',
      fetchImpl: fetchMock as unknown as typeof fetch,
      stdout,
      stdin,
      reconnectDelayMs: 20,
    });

    await vi.waitFor(() => {
      expect(stdout.output).toContain('RECONNECTING');
      expect(stdout.output).toContain('cos-recovered');
    });

    stdin.emit('data', Buffer.from('\x03')); // Ctrl+C
    await runPromise;

    expect(stdout.output.endsWith('\x1b[?25h\x1b[?1049l')).toBe(true);
  });

  it('renders RECONNECTING screen on initial fetch failure, supports r/resize, and restores on SIGINT', async () => {
    const stdout = new FakeStdout({ isTTY: true, columns: 120, rows: 32 });
    const stdin = new FakeStdin();
    let snapCalls = 0;

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/cos'] }), { status: 200 });
      }
      if (s.includes('/api/snapshot')) {
        snapCalls += 1;
        if (snapCalls === 1) {
          throw new Error('Daemon temporarily unavailable');
        }
        return new Response(JSON.stringify(makeSnapshot(`cos-refresh-${snapCalls}`, '/tmp/cos')), {
          status: 200,
        });
      }
      if (s.includes('/api/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.close();
              } catch {
                // already closed
              }
            });
          },
        });
        return new Response(stream, { status: 200 });
      }
      throw new Error(`Unexpected URL: ${s}`);
    });

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'secret-token',
      initialRepo: '/tmp/cos',
      fetchImpl: fetchMock as unknown as typeof fetch,
      stdout,
      stdin,
      reconnectDelayMs: 50,
    });

    await vi.waitFor(() => {
      expect(stdout.output).toContain('RECONNECTING');
      expect(stdout.output).toContain('Daemon temporarily unavailable');
    });

    // Press 'r' to force snapshot refresh
    stdin.emit('data', Buffer.from('r'));
    await vi.waitFor(() => {
      expect(stdout.output).toContain('cos-refresh-2');
    });

    // Trigger resize event at narrow width
    const beforeResizeLen = stdout.chunks.length;
    stdout.columns = 72;
    stdout.emit('resize');
    expect(stdout.chunks.length).toBeGreaterThan(beforeResizeLen);

    // Trigger SIGINT cleanup
    process.emit('SIGINT');
    await runPromise;
    expect(stdout.output.endsWith('\x1b[?25h\x1b[?1049l')).toBe(true);
  });

  it('recovers from mid-session daemon restart (401 + token/port rotation)', async () => {
    const stdout = new FakeStdout({ isTTY: true, columns: 100, rows: 30 });
    const stdin = new FakeStdin();

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (!s.startsWith('http://127.0.0.1:4849') || auth !== 'Bearer new-token') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      if (s.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/cos'] }), { status: 200 });
      }
      if (s.includes('/api/snapshot')) {
        return new Response(JSON.stringify(makeSnapshot('cos-rotated', '/tmp/cos')), { status: 200 });
      }
      if (s.includes('/api/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.close();
              } catch {
                // already closed
              }
            });
          },
        });
        return new Response(stream, { status: 200 });
      }
      throw new Error(`Unexpected URL: ${s}`);
    });

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'old-token',
      initialRepo: '/tmp/cos',
      resolveDaemonState: async () => ({
        daemonUrl: 'http://127.0.0.1:4849',
        token: 'new-token',
      }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      stdout,
      stdin,
      reconnectDelayMs: 20,
    });

    await vi.waitFor(() => {
      expect(stdout.output).toContain('cos-rotated');
    });

    stdin.emit('data', Buffer.from('q'));
    await runPromise;
    expect(stdout.output.endsWith('\x1b[?25h\x1b[?1049l')).toBe(true);
  });

  it('exits promptly on q even when initial fetchSnapshot stalls and restores terminal on setup throw', async () => {
    const stdout = new FakeStdout({ isTTY: true, columns: 100, rows: 30 });
    const stdin = new FakeStdin();

    const stalledFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    });

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'secret-token',
      initialRepo: '/tmp/cos',
      fetchImpl: stalledFetch as unknown as typeof fetch,
      stdout,
      stdin,
      fetchTimeoutMs: 5000,
    });

    await vi.waitFor(() => {
      expect(stdout.output).toContain('Connecting to Chief of Staff daemon');
    });

    stdin.emit('data', Buffer.from('q'));
    await runPromise;
    expect(stdout.output.endsWith('\x1b[?25h\x1b[?1049l')).toBe(true);

    // Verify terminal restore when setRawMode(true) throws during setup
    const stdout2 = new FakeStdout({ isTTY: true, columns: 100, rows: 30 });
    const throwingStdin = new FakeStdin();
    throwingStdin.setRawMode = (flag: boolean) => {
      if (flag) throw new Error('TTY raw mode unavailable');
    };
    await expect(
      runTerminalCockpit({
        daemonUrl: 'http://127.0.0.1:4848',
        token: 'secret-token',
        initialRepo: '/tmp/cos',
        fetchImpl: stalledFetch as unknown as typeof fetch,
        stdout: stdout2,
        stdin: throwingStdin,
      }),
    ).rejects.toThrow('TTY raw mode unavailable');
    expect(stdout2.output.endsWith('\x1b[?25h\x1b[?1049l')).toBe(true);
  });

  it('supports arrow navigation, dismiss alert (d), restore alerts (u), harness filter (h), and Enter openChat', async () => {
    const stdout = new FakeStdout({ isTTY: true, columns: 130, rows: 34 });
    const stdin = new FakeStdin();
    const postCalls: Array<{ url: string; body: unknown }> = [];
    const openedTargets: Array<{ tool: string; sessionId: string }> = [];

    const snap: ProjectSnapshot = {
      ...makeSnapshot('Notebound', '/tmp/notebound'),
      alerts: [
        {
          id: 'stale-repo-commits',
          kind: 'Stale',
          severity: 'amber',
          title: 'No commits for 52h',
          detail: 'Active branch idle',
          fingerprint: 'stale-commit:2026-12-10T00:00:00Z',
        },
      ],
      needsMe: [
        {
          id: 'nm-1',
          kind: 'Decision',
          tool: 'claude',
          sessionId: 'sess-123',
          sessionName: 'claude-sess123',
          sessionSummary: 'Siri capture parser',
          ticket: '03',
          title: 'Use regex or AST?',
          age: '3m',
          updatedAt: '2026-12-15T10:00:00Z',
          quickReplies: [],
          logTail: [],
        },
      ],
    };

    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        postCalls.push({ url, body: init.body ? JSON.parse(String(init.body)) : {} });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/notebound'] }), { status: 200 });
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snap), { status: 200 });
      }
      // Hold SSE stream open until aborted
      return new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new Error('Aborted')));
      });
    });

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'tok',
      initialRepo: '/tmp/notebound',
      fetchImpl: mockFetch as unknown as typeof fetch,
      stdout,
      stdin,
      openChat: async (target) => {
        openedTargets.push({ tool: target.tool, sessionId: target.sessionId });
        return { ok: true, message: `Opened ${target.sessionId}` };
      },
    });

    await vi.waitFor(() => {
      expect(stdout.output).toContain('No commits for 52h');
    });

    // Press d on selected alert (index 0)
    stdin.emit('data', Buffer.from('d'));
    await vi.waitFor(() => {
      expect(postCalls.some((c) => c.url.endsWith('/api/alerts/dismiss'))).toBe(true);
    });

    // Move down to Needs Me row (index 1) and press Enter to open chat
    stdin.emit('data', Buffer.from('\x1b[B'));
    stdin.emit('data', Buffer.from('\r'));
    await vi.waitFor(() => {
      expect(openedTargets).toEqual([{ tool: 'claude', sessionId: 'sess-123' }]);
    });

    // Press u to restore alerts
    stdin.emit('data', Buffer.from('u'));
    await vi.waitFor(() => {
      expect(postCalls.some((c) => c.url.endsWith('/api/alerts/restore-all'))).toBe(true);
    });

    // Press h to cycle harness filter -> CLAUDE
    stdin.emit('data', Buffer.from('h'));
    await vi.waitFor(() => {
      expect(stdout.output).toContain('[CLAUDE]');
    });

    stdin.emit('data', Buffer.from('q'));
    await runPromise;
  });

  it('openChatSession validates sessionId/repoPath and safely passes osascript argv for Claude and opens/copies conversation:// for AGY', async () => {
    const execCalls: Array<{ cmd: string; args: string[] }> = [];
    const copied: string[] = [];

    // Reject shell injection in sessionId
    const badId = await openChatSession(
      { tool: 'claude', sessionId: 'abc; rm -rf /', repoPath: '/tmp/my repo' },
      { execFileFn: async (cmd, args) => { execCalls.push({ cmd, args }); } },
    );
    expect(badId.ok).toBe(false);
    expect(execCalls).toHaveLength(0);

    // Reject relative or control-char repoPath
    const badPath = await openChatSession(
      { tool: 'claude', sessionId: 'sess-1', repoPath: 'relative/path' },
      { execFileFn: async (cmd, args) => { execCalls.push({ cmd, args }); } },
    );
    expect(badPath.ok).toBe(false);
    expect(execCalls).toHaveLength(0);

    // Valid Claude session with spaces & single quote in repoPath -> safe argv passing to osascript
    const okClaude = await openChatSession(
      { tool: 'claude', sessionId: 'sess_9a4f', repoPath: "/Users/alice/O'Brien Projects/app" },
      {
        platform: 'darwin',
        execFileFn: async (cmd, args) => {
          execCalls.push({ cmd, args });
        },
      },
    );
    expect(okClaude.ok).toBe(true);
    expect(execCalls[0].cmd).toBe('osascript');
    expect(execCalls[0].args[execCalls[0].args.length - 1]).toBe(
      "cd '/Users/alice/O'\\''Brien Projects/app' && claude --resume sess_9a4f",
    );

    // Valid Antigravity session -> opens & copies conversation://
    const okAgy = await openChatSession(
      { tool: 'agy', sessionId: 'conv-123', repoPath: '/tmp/app' },
      {
        platform: 'darwin',
        execFileFn: async (cmd, args) => {
          execCalls.push({ cmd, args });
        },
        copyFn: async (text) => {
          copied.push(text);
          return true;
        },
      },
    );
    expect(okAgy.ok).toBe(true);
    expect(copied).toEqual(['conversation://conv-123']);
    expect(execCalls[1]).toEqual({ cmd: 'open', args: ['conversation://conv-123'] });

    // Reject undefined/non-string sessionId and handle osascript/open failure with clipboard fallback
    const undefId = await openChatSession(
      { tool: 'claude', sessionId: undefined as unknown as string, repoPath: '/tmp/app' },
      { execFileFn: async () => {} },
    );
    expect(undefId.ok).toBe(false);

    const claudeFallback = await openChatSession(
      { tool: 'claude', sessionId: 'sess-fb', repoPath: '/tmp/app' },
      {
        platform: 'darwin',
        execFileFn: async () => {
          throw new Error('osascript denied');
        },
        copyFn: async () => true,
      },
    );
    expect(claudeFallback.ok).toBe(true);
    expect(claudeFallback.message).toContain('Copied');
  });

  it('guards against stale snapshot on [p] switch, handles [f] clearing --feature, surfaces 500 errors, and retries d on 401 rotation', async () => {
    const stdout = new FakeStdout({ isTTY: true, columns: 120, rows: 30 });
    const stdin = new FakeStdin();
    const postCalls: Array<{ url: string; auth: string }> = [];
    let rotated = false;

    const snapA: ProjectSnapshot = {
      ...makeSnapshot('ProjA', '/tmp/proj-a'),
      needsMe: [
        {
          id: 'nm-a1',
          kind: 'Decision',
          tool: 'agy',
          sessionId: 'conv-a1',
          sessionName: 'agy-a1',
          sessionSummary: 'Task A',
          ticket: '01',
          title: 'Proceed?',
          age: '1m',
          updatedAt: '2026-12-15T10:00:00Z',
          quickReplies: [],
          logTail: [],
        },
      ],
    };

    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('Authorization') ?? '';
      if (init?.method === 'POST') {
        postCalls.push({ url, auth });
        if (url.includes('/api/needs-me/') && auth === 'Bearer old-tok') {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }
        if (url.includes('/api/alerts/restore-all')) {
          return new Response(JSON.stringify({ error: 'Boom' }), { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/proj-a', '/tmp/proj-b'] }), {
          status: 200,
        });
      }
      if (url.includes('/api/snapshot') && url.includes('proj-b')) {
        // Hang proj-b snapshot so we can test pressing d/Enter during switch
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new Error('Aborted')));
        });
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(snapA), { status: 200 });
      }
      return new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new Error('Aborted')));
      });
    });

    const openChatSpy = vi.fn(async () => ({ ok: true, message: 'opened' }));

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'old-tok',
      initialRepo: '/tmp/proj-a',
      initialFeature: 'missing-feature',
      resolveDaemonState: async () => {
        rotated = true;
        return { daemonUrl: 'http://127.0.0.1:4848', token: 'new-tok' };
      },
      fetchImpl: mockFetch as unknown as typeof fetch,
      stdout,
      stdin,
      openChat: openChatSpy,
    });

    await vi.waitFor(() => {
      expect(stdout.output).toContain('[missing-feature]');
    });

    // Press f when phases is empty -> clears --feature filter so Task A becomes visible
    stdin.emit('data', Buffer.from('f'));
    await vi.waitFor(() => {
      expect(stdout.output).toContain('Feature filter: ALL');
    });

    // Press d on Needs Me item -> hits 401 with old-tok, reloads new-tok, succeeds
    stdin.emit('data', Buffer.from('d'));
    await vi.waitFor(() => {
      expect(rotated).toBe(true);
      expect(postCalls.some((c) => c.url.includes('/api/needs-me/nm-a1/dismiss') && c.auth === 'Bearer new-tok')).toBe(true);
    });

    // Press u -> HTTP 500 surfaces non-fatal error banner
    stdin.emit('data', Buffer.from('u'));
    await vi.waitFor(() => {
      expect(stdout.output).toContain('Action failed (HTTP 500)');
    });

    // Switch to ProjB (snapshot hangs) -> pressing Enter must NOT launch ProjA's chat in ProjB
    stdin.emit('data', Buffer.from('p'));
    stdin.emit('data', Buffer.from('\r'));
    expect(openChatSpy).not.toHaveBeenCalled();

    stdin.emit('data', Buffer.from('q'));
    await runPromise;
  });

  it('supports [←/→] lane selection, [l] trail toggle, and [↵] opening worktree lane tip in its worktree cwd (D18)', async () => {
    const wtDir = await mkdtemp(join(tmpdir(), 'cos-tui-wt-'));
    const stdout = new FakeStdout({ isTTY: true, columns: 150, rows: 36 });
    const stdin = new FakeStdin();
    const opened: Array<{ tool: string; sessionId: string; repoPath: string }> = [];

    const laneSnap = makeSnapshot('Notebound', '/tmp/notebound');
    laneSnap.alerts = [];
    laneSnap.needsMe = [];
    laneSnap.lanes = [
      {
        id: 'lane-1',
        name: 'blog-story',
        branch: 'claude/blog-story',
        worktreePath: wtDir,
        tool: 'claude',
        status: 'live',
        statusLabel: 'Coding',
        tip: {
          id: 'blog-10',
          name: 'claude-blog10',
          tool: 'claude',
          ticket: 'T-10',
          summary: 'Blog writing 10',
          file: 'docs/ARCHITECTURE.md',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 60,
          updatedAt: '2026-12-22T08:04:00Z',
        },
        activity: 'Editing docs',
        handoffCount: 2,
        trail: [
          { id: 'blog-09', title: 'Blog 09', updatedAt: '2026-12-22T07:00:00Z', age: '1h ago', active: false },
          { id: 'blog-10', title: 'Blog writing 10', updatedAt: '2026-12-22T08:04:00Z', age: 'now', active: true },
        ],
        totalCostUsd: 5,
        totalCostLabel: '$5.00',
        updatedAt: '2026-12-22T08:04:00Z',
        age: 'live',
      },
      {
        id: 'lane-2',
        name: 'heartbeat',
        branch: 'feat/heartbeat-09',
        tool: 'claude',
        status: 'waiting',
        statusLabel: 'Waiting',
        tip: {
          id: 'hb-09',
          name: 'claude-hb09',
          tool: 'claude',
          ticket: 'T-09',
          summary: 'Heartbeat 09',
          file: 'web/health/page.tsx',
          collision: false,
          active: false,
          workType: 'Blocked',
          progressPct: 70,
          updatedAt: '2026-12-22T07:50:00Z',
        },
        activity: 'Ready for PR',
        handoffCount: 1,
        trail: [
          { id: 'hb-09', title: 'Heartbeat 09', updatedAt: '2026-12-22T07:50:00Z', age: '12m ago', active: false },
        ],
        totalCostUsd: 2,
        totalCostLabel: '$2.00',
        updatedAt: '2026-12-22T07:50:00Z',
        age: '12m ago',
      },
    ];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/projects')) {
        return new Response(JSON.stringify({ projects: ['/tmp/notebound'] }), { status: 200 });
      }
      if (url.includes('/api/snapshot')) {
        return new Response(JSON.stringify(laneSnap), { status: 200 });
      }
      return new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new Error('Aborted')));
      });
    });

    const runPromise = runTerminalCockpit({
      daemonUrl: 'http://127.0.0.1:4848',
      token: 'tok',
      initialRepo: '/tmp/notebound',
      fetchImpl: mockFetch as unknown as typeof fetch,
      stdout,
      stdin,
      openChat: async (target) => {
        opened.push({ tool: target.tool, sessionId: target.sessionId, repoPath: target.repoPath });
        return { ok: true, message: `Opened ${target.sessionId}` };
      },
    });

    await vi.waitFor(() => {
      expect(stdout.output).toContain('PARALLEL LANES');
    });

    // Press l on Lane 1 -> expands trail
    stdin.emit('data', Buffer.from('l'));
    await vi.waitFor(() => {
      expect(stdout.output).toContain('Trail (blog-story · 2 chats):');
    });

    // Press Enter on Lane 1 -> opens in wtDir (worktree cwd!)
    stdin.emit('data', Buffer.from('\r'));
    await vi.waitFor(() => {
      expect(opened).toEqual([{ tool: 'claude', sessionId: 'blog-10', repoPath: wtDir }]);
    });

    // Press Right arrow -> moves to Lane 2, Enter opens in main repoPath
    stdin.emit('data', Buffer.from('\x1b[C'));
    stdin.emit('data', Buffer.from('\r'));
    await vi.waitFor(() => {
      expect(opened).toHaveLength(2);
      expect(opened[1]).toEqual({ tool: 'claude', sessionId: 'hb-09', repoPath: '/tmp/notebound' });
    });

    stdin.emit('data', Buffer.from('q'));
    await runPromise;
  });
});
