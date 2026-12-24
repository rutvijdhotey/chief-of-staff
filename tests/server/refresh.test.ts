import { expect, it } from 'vitest';
import { startCosServer } from '../../src/server/http.js';

it('sends fresh snapshots on a timer even when no file changes, and none without viewers', async () => {
  let snapshots = 0;
  const aggregator: any = {
    getSnapshot: async () => ({ project: 'demo', n: ++snapshots }),
    listProjects: () => ['/tmp'],
    watch: () => () => {},
  };
  const srv = await startCosServer({ port: 0, aggregator, refreshMs: 30 });
  try {
    await new Promise((r) => setTimeout(r, 200));
    expect(snapshots).toBe(0);

    const ctrl = new AbortController();
    const res = await fetch(`${srv.url}/api/events`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    let text = '';
    while ((text.match(/event: snapshot/g) ?? []).length < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    expect(text).toContain('"n":3');
  } finally {
    await srv.close();
  }
}, 20_000);
