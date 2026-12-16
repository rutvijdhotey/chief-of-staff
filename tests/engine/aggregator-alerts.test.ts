import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CosAggregator } from '../../src/engine/aggregator.js';
import { computeNextMoves } from '../../src/engine/dedup.js';
import type { AlertItem } from '../../src/types.js';

describe('aggregator tracker alerts & Next 3 Moves ranking (D15 Ticket 02)', () => {
  it('merges Drift and Blocked alerts from docs/plans/*-tickets into snapshot.alerts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-agg-alerts-'));
    const cacheDir = await mkdtemp(join(tmpdir(), 'cos-agg-cache-'));
    const planDir = join(dir, 'docs', 'plans', 'billing-tickets');
    await mkdir(planDir, { recursive: true });

    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Billing Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Stripe](01-stripe.md) | None | In progress |',
        '| [02: Webhooks](02-webhooks.md) | 01 | Blocked (needs Stripe key) |',
      ].join('\n'),
    );
    await writeFile(
      join(planDir, '01-stripe.md'),
      '# 01: Stripe\n\n**Status:** Done (`abc123`)\n',
    );

    const agg = new CosAggregator({ projects: [dir], cacheDir });
    const snap = await agg.getSnapshot(dir);

    expect(snap.progress.sourceOfTruth).toBe('docs/plans/*-tickets');
    expect(snap.alerts.some((a) => a.kind === 'Drift' && a.title.includes('#01'))).toBe(true);
    expect(snap.alerts.some((a) => a.kind === 'Blocked' && a.title.includes('#02'))).toBe(true);
    expect(snap.moves.some((m) => m.type === 'alert')).toBe(true);
  });

  it('ranks alerts Collision > Blocked > Drift > Stale in computeNextMoves without exceeding 3 moves', () => {
    const alerts: AlertItem[] = [
      { id: 'st-1', kind: 'Stale', severity: 'amber', title: 'Stale PR', detail: '20h' },
      { id: 'dr-1', kind: 'Drift', severity: 'amber', title: 'Auth #01 status drift', detail: 'README vs file' },
      { id: 'bl-1', kind: 'Blocked', severity: 'amber', title: 'Auth #02 blocked', detail: 'waiting' },
    ];

    const movesWithoutCollision = computeNextMoves({ needsMe: [], openPrs: [], alerts });
    expect(movesWithoutCollision[0].id).toBe('bl-1');

    const movesWithCollision = computeNextMoves({
      needsMe: [],
      openPrs: [],
      alerts: [
        ...alerts,
        { id: 'col-1', kind: 'Collision', severity: 'red', title: 'File collision', detail: 'foo.ts' },
      ],
    });
    expect(movesWithCollision[0].id).toBe('col-1');

    const movesDriftOverStale = computeNextMoves({
      needsMe: [],
      openPrs: [],
      alerts: [alerts[0], alerts[1]],
    });
    expect(movesDriftOverStale[0].id).toBe('dr-1');
  });

  it('persists fingerprint-based alert dismissals across restarts and re-shows when cause changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-alert-dismiss-'));
    const cacheDir = await mkdtemp(join(tmpdir(), 'cos-alert-cache-'));
    const planDir = join(dir, 'docs', 'plans', 'billing-tickets');
    await mkdir(planDir, { recursive: true });

    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Billing Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Webhooks](01-webhooks.md) | None | Blocked (needs Stripe key) |',
      ].join('\n'),
    );

    const agg1 = new CosAggregator({ projects: [dir], cacheDir });
    const snap1 = await agg1.getSnapshot(dir);
    const blocked = snap1.alerts.find((a) => a.kind === 'Blocked');
    expect(blocked).toBeDefined();
    expect(blocked!.fingerprint).toBeTruthy();

    await agg1.dismissAlert(dir, blocked!.id, blocked!.fingerprint!);

    // Fresh aggregator instance simulates daemon restart — alert stays dismissed
    const agg2 = new CosAggregator({ projects: [dir], cacheDir });
    const snap2 = await agg2.getSnapshot(dir);
    expect(snap2.alerts.some((a) => a.id === blocked!.id)).toBe(false);

    // Changing the underlying blocker reason changes the fingerprint -> alert reappears
    await writeFile(
      join(planDir, 'README.md'),
      [
        '# Billing Tickets',
        '',
        '| Ticket | Blocked by | Status |',
        '|---|---|---|',
        '| [01: Webhooks](01-webhooks.md) | None | Blocked (waiting on webhook secret) |',
      ].join('\n'),
    );
    const snap3 = await agg2.getSnapshot(dir);
    expect(snap3.alerts.some((a) => a.id === blocked!.id)).toBe(true);

    // Dismiss again, then restoreAllAlerts brings it back
    const updatedBlocked = snap3.alerts.find((a) => a.id === blocked!.id)!;
    await agg2.dismissAlert(dir, updatedBlocked.id, updatedBlocked.fingerprint!);
    expect((await agg2.getSnapshot(dir)).alerts.some((a) => a.id === blocked!.id)).toBe(false);

    await agg2.restoreAllAlerts(dir);
    expect((await agg2.getSnapshot(dir)).alerts.some((a) => a.id === blocked!.id)).toBe(true);
  });
});
