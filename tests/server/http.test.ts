import { describe, it, expect, afterEach } from 'vitest';
import { startCosServer } from '../../src/server/http.js';
import { sendSessionReply } from '../../src/bridge/reply.js';

describe('cos local HTTP server security & mutations', () => {
  let closeFn: (() => Promise<void>) | null = null;
  afterEach(async () => {
    if (closeFn) {
      await closeFn();
      closeFn = null;
    }
  });

  it('binds to 127.0.0.1 and rejects unauthenticated or cross-origin POST mutations with 401/403', async () => {
    const stubAgg: any = {
      getSnapshot: async () => ({
        project: 'demo',
        repoPath: '/tmp/demo',
        branch: 'main',
        generatedAt: new Date().toISOString(),
        ghAvailable: true,
        needsMe: [],
        autoResolved: [],
        prsOpen: [],
        prsMerged: [],
        agents: [],
        alerts: [],
        moves: [],
        progress: {
          overallPct: 0,
          ticketsDone: 0,
          ticketsTotal: 0,
          sourceOfTruth: 'fallback',
          phases: [],
        },
        telemetry: {
          spend24h: '$0.00',
          tokens24h: '0',
          claudeSpend: '$0.00',
          agySpend: '$0.00',
          costPerPr: '—',
          costDelta: 'clean',
          efficiencyPct: 100,
          reworkPct: 0,
          thrashCallouts: [],
        },
      }),
      listProjects: () => ['/tmp/demo'],
      mergePr: async () => ({ ok: true, status: 200, message: 'Merged' }),
      replyToSession: async () => ({ ok: true, mode: 'resumed' }),
      dismissNeedsMe: async () => {},
      restoreAutoResolved: async () => {},
      ingestHookEvent: () => {},
      watch: () => () => {},
    };
    const srv = await startCosServer({
      port: 0,
      token: 'secret-tok',
      aggregator: stubAgg,
    });
    closeFn = srv.close;
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const noAuth = await fetch(`${srv.url}/api/pr/108/merge`, {
      method: 'POST',
      body: JSON.stringify({ force: false }),
    });
    expect(noAuth.status).toBe(401);

    const badOrigin = await fetch(`${srv.url}/api/pr/108/merge`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ force: false }),
    });
    expect(badOrigin.status).toBe(403);

    const okRes = await fetch(`${srv.url}/api/pr/108/merge`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ force: false }),
    });
    expect(okRes.status).toBe(200);
  });

  it('routes claude reply via execFile claude --resume and agy reply via deeplink_copy', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const execFn = async (cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      return { stdout: 'Resumed ok', stderr: '' };
    };

    const claudeRes = await sendSessionReply({
      tool: 'claude',
      sessionId: 'sess_9a4f',
      repoPath: '/tmp/demo',
      text: 'Use silent mutex retry',
      execFn,
    });
    expect(claudeRes.ok).toBe(true);
    expect(claudeRes.mode).toBe('resumed');
    expect(calls[0]).toEqual({
      cmd: 'claude',
      args: ['--resume', 'sess_9a4f', '-p', 'Use silent mutex retry'],
    });

    const agyRes = await sendSessionReply({
      tool: 'agy',
      sessionId: 'conv-123',
      repoPath: '/tmp/demo',
      text: 'Approved',
    });
    expect(agyRes.ok).toBe(true);
    expect(agyRes.mode).toBe('deeplink_copy');
    expect(agyRes.deepLink).toBe('conversation://conv-123');
  });
});
