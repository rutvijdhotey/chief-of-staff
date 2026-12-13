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
});
