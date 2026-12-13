import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HookEvent, ToolKind } from '../types.js';
import type { CosAggregator } from '../engine/aggregator.js';

const MAX_BODY_BYTES = 256 * 1024;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectBody(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolveBody({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolveBody(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
      } catch {
        rejectBody(new Error('INVALID_JSON'));
      }
    });
    req.on('error', rejectBody);
  });
}

function resolveAllowedRepo(
  requested: string | null,
  aggregator: CosAggregator,
): string | null {
  const allowed = aggregator.listProjects();
  if (!requested) return allowed[0] ?? null;
  const target = resolve(requested);
  return allowed.includes(target) ? target : null;
}

export async function startCosServer(opts: {
  port?: number;
  token?: string;
  aggregator: CosAggregator;
  webDistDir?: string;
}): Promise<{
  url: string;
  token: string;
  port: number;
  close: () => Promise<void>;
}> {
  const token = opts.token ?? randomBytes(32).toString('hex');
  const defaultWebDist = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../dist/web',
  );
  const webDistDir = resolve(opts.webDistDir ?? defaultWebDist);
  const sseClients = new Set<{ res: ServerResponse; repoPath: string }>();

  let boundPort = opts.port ?? 4848;

  const isAllowedOrigin = (origin: string | undefined): boolean => {
    if (!origin) return true;
    return (
      origin === `http://127.0.0.1:${boundPort}` ||
      origin === `http://localhost:${boundPort}`
    );
  };

  const checkMutationAuth = (req: IncomingMessage, res: ServerResponse): boolean => {
    const authHeader = req.headers.authorization ?? '';
    const match = authHeader.match(/^Bearer\s+(.+)$/);
    if (!match || !constantTimeTokenMatch(match[1], token)) {
      sendJson(res, 401, { error: 'Unauthorized: missing or invalid bearer token' });
      return false;
    }
    if (!isAllowedOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'Forbidden: cross-origin mutation blocked' });
      return false;
    }
    return true;
  };

  const broadcastSnapshots = async (repoPath?: string) => {
    for (const client of sseClients) {
      if (repoPath && client.repoPath !== repoPath) continue;
      try {
        const snap = await opts.aggregator.getSnapshot(client.repoPath);
        client.res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);
      } catch {
        // Ignore broken client pipe
      }
    }
  };

  const server = createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    const pathname = urlObj.pathname;
    const method = req.method ?? 'GET';

    // GET /api/projects
    if (method === 'GET' && pathname === '/api/projects') {
      sendJson(res, 200, { projects: opts.aggregator.listProjects() });
      return;
    }

    // GET /api/snapshot
    if (method === 'GET' && pathname === '/api/snapshot') {
      const repoPath = resolveAllowedRepo(urlObj.searchParams.get('repo'), opts.aggregator);
      if (!repoPath) {
        sendJson(res, 400, { error: 'Unknown or disallowed repo path' });
        return;
      }
      const snapshot = await opts.aggregator.getSnapshot(repoPath);
      sendJson(res, 200, snapshot);
      return;
    }

    // GET /api/events (SSE)
    if (method === 'GET' && pathname === '/api/events') {
      const repoPath = resolveAllowedRepo(urlObj.searchParams.get('repo'), opts.aggregator);
      if (!repoPath) {
        sendJson(res, 400, { error: 'Unknown or disallowed repo path' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
      });
      const client = { res, repoPath };
      sseClients.add(client);

      const snap = await opts.aggregator.getSnapshot(repoPath);
      res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);

      const unwatch = opts.aggregator.watch(repoPath, () => {
        void broadcastSnapshots(repoPath);
      });

      const heartbeat = setInterval(() => {
        res.write(': ping\n\n');
      }, 25_000);

      req.on('close', () => {
        clearInterval(heartbeat);
        unwatch();
        sseClients.delete(client);
      });
      return;
    }

    // All POST endpoints require bearer token + same-origin check (D12)
    if (method === 'POST') {
      if (!checkMutationAuth(req, res)) return;

      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid body';
        sendJson(res, msg === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: msg });
        return;
      }

      const repoPath = resolveAllowedRepo(
        typeof body.repo === 'string' ? body.repo : urlObj.searchParams.get('repo'),
        opts.aggregator,
      );

      // POST /api/pr/:num/merge
      const mergeMatch = pathname.match(/^\/api\/pr\/(\d+)\/merge$/);
      if (mergeMatch) {
        if (!repoPath) {
          sendJson(res, 400, { error: 'Unknown or disallowed repo path' });
          return;
        }
        const prNum = Number(mergeMatch[1]);
        const force = body.force === true;
        const result = await opts.aggregator.mergePr(repoPath, prNum, force);
        sendJson(res, result.status, result);
        if (result.ok) void broadcastSnapshots(repoPath);
        return;
      }

      // POST /api/session/:id/reply
      const replyMatch = pathname.match(/^\/api\/session\/([^/]+)\/reply$/);
      if (replyMatch) {
        if (!repoPath) {
          sendJson(res, 400, { error: 'Unknown or disallowed repo path' });
          return;
        }
        const sessionId = decodeURIComponent(replyMatch[1]);
        const tool: ToolKind = body.tool === 'agy' ? 'agy' : 'claude';
        const text = typeof body.text === 'string' ? body.text : '';
        const mode = body.mode === 'spawn_followup' ? 'spawn_followup' : 'reply';
        const result = await opts.aggregator.replyToSession(repoPath, {
          tool,
          sessionId,
          text,
          itemId: typeof body.itemId === 'string' ? body.itemId : undefined,
          question: typeof body.question === 'string' ? body.question : undefined,
          ticket: typeof body.ticket === 'string' ? body.ticket : undefined,
          mode,
        });
        sendJson(res, result.ok ? 200 : 400, result);
        if (result.ok) void broadcastSnapshots(repoPath);
        return;
      }

      // POST /api/needs-me/:id/dismiss
      const dismissMatch = pathname.match(/^\/api\/needs-me\/([^/]+)\/dismiss$/);
      if (dismissMatch) {
        if (!repoPath) {
          sendJson(res, 400, { error: 'Unknown or disallowed repo path' });
          return;
        }
        await opts.aggregator.dismissNeedsMe(repoPath, decodeURIComponent(dismissMatch[1]));
        sendJson(res, 200, { ok: true });
        void broadcastSnapshots(repoPath);
        return;
      }

      // POST /api/auto-resolved/:id/restore
      const restoreMatch = pathname.match(/^\/api\/auto-resolved\/([^/]+)\/restore$/);
      if (restoreMatch) {
        if (!repoPath) {
          sendJson(res, 400, { error: 'Unknown or disallowed repo path' });
          return;
        }
        await opts.aggregator.restoreAutoResolved(repoPath, decodeURIComponent(restoreMatch[1]));
        sendJson(res, 200, { ok: true });
        void broadcastSnapshots(repoPath);
        return;
      }

      // POST /api/hooks/event
      if (pathname === '/api/hooks/event') {
        const eventType =
          body.event === 'PermissionRequest' ||
          body.event === 'Notification' ||
          body.event === 'Stop'
            ? body.event
            : 'Notification';
        const ev: HookEvent = {
          id: `hook-${Date.now()}-${randomBytes(4).toString('hex')}`,
          event: eventType,
          tool: body.tool === 'agy' ? 'agy' : 'claude',
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : 'unknown',
          repoPath: typeof body.repoPath === 'string' ? body.repoPath : undefined,
          message: typeof body.message === 'string' ? body.message : eventType,
          timestamp: typeof body.timestamp === 'string' ? body.timestamp : new Date().toISOString(),
          command: typeof body.command === 'string' ? body.command : undefined,
        };
        opts.aggregator.ingestHookEvent(ev);
        sendJson(res, 200, { ok: true });
        void broadcastSnapshots();
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    // Static web assets (Variant C cockpit)
    if (method === 'GET') {
      const reqFile = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = resolve(webDistDir, reqFile);
      if (fullPath !== webDistDir && !fullPath.startsWith(webDistDir + sep)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }

      try {
        let content = await readFile(fullPath);
        const ext = extname(fullPath);
        const mime = MIME_TYPES[ext] ?? 'application/octet-stream';

        if (reqFile === 'index.html') {
          const html = content
            .toString('utf8')
            .replace(
              '</head>',
              `  <meta name="cos-token" content="${token}" />\n  </head>`,
            );
          content = Buffer.from(html, 'utf8');
        }

        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
        });
        res.end(content);
        return;
      } catch {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(opts.port ?? 4848, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  if (addr && typeof addr === 'object') {
    boundPort = addr.port;
  }

  return {
    url: `http://127.0.0.1:${boundPort}`,
    token,
    port: boundPort,
    close: async () => {
      for (const client of sseClients) {
        client.res.end();
      }
      sseClients.clear();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
