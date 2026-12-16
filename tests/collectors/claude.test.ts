import { describe, it, expect } from 'vitest';
import { encodeClaudeProjectPath, parseClaudeJsonl } from '../../src/collectors/claude.js';

describe('claude collector', () => {
  it('encodes repo path matching Claude Code convention', () => {
    expect(encodeClaudeProjectPath('/Users/alice/my-app')).toBe('-Users-alice-my-app');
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
});
