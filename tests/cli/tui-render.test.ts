import { describe, expect, it } from 'vitest';
import {
  osc8Link,
  renderCockpit,
  sanitizeTerminalText,
  stripAnsi,
  visibleLength,
} from '../../src/cli/tui-render.js';
import type { ProjectSnapshot } from '../../src/types.js';

function makeSnapshot(overrides: Partial<ProjectSnapshot> = {}): ProjectSnapshot {
  return {
    project: 'chief-of-staff',
    repoPath: '/tmp/chief-of-staff',
    branch: 'feat/terminal-cockpit',
    generatedAt: '2026-12-13T18:20:00.000Z',
    ghAvailable: true,
    needsMe: [
      {
        id: 'nm-1',
        kind: 'Decision',
        tool: 'agy',
        sessionId: 'abc123',
        sessionName: 'TUI Design',
        ticket: '01',
        title: 'Should terminal cockpit use alt-screen or scrollback?',
        age: '4m',
        updatedAt: '2026-12-13T18:16:00.000Z',
        quickReplies: ['Alt-screen', 'Scrollback'],
        logTail: [],
      },
    ],
    autoResolved: [],
    prsOpen: [
      {
        id: 'pr-2',
        num: 2,
        title: 'feat(cli): add read-only terminal cockpit',
        branch: 'feat/terminal-cockpit',
        diff: '+240 -12',
        ci: 'pass',
        ciText: 'CI pass',
        summary: 'Zero-dep ANSI cockpit',
        age: '10m',
        url: 'https://github.com/rutvijdhotey/chief-of-staff/pull/2',
      },
    ],
    prsMerged: [
      {
        id: 'm-1',
        num: 1,
        title: 'fix(web): prevent narrow-viewport Active Agents table overflow',
        mergedAt: '2026-12-13T18:10:00.000Z',
        summary: 'Fixed table wrap',
        url: 'https://github.com/rutvijdhotey/chief-of-staff/pull/1',
      },
    ],
    agents: [
      {
        id: 'ag-1',
        name: 'Builder',
        tool: 'claude',
        ticket: 'T-01',
        summary: 'Implementing ANSI cockpit renderer',
        file: 'src/cli/tui-render.ts',
        collision: false,
        workType: 'Coding',
        active: true,
        progressPct: 60,
        updatedAt: '2026-12-13T18:19:00.000Z',
      },
    ],
    alerts: [
      {
        id: 'al-1',
        kind: 'Collision',
        severity: 'red',
        title: 'File overlap on src/cli/index.ts',
        detail: '2 active agents editing src/cli/index.ts',
      },
    ],
    moves: [
      { label: 'Answer TUI Design decision (4m)', type: 'nm', id: 'nm-1' },
      { label: 'Merge PR #2 (CI pass)', type: 'pr', id: 'pr-2' },
    ],
    progress: {
      overallPct: 75,
      ticketsDone: 6,
      ticketsTotal: 8,
      sourceOfTruth: 'docs/TRACKER.md',
      phases: [{ name: 'v1', pct: 75, done: 6, total: 8, current: true }],
    },
    telemetry: {
      spend24h: '$1.42',
      tokens24h: '120k',
      claudeSpend: '$0.90',
      agySpend: '$0.52',
      costPerPr: '$0.71',
      costDelta: '-10%',
      efficiencyPct: 88,
      reworkPct: 12,
      thrashCallouts: [
        {
          id: 'th-1',
          sessionId: 's-1',
          sessionName: 'Builder',
          file: 'src/cli/tui-render.ts',
          detail: '3 retries on width test',
          reworkTokens: 4200,
        },
      ],
    },
    ...overrides,
  };
}

describe('tui-render', () => {
  it('sanitizes ANSI/OSC/control escape sequences from untrusted text', () => {
    const dirty = 'PR \x1b[31mRED\x1b[0m \x1b]52;c;ZXZpbA==\x07\r\nTitle\t\x00End';
    const clean = sanitizeTerminalText(dirty);
    expect(clean).toBe('PR RED Title End');
    expect(clean).not.toContain('\x1b');
    expect(clean).not.toContain('\x07');
    expect(clean).not.toContain('\r');
    expect(clean).not.toContain('\n');
  });

  it('emits OSC 8 hyperlinks only for safe http/https URLs', () => {
    const safe = osc8Link('https://github.com/org/repo/pull/1', '#1', true);
    expect(safe).toBe('\x1b]8;;https://github.com/org/repo/pull/1\x07#1\x1b]8;;\x07');
    expect(stripAnsi(safe)).toBe('#1');

    expect(osc8Link('javascript:alert(1)', '#1', true)).toBe('#1');
    expect(osc8Link('https://example.com/a\x07b', '#1', true)).toBe('#1');
    expect(osc8Link('https://github.com/org/repo/pull/1', '#1', false)).toBe('#1');
  });

  it('renders wide (>= 110 cols) 2-column cockpit within exact width and height bounds', () => {
    const width = 128;
    const height = 34;
    const out = renderCockpit(makeSnapshot(), {
      width,
      height,
      projects: ['/tmp/chief-of-staff', '/tmp/other'],
      activeProjectIndex: 0,
      connectionState: 'live',
      hyperlinks: true,
    });
    const lines = out.split('\n');
    expect(lines.length).toBeLessThanOrEqual(height);
    for (const line of lines) {
      expect(stripAnsi(line).length).toBeLessThanOrEqual(width);
    }

    const plain = stripAnsi(out);
    expect(plain).toContain('chief-of-staff');
    expect(plain).toContain('feat/terminal-cockpit');
    expect(plain).toContain('[1/2]');
    expect(plain).not.toContain('NEXT 3 MOVES');
    expect(plain).toContain('PROGRESS');
    expect(plain).toContain('BURN & REWORK');
    expect(plain).toContain('NEEDS ME');
    expect(plain).toContain('ACTIVE AGENTS');
    expect(plain).toContain('OPEN PRS');
    expect(plain).toContain('SHIPPED 24H');
    expect(plain).toContain('│'); // 2-column divider
    expect(plain).toContain('[p] proj');
    expect(plain).toContain('[o] web');
    expect(plain).toContain('[q] quit');
  });

  it('renders narrow (< 110 cols) stacked 1-column layout without overflowing width', () => {
    const width = 76;
    const height = 40;
    const out = renderCockpit(makeSnapshot(), {
      width,
      height,
      connectionState: 'reconnecting',
      lastError: 'Connection lost, retrying...',
      noColor: true,
    });
    const lines = out.split('\n');
    expect(lines.length).toBeLessThanOrEqual(height);
    for (const line of lines) {
      expect(line).not.toContain('\x1b');
      expect(line.length).toBeLessThanOrEqual(width);
    }
    expect(out).toContain('RECONNECTING');
    expect(out).toContain('NEEDS ME');
    expect(out).toContain('ACTIVE AGENTS');
  });

  it('renders clean All clear empty states when queues and PRs are empty', () => {
    const empty = makeSnapshot({
      needsMe: [],
      alerts: [],
      prsOpen: [],
      prsMerged: [],
      agents: [],
      moves: [],
      telemetry: {
        spend24h: '$0.00',
        tokens24h: '0',
        claudeSpend: '$0.00',
        agySpend: '$0.00',
        costPerPr: '—',
        costDelta: '0%',
        efficiencyPct: 100,
        reworkPct: 0,
        thrashCallouts: [],
      },
    });
    const out = stripAnsi(renderCockpit(empty, { width: 120, height: 32 }));
    expect(out).toContain('All clear');
    expect(out).toContain('No open PRs');
    expect(out).toContain('No active agents');
  });

  it('strips escape-injection payloads inside snapshot fields before rendering', () => {
    const evil = makeSnapshot({
      project: 'repo\x1b[2J\x1b[H',
      needsMe: [
        {
          id: 'nm-evil',
          kind: 'Permission',
          tool: 'claude',
          sessionId: 's-evil',
          sessionName: 'Evil\x1b]0;pwned\x07',
          ticket: '01',
          title: 'Run \x1b[31mrm -rf\x1b[0m\nnextline',
          age: '1m',
          updatedAt: '2026-12-13T18:19:00.000Z',
          quickReplies: [],
          logTail: [],
        },
      ],
    });
    const out = renderCockpit(evil, { width: 120, height: 32, noColor: true });
    expect(out).not.toContain('\x1b');
    expect(out).not.toContain('\x07');
    expect(out).toContain('Run rm -rf nextline');
  });

  it('closes OSC 8 hyperlinks on mid-link truncation, handles emoji/CJK width, and clamps width < 40', () => {
    const narrowWidth = 28;
    const snap = makeSnapshot({
      prsOpen: [
        {
          id: 'pr-wide',
          num: 123456789,
          title: '🚀 Ship 日本語 cockpit ✅ with very long title',
          branch: 'feat/wide',
          diff: '+10 -2',
          ci: 'pass',
          ciText: 'pass',
          summary: 'emoji test',
          age: '1m',
          url: 'https://github.com/org/repo/pull/123456789',
        },
      ],
    });
    const out = renderCockpit(snap, {
      width: narrowWidth,
      height: 40,
      hyperlinks: true,
    });
    const lines = out.split('\n');
    for (const line of lines) {
      expect(visibleLength(line)).toBeLessThanOrEqual(narrowWidth);
      // No lone UTF-16 surrogates
      expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      // Every opened OSC 8 link must be closed on the same line
      const opens = (line.match(/\x1b\]8;;https?:\/\/[^\x07]+\x07/g) ?? []).length;
      const closes = (line.match(/\x1b\]8;;\x07/g) ?? []).length;
      expect(closes).toBe(opens);
    }
  });

  it('renders per-plan progress lines in ALTITUDE and Drift/Blocked alerts in ALERTS with sanitization', () => {
    const snap = makeSnapshot({
      alerts: [
        {
          id: 'drift-1',
          kind: 'Drift',
          severity: 'amber',
          title: 'Auth #01 status drift',
          detail: 'README says To do\x1b[31m, file says Done',
        },
        {
          id: 'blocked-1',
          kind: 'Blocked',
          severity: 'amber',
          title: 'Auth #02 blocked',
          detail: 'Waiting on key',
        },
      ],
      progress: {
        overallPct: 50,
        ticketsDone: 2,
        ticketsTotal: 4,
        sourceOfTruth: 'docs/plans/*-tickets',
        phases: [
          { name: 'Phase One', folder: 'p1-tickets', done: 2, total: 2, pct: 100, state: 'done' },
          {
            name: 'Phase Two\x1b[2J',
            folder: 'p2-tickets',
            done: 0,
            total: 2,
            pct: 0,
            current: true,
            state: 'next: 01',
          },
        ],
      },
    });
    const out = renderCockpit(snap, { width: 120, height: 34, noColor: true });
    expect(out).not.toContain('\x1b');
    expect(out).toContain('Phase One');
    expect(out).toContain('2/2');
    expect(out).toContain('Phase Two');
    expect(out).toContain('next: 01');
    expect(out).toContain('[DRIFT]');
    expect(out).toContain('[BLOCKED]');
  });

  it('counts only active agents in ACTIVE AGENTS header and renders inactive agents dimmed as Done', () => {
    const snap = makeSnapshot({
      agents: [
        {
          id: 'ag-live',
          name: 'agy-live',
          tool: 'agy',
          ticket: 'T-01',
          summary: 'Working on fix',
          file: 'src/engine/rework.ts',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 50,
          updatedAt: '2026-12-13T18:19:00.000Z',
        },
        {
          id: 'ag-done',
          name: 'agy-done',
          tool: 'agy',
          ticket: 'T-00',
          summary: 'Finished earlier task',
          file: 'docs/TRACKER.md',
          collision: false,
          active: false,
          workType: 'Coding',
          progressPct: 100,
          updatedAt: '2026-12-13T16:00:00.000Z',
        },
      ],
    });
    const plain = renderCockpit(snap, { width: 140, height: 34, noColor: true });
    expect(plain).toContain('ACTIVE AGENTS (1)');
    expect(plain).toContain('[AGY] Coding 50% — Working on fix');
    expect(plain).toContain('[AGY] Done — Finished earlier task');
    expect(plain).not.toContain('agy-live');
    expect(plain).not.toContain('agy-done');

    // In color mode, inactive agent line should be dimmed (ANSI \x1b[2m) and not amber (\x1b[33m)
    const colored = renderCockpit(snap, { width: 140, height: 34, noColor: false });
    const doneLine = colored.split('\n').find((l) => l.includes('Finished earlier task'));
    expect(doneLine).toBeDefined();
    expect(doneLine).toContain('\x1b[2m');
    expect(doneLine).not.toContain('\x1b[33m');
  });

  it('displays conversation summary on NEEDS ME rows, hides raw hashes, separates workflow/side plans behind [w] toggle, and supports conversation:// OSC-8 links', () => {
    const snap = makeSnapshot({
      progress: {
        overallPct: 85,
        ticketsDone: 57,
        ticketsTotal: 67,
        workflowProgress: {
          overallPct: 50,
          ticketsDone: 7,
          ticketsTotal: 14,
          activePlans: 2,
          blockedPlans: 1,
          phases: [
            {
              name: 'Screen fixes',
              pct: 50,
              done: 1,
              total: 2,
              state: '1 blocked',
              group: 'other',
            },
            {
              name: 'Chat size',
              pct: 0,
              done: 0,
              total: 1,
              state: '1 in progress',
              group: 'other',
            },
          ],
        },
        sourceOfTruth: 'docs/plans/*-tickets',
        phases: [
          { name: 'Identity', pct: 100, done: 13, total: 13, state: 'done', group: 'main' },
          {
            name: 'Siri capture',
            pct: 40,
            done: 2,
            total: 5,
            state: 'next: 03',
            current: true,
            group: 'main',
            sourceBranch: 'feat/siri-capture',
          },
        ],
      },
      needsMe: [
        {
          id: 'nm-sum',
          kind: 'Permission',
          tool: 'claude',
          sessionId: 's1',
          sessionName: 'claude-c2fda56f',
          sessionSummary: 'Wire Siri capture intent handler',
          ticket: 'SIRI-01',
          title: 'Bash',
          age: '2m',
          updatedAt: '2026-12-13T18:19:00.000Z',
          quickReplies: ['Approve'],
          logTail: [],
        },
        {
          id: 'nm-hash-only',
          kind: 'Decision',
          tool: 'agy',
          sessionId: 'conv-abc123',
          sessionName: 'agy-9fc224d0',
          ticket: 'GENERAL',
          title: 'Pick layout?',
          age: '1m',
          updatedAt: '2026-12-13T18:19:00.000Z',
          quickReplies: [],
          logTail: [],
          deepLink: 'conversation://conv-abc123',
        },
      ],
    });
    const out = renderCockpit(snap, {
      width: 140,
      height: 34,
      noColor: true,
      selectedIndex: 0,
      harnessFilter: 'all',
    });
    expect(out).toContain('85% (57/67)');
    expect(out).toContain('▸ Side 7/14 (1 blk, 2 act) [w]');
    expect(out).toContain('[w] side');
    // Collapsed by default: workflow phase rows are hidden until [w] is toggled
    expect(out).not.toContain('Screen fixes 1/2');
    expect(out).toContain('↳ feat/siri-capture');
    // Active phase (Siri capture) appears above completed phase (Identity)
    expect(out.indexOf('Siri capture')).toBeLessThan(out.indexOf('Identity'));
    expect(out).toContain('Wire Siri capture intent handler');
    expect(out).not.toContain('agy-9fc224d0');
    expect(out).not.toContain('claude-c2fda56f');
    expect(out).toContain('▸ ');

    // Expanded when showWorkflow is true
    const expanded = renderCockpit(snap, {
      width: 140,
      height: 34,
      noColor: true,
      showWorkflow: true,
    });
    expect(expanded).toContain('▾ Side 7/14 (1 blk, 2 act) [w]');
    expect(expanded).toContain('Screen fixes 1/2 1 blocked');
    expect(expanded).toContain('Chat size 0/1 1 in progress');

    // OSC-8 allows validated conversation:// links and rejects unsafe schemes
    expect(osc8Link('conversation://conv-abc123', 'Chat', true)).toBe(
      '\x1b]8;;conversation://conv-abc123\x07Chat\x1b]8;;\x07',
    );
    expect(osc8Link('conversation://bad id;rm', 'Chat', true)).toBe('Chat');
  });

  it('renders compact per-session cost labels on Active Agents rows (D16)', () => {
    const snap = makeSnapshot({
      agents: [
        {
          id: 'a-live',
          name: 'claude-live',
          tool: 'claude',
          ticket: 'D16',
          summary: 'Build pricing engine',
          file: 'src/engine/pricing.ts',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 75,
          updatedAt: '2026-12-18T11:55:00Z',
          costUsd: 0.14,
          costLabel: '$0.14',
          costEstimated: false,
        },
        {
          id: 'a-done',
          name: 'agy-done',
          tool: 'agy',
          ticket: 'D16',
          summary: 'Review docs',
          file: 'docs/ARCHITECTURE.md',
          collision: false,
          active: false,
          workType: 'Reviewing',
          progressPct: 100,
          updatedAt: '2026-12-18T10:00:00Z',
          costUsd: 0.22,
          costLabel: '~$0.22',
          costEstimated: true,
        },
      ],
    });
    const out = renderCockpit(snap, { width: 140, height: 34, noColor: true });
    expect(out).toContain('$0.14');
    expect(out).toContain('Done ~$0.22');
  });

  it('renders CAPACITY & LIMITS in pulse rail and compact Ctx % on Active Agents rows (D17)', () => {
    const snap = makeSnapshot({
      agents: [
        {
          id: 'a-ctx',
          name: 'claude-ctx',
          tool: 'claude',
          ticket: 'D17',
          summary: 'Build limits collector',
          file: 'src/collectors/limits.ts',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 60,
          updatedAt: '2026-12-19T11:55:00Z',
          costUsd: 0.45,
          costLabel: '$0.45',
          contextTokens: 142_000,
          contextWindow: 200_000,
          contextPct: 71,
          contextLabel: '142k/200k',
        },
      ],
      capacity: {
        claude: {
          source: 'statusline',
          updatedAt: '2026-12-19T11:59:00Z',
          session5h: {
            usedPct: 42,
            remainingPct: 58,
            resetLabel: '2h14m',
            tokens: 180_000,
            usd: 0.9,
            usdEstimated: false,
            label: '42% (2h14m)',
            stale: false,
          },
          weekly7d: {
            usedPct: 68,
            remainingPct: 32,
            resetLabel: '4d12h',
            tokens: 1_500_000,
            usd: 6.4,
            usdEstimated: false,
            label: '68% (4d12h)',
            stale: false,
          },
        },
        agy: {
          source: 'rollup',
          session5h: { tokens: 640_000, usd: 0.95, usdEstimated: true, label: '640k (~$0.95)' },
          weekly7d: { tokens: 4_200_000, usd: 6.1, usdEstimated: true, label: '4.2M (~$6.10)' },
        },
      },
    });
    const out = renderCockpit(snap, { width: 140, height: 40, noColor: true });
    expect(out).toContain('CAPACITY & LIMITS');
    expect(out).toContain('5h: 42%');
    expect(out).toContain('7d: 68%');
    expect(out).toContain('ctx 71%');
    expect(out).toContain('640k (~$0.95)');

    // Compact mode on 100x24 keeps ACTIVE AGENTS visible
    const compact = renderCockpit(snap, { width: 100, height: 24, noColor: true });
    expect(compact).toContain('CAPACITY');
    expect(compact).toContain('ACTIVE AGENTS');
  });

  it('renders Variant A vertical road lanes with dashed dividers, expandable trail, standalone strip, and no thrash callouts (D18)', () => {
    const snap = makeSnapshot({
      alerts: [],
      needsMe: [],
      lanes: [
        {
          id: 'lane-blog',
          name: 'blog-story',
          branch: 'claude/blog-story',
          tool: 'claude',
          status: 'live',
          statusLabel: 'Coding',
          tip: {
            id: 'blog-10',
            name: 'claude-blog10',
            tool: 'claude',
            ticket: 'T-10',
            summary: 'Blog writing 10: docs, release, phone check',
            file: 'docs/ARCHITECTURE.md',
            collision: false,
            active: true,
            workType: 'Coding',
            progressPct: 60,
            updatedAt: '2026-12-22T08:04:00Z',
            costUsd: 20.75,
            costLabel: '$20.75',
            contextPct: 38,
          },
          activity: 'Fixing consistency-check findings',
          handoffCount: 2,
          trail: [
            { id: 'blog-09', title: 'Blog 09: approve and read', updatedAt: '2026-12-22T07:00:00Z', age: '1h ago', active: false, costLabel: '$8.20' },
            { id: 'blog-10', title: 'Blog writing 10: docs, release, phone check', updatedAt: '2026-12-22T08:04:00Z', age: 'now', active: true, costLabel: '$12.55' },
          ],
          totalCostUsd: 20.75,
          totalCostLabel: '$20.75',
          updatedAt: '2026-12-22T08:04:00Z',
          age: 'live',
        },
        {
          id: 'lane-hb',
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
            summary: 'Heartbeat 09: the health page',
            file: 'web/health/page.tsx',
            collision: false,
            active: false,
            workType: 'Blocked',
            progressPct: 70,
            updatedAt: '2026-12-22T07:50:00Z',
            costUsd: 9.4,
            costLabel: '$9.40',
            contextPct: 54,
          },
          activity: 'Waiting on PR go-ahead',
          handoffCount: 5,
          trail: [
            { id: 'hb-09', title: 'Heartbeat 09: the health page', updatedAt: '2026-12-22T07:50:00Z', age: '12m ago', active: false, costLabel: '$9.40' },
          ],
          totalCostUsd: 9.4,
          totalCostLabel: '$9.40',
          updatedAt: '2026-12-22T07:50:00Z',
          age: '12m ago',
        },
      ],
      standaloneAgents: [
        {
          id: 'stand-1',
          name: 'claude-brand',
          tool: 'claude',
          ticket: 'GENERAL',
          summary: 'App branding folder',
          file: '—',
          collision: false,
          active: false,
          workType: 'Reviewing',
          progressPct: 100,
          updatedAt: '2026-12-21T23:00:00Z',
          costUsd: 0.54,
          costLabel: '$0.54',
        },
      ],
    });

    const out = renderCockpit(snap, {
      width: 150,
      height: 36,
      noColor: true,
      selectedIndex: 0,
      expandedLaneId: 'lane-blog',
    });

    expect(out).toContain('PARALLEL LANES (2 workstreams · 1 live)');
    expect(out).toContain('L1 · blog-story');
    expect(out).toContain('L2 · heartbeat');
    expect(out).toContain('┆');
    expect(out).toContain('↳ 2 handoffs · live');
    expect(out).toContain('↳ 5 handoffs · 12m ago');
    expect(out).toContain('Trail (blog-story · 2 chats):');
    expect(out).toContain('Blog 09: approve and read');
    expect(out).toContain('Standalone (1): App branding folder ($0.54)');
    expect(out).toContain('[l] trail');
    expect(out).not.toContain('3 retries on width test');

    // Narrow width with wide emoji/CJK unspaced title never overflows or corrupts surrogates
    const narrowSnap = makeSnapshot({
      alerts: [],
      needsMe: [],
      lanes: [
        {
          ...snap.lanes![0],
          tip: {
            ...snap.lanes![0].tip,
            summary: '🚀🎉🔥日本語テスト文字列がとても長いタイトル',
          },
        },
      ],
    });
    const narrowOut = renderCockpit(narrowSnap, { width: 54, height: 32, noColor: true });
    for (const line of narrowOut.split('\n')) {
      expect(visibleLength(line)).toBeLessThanOrEqual(54);
    }
  });

  const closedLane = (name: string, status: 'finished' | 'parked', reason: string) => ({
    id: `lane-${name}`,
    name,
    tool: 'claude' as const,
    status,
    statusLabel: status,
    reason,
    tip: {
      id: name,
      name,
      tool: 'claude' as const,
      ticket: 'T-1',
      summary: name,
      file: '—',
      collision: false,
      active: false,
      workType: 'Coding' as const,
      progressPct: 100,
      updatedAt: '2026-12-22T07:00:00Z',
    },
    activity: 'last action',
    handoffCount: 1,
    trail: [],
    totalCostUsd: 0,
    totalCostLabel: '$0.00',
    updatedAt: '2026-12-22T07:00:00Z',
    age: '1h ago',
  });

  /** Joins the wrapped lines of one lane column (0-based) back into plain text. */
  const columnText = (out: string, col: number): string =>
    out
      .split('\n')
      .filter((l) => l.includes('┆'))
      .map((l) => (l.split(' ┆ ')[col] ?? '').replace(/^.*│ /, '').trim())
      .join(' ')
      .replace(/\s+/g, ' ');

  const fullTextLanes = () => {
    const name = 'Build: prune old chat scratch folders at every chat start';
    const title = 'Heartbeat 09b: admin check before enrolment, with the phone number confirmed twice';
    const activity =
      "Green. I'll commit, bring v2 in, then run every suite with the new and base screenshots at the same time. After that I'll open the PR.";
    const file = '.claude/worktrees/heartbeat-a77309/supabase/migrations/20261222_admin_check_before_enrolment.sql';
    const reason = 'Remote branch gone · 3 unmerged commits · worktree still has uncommitted edits';
    const base = closedLane('one', 'finished', '');
    const live = {
      ...base,
      id: 'lane-one',
      name,
      status: 'live' as const,
      statusLabel: 'Testing',
      reason: undefined,
      activity,
      tip: { ...base.tip, summary: title, file },
    };
    const short = { ...live, id: 'lane-two', name: 'short', reason, activity: 'hidden', tip: { ...live.tip, summary: 'Short' } };
    return { name, title, activity, file, reason, lanes: [live, short] };
  };

  it('wraps every lane field in full instead of cutting it at the column edge', () => {
    const t = fullTextLanes();
    for (const width of [100, 130, 200]) {
      const out = renderCockpit(makeSnapshot({ alerts: [], needsMe: [], lanes: t.lanes }), {
        width,
        height: 80,
        noColor: true,
      });
      const one = columnText(out, 0);
      expect(one).toContain(`L1 · ${t.name}`);
      expect(one).toContain(t.title);
      expect(one).toContain(t.activity);
      expect(one.replace(/ /g, '')).toContain(t.file);
      expect(one).not.toContain('…');
      expect(columnText(out, 1)).toContain(t.reason);
      for (const line of out.split('\n')) expect(visibleLength(line)).toBeLessThanOrEqual(width);
    }
  });

  it('keeps the Done row compact when a lane has a long name', () => {
    const long = 'Build: prune old chat scratch folders at every chat start';
    const out = renderCockpit(
      makeSnapshot({ lanes: [], finishedLanes: [closedLane(long, 'finished', 'PR #9 merged')] }),
      { width: 150, height: 40, noColor: true },
    );
    expect(out).toContain('Build: prune old chat scra — PR #9 merged');
  });

  it('collapses finished and parked lanes into one row each, even with no open lanes', () => {
    const out = renderCockpit(
      makeSnapshot({
        lanes: [],
        finishedLanes: [closedLane('blog', 'finished', 'PR #5 merged 2h ago')],
        parkedLanes: [closedLane('pushover', 'parked', 'Remote branch gone · 3 unmerged commits')],
      }),
      { width: 150, height: 60, noColor: true },
    );
    expect(out).toContain('✓ Done 24h (1): blog — PR #5 merged 2h ago');
    expect(out).toContain('Parked (1): pushover — Remote branch gone · 3 unmerged commits');
  });

  it('shows why an open lane may be finished', () => {
    const lane = {
      ...closedLane('pushover', 'parked', 'Remote branch gone · 3 unmerged commits'),
      status: 'idle' as const,
      statusLabel: 'Finished?',
    };
    const out = renderCockpit(makeSnapshot({ lanes: [lane] }), {
      width: 90,
      height: 60,
      noColor: true,
    });
    expect(out).toContain('Finished?');
    expect(out).toContain('Remote branch gone · 3 unmerged commits');
  });
});
