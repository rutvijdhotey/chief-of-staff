import { mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  collectClaudeSessions,
  encodeClaudeProjectPath,
  parseClaudeJsonl,
} from '../../src/collectors/claude.js';

describe('claude collector', () => {
  it('encodes repo path matching Claude Code convention', () => {
    expect(encodeClaudeProjectPath('/Users/alice/my-app')).toBe('-Users-alice-my-app');
    expect(encodeClaudeProjectPath('/Users/alice/Personal Projects/Notebound')).toBe(
      '-Users-alice-Personal-Projects-Notebound',
    );
    expect(encodeClaudeProjectPath('/Users/alice/Job search/.claude/worktrees/m5_fix/')).toBe(
      '-Users-alice-Job-search--claude-worktrees-m5-fix',
    );
  });

  it('extracts tokens, edited files, failed test runs, and trailing assistant question', () => {
    const jsonl = [
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-12T10:00:00Z',
        message: {
          usage: { input_tokens: 1200, output_tokens: 300 },
          content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/auth/refresh.ts' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-12T10:01:00Z',
        message: {
          content: [{ type: 'tool_result', is_error: true, content: 'FAIL src/auth/sync.test.ts' }],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-12T10:02:00Z',
        message: {
          usage: { input_tokens: 800, output_tokens: 200 },
          content: [{ type: 'text', text: 'Should we use silent mutex retry or force re-auth?' }],
        },
      }),
    ].join('\n');
    const session = parseClaudeJsonl(jsonl, 'sess_9a4f', '/tmp/sess_9a4f.jsonl');
    expect(session.tool).toBe('claude');
    expect(session.totalTokens).toBe(2500);
    expect(session.editedFiles).toContain('src/auth/refresh.ts');
    expect(session.fileLastEditedAt?.['src/auth/refresh.ts']).toBe(Date.parse('2026-12-12T10:00:00Z'));
    expect(session.failedToolRuns).toBe(1);
    expect(session.pendingQuestion).toContain('silent mutex retry');
  });

  it('skips malformed or mid-write truncated JSONL lines without crashing', () => {
    const jsonl = [
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-12T10:00:00Z',
        message: {
          usage: { input_tokens: 500, output_tokens: 100 },
          content: [{ type: 'text', text: 'Done.' }],
        },
      }),
      '{"type":"assistant","message":{"content":[{"type":"text","text":"truncated',
    ].join('\n');
    const session = parseClaudeJsonl(jsonl, 'sess_trunc', '/tmp/sess_trunc.jsonl');
    expect(session.totalTokens).toBe(600);
    expect(session.parseWarnings).toBe(1);
    expect(session.summary).toBe('Claude session');
    expect(session.summary).not.toContain('sess_tru');
  });

  it('strips XML command wrappers and slash-only lines when building chat brief', () => {
    const jsonl = JSON.stringify({
      type: 'user',
      timestamp: '2026-12-12T10:00:00Z',
      message: {
        content: [{ type: 'text', text: '<command-message>/plan</command-message>\nRefactor Siri capture parser' }],
      },
    });
    const session = parseClaudeJsonl(jsonl, 'deadbeef9999', '/tmp/deadbeef9999.jsonl');
    expect(session.summary).toBe('Refactor Siri capture parser');
    expect(session.summary).not.toContain('deadbeef');
  });

  it('bounds session reads to recent 24h files plus at most 12 most recent historical files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-claude-cap-'));
    const oldTime = new Date(Date.now() - 72 * 60 * 60 * 1000);
    for (let i = 0; i < 16; i++) {
      const p = join(dir, `old-${String(i).padStart(2, '0')}.jsonl`);
      await writeFile(
        p,
        JSON.stringify({
          type: 'user',
          timestamp: new Date(oldTime.getTime() + i * 1000).toISOString(),
          message: { content: [{ type: 'text', text: `Old task ${i}` }] },
        }),
      );
      await utimes(p, oldTime, new Date(oldTime.getTime() + i * 1000));
    }
    const recentPath = join(dir, 'recent-live.jsonl');
    await writeFile(
      recentPath,
      JSON.stringify({
        type: 'user',
        timestamp: new Date().toISOString(),
        message: { content: [{ type: 'text', text: 'Live media task' }] },
      }),
    );

    const sessions = await collectClaudeSessions('/tmp/repo', dir);
    expect(sessions[0].id).toBe('recent-live');
    expect(sessions.length).toBeLessThanOrEqual(12);
  });

  it('extracts per-turn model and bucketed token usage (input, output, cache_read, cache_creation)', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-18T10:00:00Z',
      message: {
        model: 'claude-sonnet-4-6',
        usage: {
          input_tokens: 18_000,
          output_tokens: 2_000,
          cache_read_input_tokens: 180_000,
          cache_creation_input_tokens: 5_000,
        },
        content: [{ type: 'text', text: 'Working on pricing.' }],
      },
    });
    const session = parseClaudeJsonl(jsonl, 'sess_buckets', '/tmp/sess_buckets.jsonl');
    expect(session.turns).toHaveLength(1);
    expect(session.turns![0]).toMatchObject({
      model: 'claude-sonnet-4-6',
      inputTokens: 18_000,
      outputTokens: 2_000,
      cacheReadTokens: 180_000,
      cacheWriteTokens: 5_000,
      rework: false,
    });
    expect(session.turns![0].timestampMs).toBe(Date.parse('2026-12-18T10:00:00Z'));
  });
});
