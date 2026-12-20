#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { CosAggregator } from '../engine/aggregator.js';
import { captureClaudeStatusLinePayload } from '../collectors/limits.js';
import {
  loadRegisteredProjects,
  resolveCanonicalDir,
  saveRegisteredProjects,
} from '../engine/registry.js';
import { startCosServer } from '../server/http.js';
import { runCosMcpServer } from '../mcp/server.js';
import {
  defaultStatusLineChainPath,
  installClaudeConfig,
  installClaudeSlashCommand,
  installMcpConfig,
} from './init.js';
import { assertLoopbackDaemonUrl, runTerminalCockpit } from './tui.js';
import type { HarnessFilter } from './tui-render.js';

const execFileAsync = promisify(execFile);
const DAEMON_DIR = join(homedir(), '.cos-dash');
const DAEMON_FILE = join(DAEMON_DIR, 'daemon.json');
const PROJECTS_FILE = join(DAEMON_DIR, 'projects.json');

interface DaemonState {
  pid: number;
  port: number;
  url: string;
  token: string;
  repoPath: string;
}

function isValidDaemonState(raw: unknown): raw is DaemonState {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  if (
    typeof s.pid !== 'number' ||
    !Number.isInteger(s.pid) ||
    s.pid <= 0 ||
    typeof s.port !== 'number' ||
    !Number.isInteger(s.port) ||
    s.port < 1 ||
    s.port > 65535 ||
    typeof s.token !== 'string' ||
    !s.token.trim() ||
    typeof s.url !== 'string' ||
    typeof s.repoPath !== 'string'
  ) {
    return false;
  }
  try {
    const validated = assertLoopbackDaemonUrl(s.url);
    return validated === `http://127.0.0.1:${s.port}`;
  } catch {
    return false;
  }
}

async function readDaemonState(): Promise<DaemonState | null> {
  try {
    const raw = await readFile(DAEMON_FILE, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isValidDaemonState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function writeDaemonState(state: DaemonState): Promise<void> {
  await mkdir(DAEMON_DIR, { recursive: true, mode: 0o700 });
  const tmpPath = `${DAEMON_FILE}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  await chmod(tmpPath, 0o600);
  await rename(tmpPath, DAEMON_FILE);
}

async function printBrief(repoPath: string): Promise<void> {
  const agg = new CosAggregator({ projects: [repoPath] });
  const snap = await agg.getSnapshot(repoPath);
  const lines = [
    `cos:// ${snap.project} (${snap.branch})`,
    `Progress : ${snap.progress.overallPct}% (${snap.progress.ticketsDone}/${snap.progress.ticketsTotal}) [${snap.progress.sourceOfTruth}]`,
    `Queue    : ${snap.needsMe.length} Needs Me · ${snap.autoResolved.length} Auto-resolved · ${snap.prsOpen.length} Open PRs · ${snap.prsMerged.length} Shipped 24h`,
    `Burn 24h : ${snap.telemetry.spend24h} (${snap.telemetry.tokens24h} tok) · ${snap.telemetry.efficiencyPct}% eff / ${snap.telemetry.reworkPct}% rework`,
    ...(snap.capacity
      ? [
          `Capacity : Claude 5h ${snap.capacity.claude.session5h.label} · 7d ${snap.capacity.claude.weekly7d.label} | Agy 5h ${snap.capacity.agy.session5h.label} · 7d ${snap.capacity.agy.weekly7d.label}`,
        ]
      : []),
    'Next 3 Moves:',
    ...(snap.moves.length
      ? snap.moves.map((m, i) => `  ${i + 1}. ${m.label}`)
      : ['  ✓ All clear']),
  ];
  console.log(lines.join('\n'));
}

async function startDaemon(repoPath: string, requestedPort = 4848): Promise<void> {
  const canonicalRepo = await resolveCanonicalDir(repoPath);
  if (!canonicalRepo) {
    throw new Error(`Repository path does not exist or is not a directory: ${repoPath}`);
  }
  const persisted = await loadRegisteredProjects(PROJECTS_FILE);
  const mergedProjects = Array.from(new Set([canonicalRepo, ...persisted]));
  await saveRegisteredProjects(PROJECTS_FILE, mergedProjects);

  const agg = new CosAggregator({ projects: mergedProjects, projectsFile: PROJECTS_FILE });
  let srv: Awaited<ReturnType<typeof startCosServer>> | null = null;
  let port = requestedPort;

  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      srv = await startCosServer({ port, aggregator: agg });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
        port++;
        continue;
      }
      throw err;
    }
  }

  if (!srv) {
    throw new Error(`Could not bind Chief of Staff server on ports ${requestedPort}..${requestedPort + 9}`);
  }

  await writeDaemonState({
    pid: process.pid,
    port: srv.port,
    url: srv.url,
    token: srv.token,
    repoPath: canonicalRepo,
  });

  console.log(`Chief of Staff cockpit running at ${srv.url}`);

  const shutdown = async () => {
    await rm(DAEMON_FILE, { force: true });
    await srv?.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function stopDaemon(): Promise<void> {
  const state = await readDaemonState();
  if (!state) {
    console.log('Chief of Staff daemon is not running.');
    return;
  }
  if (isPidAlive(state.pid)) {
    process.kill(state.pid, 'SIGTERM');
    console.log(`Stopped Chief of Staff daemon (pid ${state.pid}).`);
  }
  await rm(DAEMON_FILE, { force: true });
}

async function ensureDaemonAndRegister(
  repoPath: string,
): Promise<{ state: DaemonState; canonicalRepo: string }> {
  const canonicalRepo = await resolveCanonicalDir(repoPath);
  if (!canonicalRepo) {
    throw new Error(`Repository path does not exist or is not a directory: ${repoPath}`);
  }
  let state = await readDaemonState();
  let needsStart = !(state && isPidAlive(state.pid));

  if (!needsStart && state) {
    // Register current repo with the live daemon (D13)
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    try {
      const res = await fetch(`${state.url}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${state.token}`,
        },
        body: JSON.stringify({ repoPath: canonicalRepo }),
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        console.error(
          `Warning: could not register ${canonicalRepo} with running daemon (HTTP ${res.status}).`,
        );
      }
    } catch {
      // Stale daemon.json (e.g. reused PID or dead listener): spawn a fresh daemon
      needsStart = true;
      state = null;
    } finally {
      clearTimeout(timeout);
    }
  }

  if (needsStart) {
    const child = spawn(process.execPath, [process.argv[1], 'start', '--repo', canonicalRepo], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      state = await readDaemonState();
      if (state && isPidAlive(state.pid)) break;
    }
  }

  if (!state) {
    throw new Error('Failed to start Chief of Staff daemon.');
  }

  return { state, canonicalRepo };
}

async function openUrlInBrowser(targetUrl: string): Promise<void> {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    await execFileAsync(opener, [targetUrl]);
  } catch {
    // Headless environment: caller handles fallback
  }
}

async function openCockpit(repoPath: string): Promise<void> {
  const { state, canonicalRepo } = await ensureDaemonAndRegister(repoPath);
  const targetUrl = `${state.url}/?repo=${encodeURIComponent(canonicalRepo)}`;
  console.log(`Opening ${targetUrl}`);
  await openUrlInBrowser(targetUrl);
}

async function watchCockpit(
  repoPath: string,
  opts: { harness?: HarnessFilter; feature?: string } = {},
): Promise<void> {
  const { state, canonicalRepo } = await ensureDaemonAndRegister(repoPath);
  await runTerminalCockpit({
    daemonUrl: state.url,
    token: state.token,
    initialRepo: canonicalRepo,
    initialHarness: opts.harness,
    initialFeature: opts.feature,
    resolveDaemonState: async () => {
      const next = await readDaemonState();
      if (!next || !isPidAlive(next.pid)) return null;
      return { daemonUrl: next.url, token: next.token };
    },
    openBrowser: openUrlInBrowser,
  });
}

async function relayHook(eventName: string, endpointArg?: string): Promise<void> {
  const state = await readDaemonState();
  if (!state || !isPidAlive(state.pid)) {
    return;
  }

  const canonicalEndpoint = `${state.url}/api/hooks/event`;
  if (endpointArg) {
    try {
      const provided = new URL(endpointArg);
      const expected = new URL(canonicalEndpoint);
      if (provided.origin !== expected.origin || provided.pathname !== '/api/hooks/event') {
        // Refuse sending bearer token to any origin/path other than active daemon
        return;
      }
    } catch {
      return;
    }
  }
  const endpoint = canonicalEndpoint;
  let stdinText = '';
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.from(chunk));
    }
    stdinText = Buffer.concat(chunks).toString('utf8').trim();
  }

  let payload: Record<string, unknown> = {};
  try {
    if (stdinText) payload = JSON.parse(stdinText) as Record<string, unknown>;
  } catch {
    // Non-JSON hook stdin
  }

  const body = {
    event: eventName,
    tool: 'claude',
    sessionId: String(payload.session_id ?? payload.sessionId ?? 'live'),
    repoPath: typeof payload.cwd === 'string' ? payload.cwd : process.cwd(),
    message: String(payload.message ?? payload.tool_name ?? eventName),
    command: typeof payload.command === 'string' ? payload.command : undefined,
    timestamp: new Date().toISOString(),
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${state.token}`,
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    // Never block Claude Code if local daemon is unreachable
  } finally {
    clearTimeout(timeout);
  }
}

async function loadSafeStatusLineChain(chainPath: string): Promise<string | null> {
  try {
    const info = await lstat(chainPath);
    if (!info.isFile() || info.size > 4096) return null;
    const raw = await readFile(chainPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const cmd = (parsed as Record<string, unknown>).command;
    return typeof cmd === 'string' && cmd.trim() ? cmd.trim() : null;
  } catch {
    return null;
  }
}

async function runStatusLine(useChain: boolean): Promise<void> {
  const MAX_BYTES = 64 * 1024;
  const shouldChain = useChain && process.env.COS_STATUSLINE_CHAINED !== '1';
  const chainCmd = shouldChain ? await loadSafeStatusLineChain(defaultStatusLineChainPath()) : null;

  let child: ReturnType<typeof spawn> | null = null;
  let childDone: Promise<void> | null = null;
  if (chainCmd) {
    try {
      child = spawn('/bin/sh', ['-c', chainCmd], {
        stdio: ['pipe', 'inherit', 'inherit'],
        env: { ...process.env, COS_STATUSLINE_CHAINED: '1' },
      });
      childDone = new Promise<void>((resolveDone) => {
        child!.on('error', () => resolveDone());
        child!.on('close', () => resolveDone());
      });
      if (child.stdin) {
        child.stdin.on('error', () => {});
      }
    } catch {
      child = null;
      childDone = null;
    }
  }

  let captureBuf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let exceeded = false;
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of process.stdin) {
        const buf = Buffer.from(chunk);
        if (child?.stdin && !child.stdin.destroyed) {
          child.stdin.write(buf);
        }
        total += buf.length;
        if (total <= MAX_BYTES) {
          chunks.push(buf);
        } else {
          exceeded = true;
          if (!child) {
            process.stdin.pause();
            break;
          }
        }
      }
      if (!exceeded && total > 0) {
        captureBuf = Buffer.concat(chunks);
      }
    } catch {
      // Fail open on stdin stream errors
    }
  }

  if (child?.stdin && !child.stdin.destroyed) {
    child.stdin.end();
  }

  if (captureBuf.length > 0) {
    try {
      await captureClaudeStatusLinePayload(captureBuf.toString('utf8'));
    } catch {
      // Fail open so Claude Code's status bar never breaks
    }
  }

  if (childDone) {
    await childDone;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? 'brief';
  const repoIdx = args.indexOf('--repo');
  const repoPath = resolve(repoIdx >= 0 && args[repoIdx + 1] ? args[repoIdx + 1] : process.cwd());

  switch (cmd) {
    case 'brief':
      await printBrief(repoPath);
      break;
    case 'start': {
      const portIdx = args.indexOf('--port');
      const port = portIdx >= 0 && args[portIdx + 1] ? Number(args[portIdx + 1]) : 4848;
      await startDaemon(repoPath, Number.isInteger(port) && port > 0 ? port : 4848);
      break;
    }
    case 'stop':
      await stopDaemon();
      break;
    case 'open':
      await openCockpit(repoPath);
      break;
    case 'watch':
    case 'tui': {
      const hIdx = args.indexOf('--harness');
      const rawHarness = hIdx >= 0 ? args[hIdx + 1]?.toLowerCase() : undefined;
      const harness: HarnessFilter =
        rawHarness === 'claude' || rawHarness === 'agy' ? rawHarness : 'all';
      const fIdx = args.indexOf('--feature');
      const feature = fIdx >= 0 && args[fIdx + 1] ? args[fIdx + 1] : undefined;
      await watchCockpit(repoPath, { harness, feature });
      break;
    }
    case 'mcp':
      await runCosMcpServer(repoPath);
      break;
    case 'init': {
      const claudeSettings = join(homedir(), '.claude', 'settings.json');
      const claudeMcp = join(homedir(), '.claude', 'mcp.json');
      const claudeCmd = join(homedir(), '.claude', 'commands', 'cos.md');
      const agyMcp = join(homedir(), '.gemini', 'antigravity', 'mcp_config.json');
      await installClaudeConfig(claudeSettings, 'http://127.0.0.1:4848/api/hooks/event');
      await installMcpConfig(claudeMcp);
      await installMcpConfig(agyMcp);
      await installClaudeSlashCommand(claudeCmd);
      console.log(
        `Installed Chief of Staff hooks in ${claudeSettings}, /cos command in ${claudeCmd}, and MCP server in ${claudeMcp} & ${agyMcp}`,
      );
      break;
    }
    case 'hook': {
      const eventName = args[1] ?? 'Notification';
      const epIdx = args.indexOf('--endpoint');
      const endpoint = epIdx >= 0 ? args[epIdx + 1] : undefined;
      await relayHook(eventName, endpoint);
      break;
    }
    case 'statusline': {
      const useChain = args.includes('--chain');
      await runStatusLine(useChain);
      break;
    }
    default:
      console.log(
        'Usage: cos [brief|watch|tui|open|start|stop|init|mcp] [--repo <path>] [--harness all|claude|agy] [--feature <name>]',
      );
      break;
  }
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
