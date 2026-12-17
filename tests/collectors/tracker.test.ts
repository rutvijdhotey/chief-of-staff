import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { detectProjectProgress } from '../../src/collectors/tracker.js';

const execFileAsync = promisify(execFile);

const emptyCtx = {
  openPrs: [],
  mergedPrs: [],
  sessions: [],
};

describe('tracker auto-detector', () => {
  it('prioritizes docs/plans/*-tickets/README.md tables over TRACKER.md checkboxes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-ticket-tables-'));
    await mkdir(join(dir, 'docs', 'plans', 'alpha-tickets'), { recursive: true });
    await mkdir(join(dir, 'docs', 'plans', 'beta-tickets'), { recursive: true });

    // TRACKER.md has only 1 unchecked box — ticket tables should win
    await writeFile(join(dir, 'docs', 'TRACKER.md'), '## Next actions\n- [ ] One box\n');

    await writeFile(
      join(dir, 'docs', 'plans', 'alpha-tickets', 'README.md'),
      [
        '# Alpha Plan — Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Setup](01-setup.md) | None | Done (`abc1234`) |',
        '| [02: Parser](02-parser.md) | 01 | Done (`def5678`) |',
      ].join('\n'),
    );

    await writeFile(
      join(dir, 'docs', 'plans', 'beta-tickets', 'README.md'),
      [
        '# Beta Plan: Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Schema](01-schema.md) | None | Done (`111aaa`) |',
        '| [02: API](02-api.md) | 01 | To do |',
        '| [03: UI](03-ui.md) | 01–02 | To do |',
      ].join('\n'),
    );

    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.sourceOfTruth).toBe('docs/plans/*-tickets');
    expect(prog.ticketsDone).toBe(3);
    expect(prog.ticketsTotal).toBe(5);
    expect(prog.overallPct).toBe(60);
    expect(prog.phases).toHaveLength(2);

    // Incomplete phase (Beta Plan) sorts ahead of completed phase (Alpha Plan)
    const [beta, alpha] = prog.phases;
    expect(alpha.name).toBe('Alpha Plan');
    expect(alpha.done).toBe(2);
    expect(alpha.total).toBe(2);
    expect(alpha.pct).toBe(100);
    expect(alpha.state).toBe('done');
    expect(alpha.current).toBeFalsy();

    expect(beta.name).toBe('Beta Plan');
    expect(beta.done).toBe(1);
    expect(beta.total).toBe(3);
    expect(beta.pct).toBe(33);
    expect(beta.state).toBe('next: 02');
    expect(beta.current).toBe(true);
    expect(beta.tickets).toHaveLength(3);
    expect(beta.tickets?.[0].ready).toBe(false); // Done
    expect(beta.tickets?.[1].ready).toBe(true); // To do, blocked by 01 (done)
    expect(beta.tickets?.[2].ready).toBe(false); // To do, blocked by 01–02 (02 not done)
  });

  it('orders ticket plans according to docs/plans/README.md roadmap when present', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-roadmap-'));
    await mkdir(join(dir, 'docs', 'plans', 'a-second-tickets'), { recursive: true });
    await mkdir(join(dir, 'docs', 'plans', 'z-first-tickets'), { recursive: true });

    await writeFile(
      join(dir, 'docs', 'plans', 'README.md'),
      [
        '# Plans Roadmap',
        '',
        '| # | Plan | Status |',
        '|---|---|---|',
        '| 1 | [Z First](z-first.md) | Done |',
        '| 2 | [A Second](a-second.md) | In progress |',
      ].join('\n'),
    );

    await writeFile(
      join(dir, 'docs', 'plans', 'a-second-tickets', 'README.md'),
      '# Second Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: Task | To do |\n',
    );
    await writeFile(
      join(dir, 'docs', 'plans', 'z-first-tickets', 'README.md'),
      '# First Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: Task | Done |\n',
    );

    const prog = await detectProjectProgress(dir, emptyCtx);
    // Active/incomplete plan (a-second-tickets) sorts ahead of completed plan (z-first-tickets)
    expect(prog.phases.map((p) => p.folder)).toEqual(['a-second-tickets', 'z-first-tickets']);
    // Both plans are in the main roadmap table -> no workflow split needed
    expect(prog.workflowProgress).toBeUndefined();
  });

  it('keeps main roadmap plans in primary progress and separates workflow/side plans into workflowProgress', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-workflow-split-'));
    await mkdir(join(dir, 'docs', 'plans', 'identity-tickets'), { recursive: true });
    await mkdir(join(dir, 'docs', 'plans', 'siri-capture-tickets'), { recursive: true });
    await mkdir(join(dir, 'docs', 'plans', 'skill-improvements-tickets'), { recursive: true });
    await mkdir(join(dir, 'docs', 'plans', 'screen-fixes-tickets'), { recursive: true });

    await writeFile(
      join(dir, 'docs', 'plans', 'README.md'),
      [
        '# Plans Roadmap',
        '',
        '| # | Plan | Status |',
        '|---|---|---|',
        '| 1 | [Identity](identity.md) | Done |',
        '| 2 | [Siri capture](siri-capture.md) | In progress |',
      ].join('\n'),
    );

    await writeFile(
      join(dir, 'docs', 'plans', 'identity-tickets', 'README.md'),
      '# Identity — Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: A | Done |\n| 02: B | Done |\n',
    );
    await writeFile(
      join(dir, 'docs', 'plans', 'siri-capture-tickets', 'README.md'),
      '# Siri capture — Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: A | Done |\n| 02: B | To do |\n',
    );
    await writeFile(
      join(dir, 'docs', 'plans', 'skill-improvements-tickets', 'README.md'),
      '# Skill improvements — Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: X | In progress |\n',
    );
    await writeFile(
      join(dir, 'docs', 'plans', 'screen-fixes-tickets', 'README.md'),
      '# Screen fixes — Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: Y | Done |\n| 02: Z | Blocked (CI) |\n',
    );

    const prog = await detectProjectProgress(dir, emptyCtx);
    // Primary progress reflects ONLY Main roadmap plans (Identity + Siri capture): 3/4 = 75%
    expect(prog.ticketsDone).toBe(3);
    expect(prog.ticketsTotal).toBe(4);
    expect(prog.overallPct).toBe(75);
    expect(prog.phases.map((p) => p.folder)).toEqual([
      'siri-capture-tickets',
      'identity-tickets',
    ]);
    expect(prog.phases.every((p) => p.group === 'main')).toBe(true);

    // Non-roadmap workflow/side plans live separately in workflowProgress
    expect(prog.workflowProgress).toBeDefined();
    expect(prog.workflowProgress?.ticketsDone).toBe(1);
    expect(prog.workflowProgress?.ticketsTotal).toBe(3);
    expect(prog.workflowProgress?.overallPct).toBe(33);
    expect(prog.workflowProgress?.blockedPlans).toBe(1);
    expect(prog.workflowProgress?.activePlans).toBe(1);
    expect(prog.workflowProgress?.phases.map((p) => p.folder)).toEqual([
      'screen-fixes-tickets',
      'skill-improvements-tickets',
    ]);
    expect(prog.workflowProgress?.phases.every((p) => p.group === 'other')).toBe(true);
  });

  it('overlays newer ticket-table progress from an unmerged local feature branch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-branch-overlay-'));
    const planDir = join(dir, 'docs', 'plans', 'siri-capture-tickets');
    await mkdir(planDir, { recursive: true });

    const git = (args: string[]) =>
      execFileAsync('git', args, {
        cwd: dir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      });

    await git(['init', '-b', 'v2']);
    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Siri capture — Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Intent](01.md) | None | To do |',
        '| [02: Parser](02.md) | 01 | To do |',
        '| [03: UI](03.md) | 02 | To do |',
      ].join('\n'),
    );
    await git(['add', '.']);
    await git(['commit', '-m', 'chore: baseline siri tickets']);

    // Create feature branch with 01 & 02 Done
    await git(['checkout', '-b', 'feat/siri-capture']);
    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Siri capture — Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Intent](01.md) | None | Done |',
        '| [02: Parser](02.md) | 01 | Done |',
        '| [03: UI](03.md) | 02 | To do |',
      ].join('\n'),
    );
    await git(['add', '.']);
    await git(['commit', '-m', 'feat: complete siri tickets 01 and 02']);

    // Switch back to baseline v2
    await git(['checkout', 'v2']);

    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.ticketsDone).toBe(2);
    expect(prog.ticketsTotal).toBe(3);
    expect(prog.phases[0].state).toBe('next: 03');
    expect(prog.phases[0].sourceBranch).toBe('feat/siri-capture');
  });

  it('detects README-vs-ticket-file status drift and blocked tickets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-drift-file-'));
    const planDir = join(dir, 'docs', 'plans', 'auth-tickets');
    await mkdir(planDir, { recursive: true });

    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Auth Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Login](01-login.md) | None | In progress |',
        '| [02: OAuth](02-oauth.md) | 01 | Blocked (waiting on client secret) |',
      ].join('\n'),
    );
    await writeFile(
      join(planDir, '01-login.md'),
      '# 01: Login\n\n**Plan:** Auth · **Status:** Done (`abc123`)\n',
    );
    await writeFile(
      join(planDir, '02-oauth.md'),
      '# 02: OAuth\n\n**Plan:** Auth · **Status:** Blocked (waiting on client secret)\n',
    );

    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.phases[0].state).toBe('1 in progress · 1 blocked');
    expect(prog.alerts).toBeDefined();

    const drift = prog.alerts?.find((a) => a.kind === 'Drift');
    expect(drift).toBeDefined();
    expect(drift?.severity).toBe('amber');
    expect(drift?.detail).toContain('In progress');
    expect(drift?.detail).toContain('Done');

    const blocked = prog.alerts?.find((a) => a.kind === 'Blocked');
    expect(blocked).toBeDefined();
    expect(blocked?.severity).toBe('amber');
    expect(blocked?.detail).toContain('waiting on client secret');
  });

  it('detects README-vs-git commit tag drift when Commit tag is declared', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-drift-git-'));
    const planDir = join(dir, 'docs', 'plans', 'sync-tickets');
    await mkdir(planDir, { recursive: true });

    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Sync Tickets',
        'Commit tag: `sync`',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Queue](01-queue.md) | None | To do |',
      ].join('\n'),
    );

    await execFileAsync('git', ['init'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat(sync-01): implement queue'], { cwd: dir });

    const prog = await detectProjectProgress(dir, emptyCtx);
    const gitDrift = prog.alerts?.find((a) => a.kind === 'Drift' && a.detail.includes('sync-01'));
    expect(gitDrift).toBeDefined();
    expect(gitDrift?.severity).toBe('amber');
  });

  it('rejects path traversal and symlink escapes in ticket links without reading outside repo', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'cos-outside-'));
    const secretFile = join(outsideDir, 'outside-ticket.md');
    await writeFile(secretFile, '# Secret\n**Status:** Done\n');

    const dir = await mkdtemp(join(tmpdir(), 'cos-escape-'));
    const planDir = join(dir, 'docs', 'plans', 'sec-tickets');
    await mkdir(planDir, { recursive: true });
    await symlink(secretFile, join(planDir, '02-symlink.md'));

    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Sec Tickets',
        '',
        '| Ticket | Status |',
        '|---|---|',
        `| [01: Traversal](../../../../${outsideDir.split('/').pop()}/outside-ticket.md) | To do |`,
        '| [02: Symlink](02-symlink.md) | To do |',
      ].join('\n'),
    );

    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.ticketsTotal).toBe(2);
    // Neither outside file should be read, so zero drift alerts should fire
    expect(prog.alerts?.filter((a) => a.kind === 'Drift') ?? []).toHaveLength(0);
  });

  it('handles malformed tables, unknown statuses, and non-git repos gracefully', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-malformed-'));
    const badDir = join(dir, 'docs', 'plans', 'bad-tickets');
    const goodDir = join(dir, 'docs', 'plans', 'good-tickets');
    await mkdir(badDir, { recursive: true });
    await mkdir(goodDir, { recursive: true });

    await writeFile(join(badDir, 'README.md'), '# Empty Plan\nNo table here.\n');
    await writeFile(
      join(goodDir, 'README.md'),
      [
        '# Good Tickets',
        'Commit tag: `nogit`',
        '',
        '| Ticket | Status |',
        '|---|---|',
        '| bad row without number | To do |',
        '| 01: Weird status | MysteryStatus |',
        '| 02: Valid task | Done |',
      ].join('\n'),
    );

    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.sourceOfTruth).toBe('docs/plans/*-tickets');
    expect(prog.phases).toHaveLength(1);
    expect(prog.ticketsDone).toBe(1);
    expect(prog.ticketsTotal).toBe(2);
  });

  it('rejects symlinked docs/plans directory and symlinked docs/plans/README.md escaping repo', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'cos-outside-plans-'));
    await mkdir(join(outsideDir, 'evil-tickets'), { recursive: true });
    await writeFile(
      join(outsideDir, 'evil-tickets', 'README.md'),
      '# Evil Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: Leak | Done |\n',
    );
    await writeFile(
      join(outsideDir, 'roadmap.md'),
      '# Roadmap\n\n| # | Plan | Status |\n|---|---|---|\n| 1 | [Z First](z-first.md) | Done |\n',
    );

    // Case A: docs/plans itself is a symlink outside repo
    const dirA = await mkdtemp(join(tmpdir(), 'cos-sym-plans-'));
    await mkdir(join(dirA, 'docs'), { recursive: true });
    await symlink(outsideDir, join(dirA, 'docs', 'plans'));
    const progA = await detectProjectProgress(dirA, emptyCtx);
    expect(progA.sourceOfTruth).not.toBe('docs/plans/*-tickets');

    // Case B: docs/plans/README.md is a symlink outside repo
    const dirB = await mkdtemp(join(tmpdir(), 'cos-sym-readme-'));
    await mkdir(join(dirB, 'docs', 'plans', 'a-second-tickets'), { recursive: true });
    await mkdir(join(dirB, 'docs', 'plans', 'z-first-tickets'), { recursive: true });
    await symlink(join(outsideDir, 'roadmap.md'), join(dirB, 'docs', 'plans', 'README.md'));
    await writeFile(
      join(dirB, 'docs', 'plans', 'a-second-tickets', 'README.md'),
      '# A Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: Task | To do |\n',
    );
    await writeFile(
      join(dirB, 'docs', 'plans', 'z-first-tickets', 'README.md'),
      '# Z Tickets\n\n| Ticket | Status |\n|---|---|\n| 01: Task | Done |\n',
    );
    const progB = await detectProjectProgress(dirB, emptyCtx);
    // Symlinked roadmap is ignored, so alphabetical order is preserved
    expect(progB.phases.map((p) => p.folder)).toEqual(['a-second-tickets', 'z-first-tickets']);
  });

  it('handles duplicate ticket numbers, oversized ticket files, and unborn-HEAD git repos cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-edge-cases-'));
    const planDir = join(dir, 'docs', 'plans', 'dup-tickets');
    await mkdir(planDir, { recursive: true });

    // Unborn-HEAD git repo (git init with 0 commits)
    await execFileAsync('git', ['init'], { cwd: dir });

    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Dup Tickets',
        'Commit tag: `dup`',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: First](01-huge.md) | None | Done |',
        '| [01: Duplicate](01-dup.md) | None | Blocked (dup reason) |',
        '| [02: Downstream](02-down.md) | 01 | To do |',
      ].join('\r\n'),
    );
    // Oversized ticket file (>1 MiB) should be skipped safely without OOM or drift
    await writeFile(join(planDir, '01-huge.md'), '**Status:** To do\n' + 'x'.repeat(1_100_000));
    await writeFile(join(planDir, '01-dup.md'), '**Status:** Blocked (dup reason)\n');

    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.ticketsDone).toBe(1);
    expect(prog.ticketsTotal).toBe(3);
    // Ticket 02 must NOT be ready because one of the 01 rows is not Done
    expect(prog.phases[0].tickets?.[2].ready).toBe(false);
    // Oversized 01-huge.md skipped -> no drift alert emitted
    expect(prog.alerts?.filter((a) => a.kind === 'Drift') ?? []).toHaveLength(0);
    // Blocked alert still emitted
    expect(prog.alerts?.filter((a) => a.kind === 'Blocked') ?? []).toHaveLength(1);
  });

  it('discovers new *-tickets plans that only exist on another local branch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-branch-plan-'));
    const plansDir = join(dir, 'docs', 'plans');
    const idDir = join(plansDir, '2026-11-25-identity-tickets');
    await mkdir(idDir, { recursive: true });

    await writeFile(
      join(plansDir, 'README.md'),
      [
        '# Roadmap',
        '',
        '| # | Plan | Status |',
        '|---|---|---|',
        '| 1 | [Identity](2026-11-25-identity.md) | Done |',
      ].join('\n'),
    );
    await writeFile(
      join(idDir, 'README.md'),
      ['# Identity Tickets', '', '| Ticket | Status |', '|---|---|', '| 01: Auth | Done |'].join(
        '\n',
      ),
    );

    await execFileAsync('git', ['init'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'init main'], { cwd: dir });

    // Create a feature branch with a brand-new main roadmap plan not on the checked-out branch
    await execFileAsync('git', ['checkout', '-b', 'build/media'], { cwd: dir });
    const mediaDir = join(plansDir, '2026-12-16-media-tickets');
    await mkdir(mediaDir, { recursive: true });
    await writeFile(
      join(plansDir, 'README.md'),
      [
        '# Roadmap',
        '',
        '| # | Plan | Status |',
        '|---|---|---|',
        '| 1 | [Identity](2026-11-25-identity.md) | Done |',
        '| 2 | [Media](2026-12-16-media.md) | Ticketed |',
      ].join('\n'),
    );
    await writeFile(
      join(mediaDir, 'README.md'),
      [
        '# Media Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| 01: Server photo rows | None | In progress |',
        '| 02: Phone photo rows | 01 | To do |',
      ].join('\n'),
    );
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'add media tickets'], { cwd: dir });

    // Switch back to the original branch where 2026-12-16-media-tickets does not exist
    await execFileAsync('git', ['checkout', '-'], { cwd: dir });

    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.sourceOfTruth).toBe('docs/plans/*-tickets');
    const mediaPhase = prog.phases.find((p) => p.folder === '2026-12-16-media-tickets');
    expect(mediaPhase).toBeDefined();
    expect(mediaPhase?.name).toBe('Media');
    expect(mediaPhase?.sourceBranch).toBe('build/media');
    expect(mediaPhase?.total).toBe(2);
    expect(mediaPhase?.state).toBe('1 in progress');
    expect(prog.ticketsDone).toBe(1);
    expect(prog.ticketsTotal).toBe(3);
  });

  it('parses docs/TRACKER.md checkboxes/status rows when no ticket tables exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-tracker-'));
    await mkdir(join(dir, 'docs'));
    await writeFile(
      join(dir, 'docs/TRACKER.md'),
      '# Tracker\n- [x] T-1 Setup\n- [x] T-2 Auth\n- [ ] T-3 Sync\n- [ ] T-4 Tests\n',
    );
    const prog = await detectProjectProgress(dir, emptyCtx);
    expect(prog.sourceOfTruth).toContain('TRACKER.md');
    expect(prog.overallPct).toBe(50);
    expect(prog.ticketsDone).toBe(2);
    expect(prog.ticketsTotal).toBe(4);
  });

  it('falls back to PRs and sessions when repo has no tracker files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-notracker-'));
    const prog = await detectProjectProgress(dir, {
      openPrs: [
        {
          id: 'pr-1',
          num: 1,
          title: 'WIP',
          branch: 'b',
          diff: '+1/-0',
          ci: 'pass',
          ciText: 'CI pass',
          summary: '',
          age: '1h',
          url: '#',
        },
      ],
      mergedPrs: [{ id: 'pr-0', num: 0, title: 'Init', mergedAt: '2h', summary: '' }],
      sessions: [],
    });
    expect(prog.sourceOfTruth).toContain('fallback');
    expect(prog.overallPct).toBe(50);
  });
});
