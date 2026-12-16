import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCosServer } from '../../src/server/http.js';
import { sendSessionReply } from '../../src/bridge/reply.js';
import { CosAggregator } from '../../src/engine/aggregator.js';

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
      dismissAlert: async () => {},
      restoreAllAlerts: async () => {},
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

    // Unauthenticated GET /api/snapshot must return 401
    const unauthSnap = await fetch(`${srv.url}/api/snapshot`);
    expect(unauthSnap.status).toBe(401);

    const authSnap = await fetch(`${srv.url}/api/snapshot`, {
      headers: { Authorization: 'Bearer secret-tok' },
    });
    expect(authSnap.status).toBe(200);

    // Malformed percent-encoding must return 400 cleanly without crashing server
    const badUri = await fetch(`${srv.url}/api/session/%ZZ/reply`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ tool: 'claude', text: 'hi' }),
    });
    expect(badUri.status).toBe(400);

    // POST /api/alerts/dismiss requires auth and valid id + fingerprint
    const unauthDismiss = await fetch(`${srv.url}/api/alerts/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'stale-repo-commits', fingerprint: 'stale-commit:2026-12-10T00:00:00Z' }),
    });
    expect(unauthDismiss.status).toBe(401);

    const badDismiss = await fetch(`${srv.url}/api/alerts/dismiss`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: '', fingerprint: '' }),
    });
    expect(badDismiss.status).toBe(400);

    const okDismiss = await fetch(`${srv.url}/api/alerts/dismiss`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: 'stale-repo-commits', fingerprint: 'stale-commit:2026-12-10T00:00:00Z' }),
    });
    expect(okDismiss.status).toBe(200);

    // Cross-origin & unregistered repo blocked on alerts endpoints
    const badOriginDismiss = await fetch(`${srv.url}/api/alerts/dismiss`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        Origin: 'https://evil.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: 'stale-repo-commits', fingerprint: 'stale-commit:2026-12-10T00:00:00Z' }),
    });
    expect(badOriginDismiss.status).toBe(403);

    const badRepoDismiss = await fetch(`${srv.url}/api/alerts/dismiss`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ repo: '/tmp/unregistered', id: 'a', fingerprint: 'fp' }),
    });
    expect(badRepoDismiss.status).toBe(400);

    const unauthRestore = await fetch(`${srv.url}/api/alerts/restore-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(unauthRestore.status).toBe(401);

    const okRestore = await fetch(`${srv.url}/api/alerts/restore-all`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(okRestore.status).toBe(200);
  });

  it('routes claude reply via execFile claude --resume with -- separator and agy reply via deeplink_copy', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const execFn = async (cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      return { stdout: 'Resumed ok', stderr: '' };
    };

    const claudeRes = await sendSessionReply({
      tool: 'claude',
      sessionId: 'sess_9a4f',
      repoPath: '/tmp/demo',
      text: '--dangerously-skip-permissions',
      execFn,
    });
    expect(claudeRes.ok).toBe(true);
    expect(claudeRes.mode).toBe('resumed');
    expect(calls[0]).toEqual({
      cmd: 'claude',
      args: ['--resume', 'sess_9a4f', '-p', '--', '--dangerously-skip-permissions'],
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

  it('supports authenticated POST and DELETE /api/projects with validation and auth guards (D13)', async () => {
    const base = await mkdtemp(join(tmpdir(), 'cos-http-proj-'));
    try {
      const repoA = await realpath(join(base, 'a').replace(/a$/, '')).then(async (p) => {
        const d = join(p, 'repo-a');
        await mkdir(d);
        return d;
      });
      const repoB = join(await realpath(base), 'repo-b');
      await mkdir(repoB);
      const regFile = join(base, 'projects.json');

      const agg = new CosAggregator({ projects: [repoA], projectsFile: regFile });
      const srv = await startCosServer({
        port: 0,
        token: 'proj-tok',
        aggregator: agg,
      });
      closeFn = srv.close;

      // Unauth POST -> 401
      const unauth = await fetch(`${srv.url}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath: repoB }),
      });
      expect(unauth.status).toBe(401);

      // Cross-origin POST -> 403
      const crossOrigin = await fetch(`${srv.url}/api/projects`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer proj-tok',
          Origin: 'https://evil.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoPath: repoB }),
      });
      expect(crossOrigin.status).toBe(403);

      // Non-existent path -> 400, state unchanged
      const missing = await fetch(`${srv.url}/api/projects`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer proj-tok',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoPath: join(base, 'nope') }),
      });
      expect(missing.status).toBe(400);
      expect(agg.listProjects()).toEqual([repoA]);

      // Regular file (not directory) -> 400, state unchanged
      const regularFile = join(base, 'plain.txt');
      await writeFile(regularFile, 'hello', 'utf8');
      const filePost = await fetch(`${srv.url}/api/projects`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer proj-tok',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoPath: regularFile }),
      });
      expect(filePost.status).toBe(400);
      expect(agg.listProjects()).toEqual([repoA]);

      // Malformed JSON -> 400 (not 500)
      const badJson = await fetch(`${srv.url}/api/projects`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer proj-tok',
          'Content-Type': 'application/json',
        },
        body: '{not-json',
      });
      expect(badJson.status).toBe(400);

      // Valid POST -> 200
      const addRes = await fetch(`${srv.url}/api/projects`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer proj-tok',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoPath: repoB }),
      });
      expect(addRes.status).toBe(200);
      const addBody = (await addRes.json()) as { ok: boolean; repoPath: string; projects: string[] };
      expect(addBody.ok).toBe(true);
      expect(addBody.repoPath).toBe(repoB);
      expect(addBody.projects).toEqual([repoA, repoB]);

      // Symlinked path resolves to canonical registered repo on GET /api/snapshot
      const linkB = join(base, 'repo-b-link');
      await symlink(repoB, linkB);
      const symlinkSnap = await fetch(
        `${srv.url}/api/snapshot?repo=${encodeURIComponent(linkB)}`,
        { headers: { Authorization: 'Bearer proj-tok' } },
      );
      expect(symlinkSnap.status).toBe(200);

      // Unauth DELETE -> 401, state unchanged
      const unauthDel = await fetch(`${srv.url}/api/projects`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath: repoB }),
      });
      expect(unauthDel.status).toBe(401);
      expect(agg.listProjects()).toEqual([repoA, repoB]);

      // Cross-origin DELETE -> 403, state unchanged
      const badOriginDel = await fetch(`${srv.url}/api/projects`, {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer proj-tok',
          Origin: 'https://evil.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoPath: repoB }),
      });
      expect(badOriginDel.status).toBe(403);
      expect(agg.listProjects()).toEqual([repoA, repoB]);

      // Open SSE stream for repoB, then DELETE repoB -> SSE closes cleanly
      const sseRes = await fetch(`${srv.url}/api/events?repo=${encodeURIComponent(repoB)}`);
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      await reader.read(); // initial snapshot chunk

      // Valid DELETE -> 200
      const delRes = await fetch(`${srv.url}/api/projects`, {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer proj-tok',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoPath: repoB }),
      });
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as { ok: boolean; projects: string[] };
      expect(delBody.projects).toEqual([repoA]);

      // SSE stream for deleted repoB must end
      const afterDel = await reader.read();
      expect(afterDel.done).toBe(true);

      // Refusing to delete last remaining project -> 400
      const delLast = await fetch(`${srv.url}/api/projects`, {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer proj-tok',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoPath: repoA }),
      });
      expect(delLast.status).toBe(400);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
