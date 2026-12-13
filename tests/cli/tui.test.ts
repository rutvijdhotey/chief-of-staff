import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  assertLoopbackDaemonUrl,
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
});
