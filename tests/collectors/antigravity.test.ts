import { describe, it, expect } from 'vitest';
import {
  parseAntigravityTranscript,
  fetchAntigravityConversations,
} from '../../src/collectors/antigravity.js';

describe('antigravity collector', () => {
  it('parses workspace-matched transcript and skips truncated lines', () => {
    const jsonl = [
      JSON.stringify({
        role: 'user',
        text: 'Working in /Users/alice/my-app',
        timestamp: '2026-12-12T11:00:00Z',
      }),
      JSON.stringify({
        role: 'model',
        toolCall: {
          name: 'edit_file',
          args: { Path: '/Users/alice/my-app/src/sync/resolver.ts' },
        },
        timestamp: '2026-12-12T11:01:00Z',
      }),
      JSON.stringify({
        role: 'model',
        text: 'Approve 4-ticket breakdown for Offline Queue v2?',
        timestamp: '2026-12-12T11:02:00Z',
      }),
      '{"role":"model","text":"half-written',
    ].join('\n');
    const session = parseAntigravityTranscript(jsonl, 'conv-123', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.tool).toBe('agy');
    expect(session!.editedFiles).toContain('src/sync/resolver.ts');
    expect(session!.pendingQuestion).toContain('Approve 4-ticket breakdown');
    expect(session!.parseWarnings).toBe(1);
  });

  it('returns null when transcript does not match the active repoPath', () => {
    const jsonl = JSON.stringify({
      role: 'user',
      text: 'Working in /Users/alice/other-repo',
      timestamp: '2026-12-12T11:00:00Z',
    });
    expect(parseAntigravityTranscript(jsonl, 'conv-other', '/Users/alice/my-app')).toBeNull();
  });

  it('returns null when transcript only references a sibling repo with shared prefix', () => {
    const jsonl = [
      JSON.stringify({
        role: 'user',
        text: 'Working in /Users/alice/app-v2',
        timestamp: '2026-12-12T11:00:00Z',
      }),
      JSON.stringify({
        role: 'model',
        toolCall: { name: 'edit_file', args: { Path: '/Users/alice/app-v2/src/index.ts' } },
        timestamp: '2026-12-12T11:01:00Z',
      }),
      'null',
    ].join('\n');
    expect(parseAntigravityTranscript(jsonl, 'conv-sibling', '/Users/alice/app')).toBeNull();
  });

  it('returns empty array gracefully when ANTIGRAVITY_LS_ADDRESS is unset or unreachable', async () => {
    const prev = process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    try {
      const res1 = await fetchAntigravityConversations({});
      expect(res1).toEqual([]);
    } finally {
      if (prev !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prev;
    }
    const res2 = await fetchAntigravityConversations({
      lsAddress: '127.0.0.1:9999',
      csrfToken: 'tok',
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(res2).toEqual([]);
  });
});
