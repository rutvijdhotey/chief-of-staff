import { describe, it, expect } from 'vitest';
import { renderCockpitHtml, escapeHtml } from '../../web/render.js';
import { buildProjectUrl } from '../../web/url.js';
import type { ProjectSnapshot } from '../../src/types.js';

describe('Variant C web UI renderer', () => {
  it('escapes untrusted HTML in PR titles and session questions to prevent XSS', () => {
    expect(escapeHtml('<img src=x onerror=alert(1)>')).not.toContain('<img');
  });

  it('renders all Variant C sections from a ProjectSnapshot', () => {
    const snap: ProjectSnapshot = {
      project: 'chief-of-staff',
      repoPath: '/tmp/chief-of-staff',
      branch: 'build/cos-v1',
      generatedAt: '2026-12-12T22:00:00Z',
      ghAvailable: true,
      needsMe: [
        {
          id: 'nm-1',
          kind: 'Decision',
          tool: 'claude',
          sessionId: 'sess_1',
          sessionName: 'claude-sess_1',
          ticket: 'T-1',
          title: 'Use <script>alert(1)</script> mutex?',
          age: '5m ago',
          updatedAt: '2026-12-12T21:55:00Z',
          quickReplies: ['Yes, use mutex'],
          logTail: ['[claude] Waiting on decision'],
        },
      ],
      autoResolved: [
        {
          id: 'ar-1',
          kind: 'Decision',
          tool: 'agy',
          sessionId: 'conv-1',
          sessionName: 'agy-conv-1',
          ticket: 'T-0',
          title: 'Old question',
          reason: 'PR #10 merged 2h ago',
          age: '2h ago',
          updatedAt: '2026-12-12T20:00:00Z',
        },
      ],
      prsOpen: [
        {
          id: 'pr-12',
          num: 12,
          title: 'feat: cockpit',
          branch: 'build/cos-v1',
          diff: '+120/-10',
          ci: 'pass',
          ciText: 'CI pass',
          summary: 'Adds Variant C UI',
          age: '10m ago',
          url: 'https://github.com/example/repo/pull/12',
        },
      ],
      prsMerged: [
        { id: 'pr-11', num: 11, title: 'feat: server', mergedAt: '1h ago', summary: 'HTTP/SSE' },
      ],
      agents: [
        {
          id: 'sess_1',
          name: 'claude-sess_1',
          tool: 'claude',
          ticket: 'T-1',
          summary: 'Implementing auth',
          file: 'src/auth.ts',
          collision: false,
          workType: 'Blocked',
          active: true,
          progressPct: 70,
          updatedAt: '2026-12-12T21:55:00Z',
        },
      ],
      alerts: [
        {
          id: 'al-1',
          kind: 'Collision',
          severity: 'red',
          title: 'File collision on src/auth.ts',
          detail: '2 agents editing src/auth.ts',
        },
      ],
      moves: [{ label: 'Merge PR #12: feat: cockpit', type: 'pr', id: 'pr-12' }],
      progress: {
        overallPct: 75,
        ticketsDone: 6,
        ticketsTotal: 8,
        sourceOfTruth: 'docs/TRACKER.md',
        phases: [{ name: 'v1 Build', done: 6, total: 8, pct: 75, current: true }],
      },
      telemetry: {
        spend24h: '$1.20',
        tokens24h: '200k',
        claudeSpend: '$0.80',
        agySpend: '$0.40',
        costPerPr: '$1.20',
        costDelta: 'clean',
        efficiencyPct: 92,
        reworkPct: 8,
        thrashCallouts: [],
      },
    };

    const html = renderCockpitHtml(snap, {
      projects: ['/tmp/chief-of-staff'],
      selectedItemId: 'nm-1',
      cmdFilter: '',
      mergeConfirmId: null,
    });
    expect(html).not.toContain('Next 3 Moves');
    expect(html).toContain('Progress');
    expect(html).toContain('Burn &amp; Rework');
    expect(html).toContain('Shipped 24h (1)');
    expect(html).toContain('Auto-resolved (1)');
    expect(html).toContain('GitHub ↗');
    expect(html).toContain('data-dismiss-alert="al-1"');
    expect(html).not.toContain('claude-sess_1');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('vc-shell term-empty');

    const emptyHtml = renderCockpitHtml(
      { ...snap, needsMe: [] },
      {
        projects: ['/tmp/chief-of-staff'],
        selectedItemId: null,
        cmdFilter: '',
        mergeConfirmId: null,
      },
    );
    expect(emptyHtml).toContain('vc-shell term-empty');
  });

  it('renders expandable plan ticket rows, state badges, and Drift/Blocked alerts with HTML escaping', () => {
    const snap: ProjectSnapshot = {
      project: 'chief-of-staff',
      repoPath: '/tmp/chief-of-staff',
      branch: 'feat/docs-progress',
      generatedAt: new Date().toISOString(),
      ghAvailable: true,
      needsMe: [],
      autoResolved: [],
      prsOpen: [],
      prsMerged: [],
      agents: [],
      alerts: [
        {
          id: 'drift-1',
          kind: 'Drift',
          severity: 'amber',
          title: 'Auth #01 status drift',
          detail: 'README says In progress, ticket file says Done',
        },
        {
          id: 'blocked-1',
          kind: 'Blocked',
          severity: 'amber',
          title: 'Auth #02 blocked',
          detail: 'OAuth (waiting on secret)',
        },
      ],
      moves: [],
      progress: {
        overallPct: 50,
        ticketsDone: 1,
        ticketsTotal: 2,
        sourceOfTruth: 'docs/plans/*-tickets',
        phases: [
          {
            name: 'Auth <script>xss</script>',
            folder: 'auth-tickets',
            done: 1,
            total: 2,
            pct: 50,
            current: true,
            state: 'next: 02',
            tickets: [
              { num: 1, title: 'Login', state: 'done', ref: 'abc123', ready: false },
              { num: 2, title: 'OAuth <b>flow</b>', state: 'to do', ready: true },
            ],
          },
        ],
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
    };

    const html = renderCockpitHtml(snap, {
      projects: ['/tmp/chief-of-staff'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
    });
    expect(html).toContain('plan-details');
    expect(html).toContain('data-plan-key="auth-tickets"');
    expect(html).toContain('next: 02');
    expect(html).toContain('ready');
    expect(html).toContain('[DRIFT]');
    expect(html).toContain('[BLOCKED]');
    expect(html).not.toContain('<script>xss</script>');
    expect(html).not.toContain('<b>flow</b>');
  });

  it('syncs ?repo= query param while preserving other params and hash', () => {
    const next = buildProjectUrl(
      'http://127.0.0.1:4848/?foo=bar&repo=%2Ftmp%2Fold#agents',
      '/Users/alice/Harness',
    );
    expect(next).toBe('/?foo=bar&repo=%2FUsers%2Falice%2FHarness#agents');

    const cleared = buildProjectUrl('http://127.0.0.1:4848/?repo=%2Ftmp%2Fold');
    expect(cleared).toBe('/');
  });

  it('shows active agent count in header and renders inactive agents dimmed as Done', () => {
    const snap: ProjectSnapshot = {
      project: 'chief-of-staff',
      repoPath: '/tmp/chief-of-staff',
      branch: 'main',
      generatedAt: new Date().toISOString(),
      ghAvailable: true,
      needsMe: [],
      autoResolved: [],
      prsOpen: [],
      prsMerged: [],
      agents: [
        {
          id: 'live-1',
          name: 'agy-live',
          tool: 'agy',
          ticket: 'T-01',
          summary: 'Active work',
          file: 'src/a.ts',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 50,
          updatedAt: '2026-12-13T18:00:00Z',
        },
        {
          id: 'done-1',
          name: 'agy-done',
          tool: 'agy',
          ticket: 'T-00',
          summary: 'Old work',
          file: 'src/b.ts',
          collision: false,
          active: false,
          workType: 'Coding',
          progressPct: 100,
          updatedAt: '2026-12-13T14:00:00Z',
        },
      ],
      alerts: [],
      moves: [],
      progress: {
        overallPct: 100,
        ticketsDone: 1,
        ticketsTotal: 1,
        sourceOfTruth: 'docs/TRACKER.md',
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
    };
    const html = renderCockpitHtml(snap, {
      projects: ['/tmp/chief-of-staff'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
    });
    expect(html).toContain('Active Agents (1)');
    expect(html).toContain('Coding · 50%');
    expect(html).toContain('Done');
    expect(html).not.toContain('Coding · 100%');
  });

  it('renders sessionSummary on Needs Me rows with HTML escaping', () => {
    const snap: ProjectSnapshot = {
      project: 'notebound',
      repoPath: '/tmp/notebound',
      branch: 'v2',
      generatedAt: new Date().toISOString(),
      ghAvailable: true,
      needsMe: [
        {
          id: 'nm-1',
          kind: 'Permission',
          tool: 'claude',
          sessionId: 'c2fda56f',
          sessionName: 'claude-c2fda56f',
          sessionSummary: 'Wire <Siri> capture',
          ticket: 'SIRI-01',
          title: 'Bash',
          age: '2m',
          updatedAt: '2026-12-13T14:00:00Z',
          quickReplies: ['Approve'],
          logTail: [],
        },
      ],
      autoResolved: [],
      prsOpen: [],
      prsMerged: [],
      agents: [],
      alerts: [],
      moves: [],
      progress: {
        overallPct: 88,
        ticketsDone: 71,
        ticketsTotal: 81,
        sourceOfTruth: 'docs/plans/*-tickets',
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
    };
    const html = renderCockpitHtml(snap, {
      projects: ['/tmp/notebound'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
    });
    expect(html).toContain('Wire &lt;Siri&gt; capture');
    expect(html).not.toContain('<Siri>');
  });

  it('renders dual Overall + Main progress pills/sub-bar, active-first phase sort, and harness/feature filtering', () => {
    const snap: ProjectSnapshot = {
      project: 'notebound',
      repoPath: '/tmp/notebound',
      branch: 'v2',
      generatedAt: new Date().toISOString(),
      ghAvailable: true,
      needsMe: [
        {
          id: 'nm-c',
          kind: 'Decision',
          tool: 'claude',
          sessionId: 'c1',
          sessionName: 'claude-c1',
          sessionSummary: 'Siri capture parser',
          ticket: '03',
          title: 'Use AST?',
          age: '1m',
          updatedAt: '2026-12-15T10:00:00Z',
          quickReplies: [],
          logTail: [],
        },
        {
          id: 'nm-a',
          kind: 'Decision',
          tool: 'agy',
          sessionId: 'a1',
          sessionName: 'agy-a1',
          sessionSummary: 'Identity cleanup',
          ticket: '01',
          title: 'Drop flag?',
          age: '2m',
          updatedAt: '2026-12-15T10:00:00Z',
          quickReplies: [],
          logTail: [],
        },
      ],
      autoResolved: [],
      prsOpen: [],
      prsMerged: [],
      agents: [],
      alerts: [],
      moves: [],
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
            { name: 'Screen fixes', done: 1, total: 2, pct: 50, state: '1 blocked', group: 'other' },
          ],
        },
        sourceOfTruth: 'docs/plans/*-tickets',
        phases: [
          { name: 'Identity', done: 13, total: 13, pct: 100, state: 'done', group: 'main' },
          {
            name: 'Siri capture',
            done: 2,
            total: 5,
            pct: 40,
            state: 'next: 03',
            current: true,
            group: 'main',
            sourceBranch: 'feat/siri-capture',
          },
        ],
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
    };

    const htmlAll = renderCockpitHtml(snap, {
      projects: ['/tmp/notebound'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
      harnessFilter: 'all',
    });
    expect(htmlAll).toContain('Main 85% (57/67)');
    expect(htmlAll).toContain('Workflow 7/14');
    expect(htmlAll).toContain('Main roadmap');
    expect(htmlAll).toContain('Workflow &amp; Side Plans');
    expect(htmlAll).toContain('data-plan-key="__workflow__"');
    expect(htmlAll).toContain('↳ feat/siri-capture');
    expect(htmlAll.indexOf('Siri capture')).toBeLessThan(htmlAll.indexOf('Identity'));

    const htmlClaude = renderCockpitHtml(snap, {
      projects: ['/tmp/notebound'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
      harnessFilter: 'claude',
    });
    expect(htmlClaude).toContain('Siri capture parser');
    expect(htmlClaude).not.toContain('Identity cleanup');
  });

  it('renders per-session Cost column with API-equiv tooltip and 24h top-bar label (D16)', () => {
    const snap: ProjectSnapshot = {
      project: 'chief-of-staff',
      repoPath: '/tmp/chief-of-staff',
      branch: 'feat/session-cost-telemetry',
      generatedAt: '2026-12-18T12:00:00Z',
      ghAvailable: true,
      needsMe: [],
      autoResolved: [],
      prsOpen: [],
      prsMerged: [],
      agents: [
        {
          id: 's1',
          name: 'claude-s1',
          tool: 'claude',
          ticket: 'D16',
          summary: 'Implement pricing engine',
          file: 'src/engine/pricing.ts',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 60,
          updatedAt: '2026-12-18T11:55:00Z',
          costUsd: 0.14,
          costLabel: '$0.14',
          costEstimated: false,
          primaryModel: 'claude-sonnet-4-6',
          tokenBreakdown: {
            inputTokens: 18_000,
            outputTokens: 2_000,
            cacheReadTokens: 180_000,
            cacheWriteTokens: 0,
            totalTokens: 200_000,
          },
        },
        {
          id: 's2',
          name: 'agy-s2',
          tool: 'agy',
          ticket: 'D16',
          summary: 'Verify UI layout',
          file: 'web/render.ts',
          collision: false,
          active: false,
          workType: 'Reviewing',
          progressPct: 100,
          updatedAt: '2026-12-18T10:00:00Z',
          costUsd: 0.22,
          costLabel: '~$0.22',
          costEstimated: true,
          primaryModel: 'gemini-4-neon-medium',
          tokenBreakdown: {
            inputTokens: 40_000,
            outputTokens: 5_000,
            cacheReadTokens: 100_000,
            cacheWriteTokens: 0,
            totalTokens: 145_000,
          },
        },
      ],
      alerts: [],
      moves: [],
      progress: {
        overallPct: 50,
        ticketsDone: 1,
        ticketsTotal: 2,
        sourceOfTruth: 'docs/plans/*-tickets',
        phases: [],
      },
      telemetry: {
        spend24h: '~$0.36',
        spendEstimated: true,
        tokens24h: '345k',
        claudeSpend: '$0.14',
        agySpend: '~$0.22',
        costPerPr: '—',
        costDelta: 'clean',
        efficiencyPct: 95,
        reworkPct: 5,
        thrashCallouts: [],
      },
    };

    const html = renderCockpitHtml(snap, {
      projects: ['/tmp/chief-of-staff'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
      harnessFilter: 'all',
    });

    expect(html).toContain('24h ~$0.36');
    expect(html).toContain('>Cost<');
    expect(html).toContain('$0.14');
    expect(html).toContain('~$0.22');
    expect(html).toContain('API-equiv (claude-sonnet-4-6): 18k in · 2k out · 180k cache read');
    expect(html).toContain('API-equiv (gemini-4-neon-medium · estimated rate)');
  });

  it('renders per-chat Ctx column with amber/red thresholds and Capacity & Limits in top bar and left rail (D17)', () => {
    const snap: ProjectSnapshot = {
      project: 'chief-of-staff',
      repoPath: '/tmp/chief-of-staff',
      branch: 'feat/context-and-limits',
      generatedAt: '2026-12-19T12:00:00Z',
      ghAvailable: true,
      needsMe: [],
      autoResolved: [],
      prsOpen: [],
      prsMerged: [],
      agents: [
        {
          id: 'a-amber',
          name: 'claude-amber',
          tool: 'claude',
          ticket: 'D17',
          summary: 'Heavy context chat',
          file: 'src/collectors/limits.ts',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 60,
          updatedAt: '2026-12-19T11:55:00Z',
          costUsd: 0.45,
          costLabel: '$0.45',
          primaryModel: 'claude-sonnet-4-6',
          contextTokens: 142_000,
          contextWindow: 200_000,
          contextPct: 71,
          contextLabel: '142k/200k',
        },
        {
          id: 'a-red',
          name: 'claude-red',
          tool: 'claude',
          ticket: 'D17',
          summary: 'Near-full chat',
          file: 'web/render.ts',
          collision: false,
          active: true,
          workType: 'Coding',
          progressPct: 80,
          updatedAt: '2026-12-19T11:50:00Z',
          costUsd: 1.2,
          costLabel: '$1.20',
          primaryModel: 'claude-sonnet-4-6',
          contextTokens: 176_000,
          contextWindow: 200_000,
          contextPct: 88,
          contextLabel: '176k/200k',
        },
        {
          id: 'a-empty',
          name: 'agy-empty',
          tool: 'agy',
          ticket: 'D17',
          summary: 'Fresh chat',
          file: '—',
          collision: false,
          active: true,
          workType: 'Planning',
          progressPct: 10,
          updatedAt: '2026-12-19T11:40:00Z',
        },
      ],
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
        spend24h: '$1.65',
        tokens24h: '500k',
        claudeSpend: '$1.65',
        agySpend: '$0.00',
        costPerPr: '—',
        costDelta: 'clean',
        efficiencyPct: 98,
        reworkPct: 2,
        thrashCallouts: [],
      },
      capacity: {
        claude: {
          source: 'statusline',
          updatedAt: '2026-12-19T11:59:00Z',
          session5h: {
            usedPct: 42,
            remainingPct: 58,
            resetsAt: '2026-12-19T14:14:00Z',
            resetLabel: '2h14m',
            tokens: 180_000,
            usd: 0.9,
            usdEstimated: false,
            label: '42% (2h14m)',
            stale: false,
          },
          weekly7d: {
            usedPct: 78,
            remainingPct: 22,
            resetsAt: '2026-12-24T00:00:00Z',
            resetLabel: '4d12h',
            tokens: 1_500_000,
            usd: 6.4,
            usdEstimated: false,
            label: '78% (4d12h)',
            stale: false,
          },
        },
        agy: {
          source: 'rollup',
          session5h: {
            tokens: 640_000,
            usd: 0.95,
            usdEstimated: true,
            label: '640k (~$0.95)',
          },
          weekly7d: {
            tokens: 4_200_000,
            usd: 6.1,
            usdEstimated: true,
            label: '4.2M (~$6.10)',
          },
        },
      },
    };

    const html = renderCockpitHtml(snap, {
      projects: ['/tmp/chief-of-staff'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
      harnessFilter: 'all',
    });

    expect(html).toContain('>Ctx<');
    expect(html).toContain('142k · 71%');
    expect(html).toContain('ctx-amber');
    expect(html).toContain('176k · 88%');
    expect(html).toContain('ctx-red');
    expect(html).toContain('5h 42% (2h14m)');
    expect(html).toContain('7d 78%');
    expect(html).toContain('Capacity &amp; Limits');
    expect(html).toContain('58% left');
    expect(html).toContain('22% left');
    expect(html).toContain('640k (~$0.95)');
    expect(html).toContain('4.2M (~$6.10)');

    // Stale window renders neutral resetting pill without red/amber high %
    snap.capacity!.claude.session5h = {
      tokens: 180_000,
      usd: 0.9,
      usdEstimated: false,
      label: 'resetting',
      resetLabel: 'resetting',
      stale: true,
    };
    const staleHtml = renderCockpitHtml(snap, {
      projects: ['/tmp/chief-of-staff'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
      harnessFilter: 'all',
    });
    expect(staleHtml).toContain('5h resetting');
    expect(staleHtml).not.toContain('5h 42%');
  });

  it('renders Variant A vertical road lanes, expandable handoff trails, standalone strip, and escapes XSS in lane fields (D18)', () => {
    const snap: ProjectSnapshot = {
      project: 'notebound',
      repoPath: '/tmp/notebound',
      branch: 'v2',
      generatedAt: '2026-12-22T08:05:00Z',
      ghAvailable: true,
      needsMe: [],
      autoResolved: [],
      prsOpen: [],
      prsMerged: [],
      agents: [],
      lanes: [
        {
          id: 'lane-blog',
          name: 'blog-story',
          branch: 'claude/blog-story<script>alert(1)</script>',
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
            contextTokens: 76_000,
            contextWindow: 200_000,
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
      alerts: [],
      moves: [],
      progress: {
        overallPct: 97,
        ticketsDone: 58,
        ticketsTotal: 60,
        sourceOfTruth: 'docs/plans/*-tickets',
        phases: [],
      },
      telemetry: {
        spend24h: '$120.19',
        tokens24h: '245.5M',
        claudeSpend: '$120.19',
        agySpend: '$0.00',
        costPerPr: '—',
        costDelta: 'clean',
        efficiencyPct: 97,
        reworkPct: 3,
        thrashCallouts: [
          { id: 'th-1', sessionId: 's1', sessionName: 'claude-old', file: 'a.ts', detail: 'noisy thrash', reworkTokens: 100 },
        ],
      },
    };

    const html = renderCockpitHtml(snap, {
      projects: ['/tmp/notebound'],
      selectedItemId: null,
      cmdFilter: '',
      mergeConfirmId: null,
    });
    expect(html).toContain('Parallel Lanes (1 workstream · 1 live)');
    expect(html).toContain('road-grid');
    expect(html).toContain('LANE 1');
    expect(html).toContain('↳ 2 handoffs · live');
    expect(html).toContain('Blog 09: approve and read');
    expect(html).toContain('STANDALONE (1):');
    expect(html).toContain('App branding folder');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('noisy thrash');

    // Finished and parked lanes collapse into one row each and stay visible with no open lanes.
    const closed = { ...snap.lanes![0], name: 'old<b>', reason: 'PR #5 merged 2h ago<i>' };
    const closedHtml = renderCockpitHtml(
      {
        ...snap,
        lanes: [],
        finishedLanes: [{ ...closed, status: 'finished' }],
        parkedLanes: [{ ...closed, status: 'parked', reason: 'Quiet 3d · worktree open' }],
      },
      { projects: ['/tmp/notebound'], selectedItemId: null, cmdFilter: '', mergeConfirmId: null },
    );
    expect(closedHtml).toContain('DONE 24H (1):');
    expect(closedHtml).toContain('PR #5 merged 2h ago&lt;i&gt;');
    expect(closedHtml).toContain('PARKED (1):');
    expect(closedHtml).toContain('Quiet 3d · worktree open');
    expect(closedHtml).not.toContain('old<b>');
  });
});
