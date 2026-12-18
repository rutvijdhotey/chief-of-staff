import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { CosAggregator } from '../engine/aggregator.js';

async function readDaemonUrl(): Promise<string | null> {
  try {
    const raw = await readFile(join(homedir(), '.cos-dash', 'daemon.json'), 'utf8');
    const parsed = JSON.parse(raw) as { url?: string };
    return typeof parsed.url === 'string' ? parsed.url : null;
  } catch {
    return null;
  }
}

export async function runCosMcpServer(repoPath: string = process.cwd()): Promise<void> {
  const aggregator = new CosAggregator({ projects: [repoPath] });

  const server = new Server(
    { name: 'chief-of-staff', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'cos_summary',
        description:
          'Get a compact Chief of Staff executive summary (Next 3 Moves, Needs Me count, Open PRs, Efficiency %, Milestone %) for the active repository.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'cos_needs_me',
        description:
          'List current Needs Me blockers (decisions, plan approvals, thrash escalations, permissions) and Auto-resolved count.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'cos_open_url',
        description:
          'Return the localhost URL of the running Chief of Staff Variant C Terminal Cockpit.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;

    if (name === 'cos_summary') {
      const snap = await aggregator.getSnapshot(repoPath);
      const lines = [
        `Chief of Staff — ${snap.project} (${snap.branch})`,
        `Progress: ${snap.progress.overallPct}% (${snap.progress.ticketsDone}/${snap.progress.ticketsTotal}) · Source: ${snap.progress.sourceOfTruth}`,
        `Needs Me: ${snap.needsMe.length} (Auto-resolved: ${snap.autoResolved.length}) · Open PRs: ${snap.prsOpen.length} · Shipped 24h: ${snap.prsMerged.length}`,
        `Telemetry (24h): ${snap.telemetry.spend24h} (${snap.telemetry.tokens24h} tok) · ${snap.telemetry.efficiencyPct}% eff / ${snap.telemetry.reworkPct}% rework`,
        'Next 3 Moves:',
        ...(snap.moves.length
          ? snap.moves.map((m, i) => `  ${i + 1}. ${m.label}`)
          : ['  All clear']),
      ];
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }

    if (name === 'cos_needs_me') {
      const snap = await aggregator.getSnapshot(repoPath);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                project: snap.project,
                needsMe: snap.needsMe,
                autoResolvedCount: snap.autoResolved.length,
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (name === 'cos_open_url') {
      const url = await readDaemonUrl();
      return {
        content: [
          {
            type: 'text',
            text: url
              ? `Chief of Staff cockpit is running at ${url}`
              : 'Chief of Staff daemon is not running yet. Run `cos open` to start and open it.',
          },
        ],
      };
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${name}` }],
    };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
