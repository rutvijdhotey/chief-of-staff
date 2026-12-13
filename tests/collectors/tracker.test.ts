import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectProjectProgress } from '../../src/collectors/tracker.js';

describe('tracker auto-detector', () => {
  it('parses docs/TRACKER.md checkboxes/status rows when present', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-tracker-'));
    await mkdir(join(dir, 'docs'));
    await writeFile(
      join(dir, 'docs/TRACKER.md'),
      '# Tracker\n- [x] T-1 Setup\n- [x] T-2 Auth\n- [ ] T-3 Sync\n- [ ] T-4 Tests\n',
    );
    const prog = await detectProjectProgress(dir, {
      openPrs: [],
      mergedPrs: [],
      sessions: [],
    });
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
