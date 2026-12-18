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

  it('parses real Antigravity transcript schema with USER_INPUT, PLANNER_RESPONSE, tool_calls, and update_steps', () => {
    const jsonl = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-13T16:40:37Z',
        content:
          '<USER_REQUEST>\nPolish Chief of Staff Dashboard for D14\n\nExtra details here.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'SYSTEM_SDK',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        created_at: '2026-12-13T16:40:37Z',
        content: 'System prompt should not overwrite summary',
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-13T16:41:00Z',
        input_tokens: 1500,
        output_tokens: 300,
        cache_read_tokens: 200,
        tool_calls: [
          {
            name: 'update_focus',
            args: { focus: '"Enriching Antigravity parser"' },
          },
          {
            name: 'update_steps',
            args: {
              steps: JSON.stringify([
                { title: 'Step 1', status: 'done' },
                { title: 'Step 2', status: 'done' },
                { title: 'Step 3', status: 'in_progress' },
                { title: 'Step 4', status: 'pending' },
              ]),
            },
          },
          {
            name: 'edit_file',
            args: {
              Path: JSON.stringify('/Users/alice/my-app/src/collectors/antigravity.ts'),
            },
          },
        ],
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'ERROR',
        created_at: '2026-12-13T16:41:05Z',
        content: 'Tool execution failed',
      }),
    ].join('\n');

    const session = parseAntigravityTranscript(jsonl, 'conv-real-1', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.summary).toBe('Polish Chief of Staff Dashboard for D14');
    expect(session!.ticket).toBe('D14');
    expect(session!.editedFiles).toEqual(['src/collectors/antigravity.ts']);
    expect(session!.workType).toBe('Coding');
    expect(session!.progressPct).toBe(50);
    expect(session!.totalTokens).toBe(2000);
    expect(session!.failedToolRuns).toBe(1);
    expect(session!.updatedAt).toBe('2026-12-13T16:41:05Z');
  });

  it('falls back to update_focus when USER_INPUT is missing and handles malformed tool_calls args safely', () => {
    const jsonl = [
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-13T16:42:00Z',
        tool_calls: [
          { name: 'update_focus', args: { focus: '"Verifying live browser UI"' } },
          { name: 'update_steps', args: { steps: '{not valid json' } },
          { name: 'read_file', args: { Path: '/Users/alice/my-app/web/main.ts' } },
        ],
      }),
    ].join('\n');

    const session = parseAntigravityTranscript(jsonl, 'conv-real-2', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.summary).toBe('Verifying live browser UI');
    expect(session!.workType).toBe('Reviewing');
    expect(session!.editedFiles).toEqual([]);
    expect(session!.parseWarnings).toBe(1);
  });

  it('attributes retry PLANNER_RESPONSE tokens to reworkTokens, supports replace_file_content, and ignores invalid tokens/timestamps', () => {
    const jsonl = [
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: '2026-12-12T16:40:00Z',
        content: '<USER_REQUEST>' + ' '.repeat(2000) + 'Fix bug in /Users/alice/my-app',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: 'not-a-valid-date',
        input_tokens: -1,
        output_tokens: 1e309,
        tool_calls: [
          {
            name: 'update_steps',
            args: { steps: JSON.stringify([{ title: 'A', status: 'done' }, { title: 'B', status: 'pending' }]) },
          },
          {
            name: 'write_file',
            args: { Path: JSON.stringify('/Users/alice/.gemini/antigravity/brain/conv/walkthrough.md') },
          },
          {
            name: 'replace_file_content',
            args: { Path: JSON.stringify('/Users/alice/my-app/toString') },
          },
        ],
      }),
      JSON.stringify({
        type: 'GENERIC',
        status: 'ERROR',
        created_at: '2026-12-12T16:41:00Z',
        content: 'Command failed',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: '2026-12-12T16:42:00Z',
        input_tokens: 400,
        output_tokens: 100,
        tool_calls: [{ name: 'update_steps', args: { steps: '[]' } }],
      }),
    ].join('\n');

    const session = parseAntigravityTranscript(jsonl, 'conv-hardened', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.totalTokens).toBe(500);
    expect(session!.reworkTokens).toBe(500);
    expect(session!.failedToolRuns).toBe(1);
    expect(session!.workType).toBe('Coding');
    expect(session!.editedFiles).toEqual(['toString']);
    expect(session!.fileEditCounts?.['toString']).toBe(1);
    expect(session!.updatedAt).toBe('2026-12-12T16:42:00Z');
    // Empty update_steps resets stepsProgressPct to fallback (100 for historical timestamp)
    expect(session!.progressPct).toBe(100);
    expect(session!.turns).toHaveLength(1);
    expect(session!.turns![0]).toMatchObject({
      inputTokens: 400,
      outputTokens: 100,
      cacheReadTokens: 0,
      rework: true,
    });
  });

  it('rejects SYSTEM_MESSAGE-only repo mentions and .. path traversal', () => {
    const jsonl = [
      JSON.stringify({
        type: 'SYSTEM_MESSAGE',
        source: 'SYSTEM_SDK',
        created_at: '2026-12-13T16:40:00Z',
        content: 'Active Workspaces: /Users/alice/my-app, /Users/alice/other-repo',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: '2026-12-13T16:41:00Z',
        tool_calls: [
          {
            name: 'edit_file',
            args: { Path: JSON.stringify('/Users/alice/my-app/../other-repo/index.ts') },
          },
        ],
      }),
    ].join('\n');

    expect(parseAntigravityTranscript(jsonl, 'conv-traversal', '/Users/alice/my-app')).toBeNull();
  });

  it('records per-file fileLastEditedAt timestamps from edit tool calls', () => {
    const t1 = '2026-12-13T11:00:00Z';
    const t2 = '2026-12-13T11:20:00Z';
    const jsonl = [
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: t1,
        tool_calls: [
          {
            name: 'edit_file',
            args: { Path: JSON.stringify('/Users/alice/my-app/docs/TRACKER.md') },
          },
        ],
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: t2,
        tool_calls: [
          {
            name: 'write_file',
            args: { Path: JSON.stringify('/Users/alice/my-app/web/styles.css') },
          },
        ],
      }),
    ].join('\n');

    const session = parseAntigravityTranscript(jsonl, 'conv-ts', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.fileLastEditedAt?.['docs/TRACKER.md']).toBe(Date.parse(t1));
    expect(session!.fileLastEditedAt?.['web/styles.css']).toBe(Date.parse(t2));
  });

  it('prefers latest update_focus over initial prompt summary while session is active', () => {
    const nowIso = new Date().toISOString();
    const jsonl = [
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: nowIso,
        content: '<USER_REQUEST>\nMerge PR #3 and pick next slice\n</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: nowIso,
        tool_calls: [
          {
            name: 'update_focus',
            args: { focus: '"Tightening collision window"' },
          },
          {
            name: 'edit_file',
            args: { Path: JSON.stringify('/Users/alice/my-app/src/engine/rework.ts') },
          },
        ],
      }),
    ].join('\n');

    const session = parseAntigravityTranscript(jsonl, 'conv-live-focus', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.active).toBe(true);
    expect(session!.summary).toBe('Tightening collision window');
  });

  it('never leaks a session into another repo mentioned in GENERIC stdout, model prose, or follow-up user text', () => {
    const nowIso = new Date().toISOString();
    const jsonl = [
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: nowIso,
        content: '<USER_REQUEST>\nFix bug in chief-of-staff\n</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: nowIso,
        tool_calls: [
          {
            name: 'edit_file',
            args: { Path: JSON.stringify('/Users/alice/chief-of-staff/src/engine/dedup.ts') },
          },
          {
            name: 'read_file',
            args: { Path: JSON.stringify('/Users/alice/.gemini/config/plugins/swe-workflow/skills/learn/SKILL.md') },
          },
        ],
      }),
      JSON.stringify({
        type: 'GENERIC',
        source: 'MODEL',
        created_at: nowIso,
        content: 'Command output:\n/Users/alice/Notebound/.claude/settings.json',
      }),
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: nowIso,
        content: '<USER_REQUEST>\nIs it conflicting with /Users/alice/Notebound?\n</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: nowIso,
        content: 'Checked /Users/alice/Notebound and confirmed no conflict.',
      }),
    ].join('\n');

    // Must match chief-of-staff (where it actually edited files)
    expect(parseAntigravityTranscript(jsonl, 'conv-cross', '/Users/alice/chief-of-staff')).not.toBeNull();
    // Must NOT leak into Notebound (only mentioned in stdout, follow-up question, and prose)
    expect(parseAntigravityTranscript(jsonl, 'conv-cross', '/Users/alice/Notebound')).toBeNull();
  });

  it('attributes cross-repo sessions to the primary repo with majority of edits/reads', () => {
    const nowIso = new Date().toISOString();
    const jsonl = [
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: nowIso,
        content: '<USER_REQUEST>\n/grill-me\nA few notes for the chief of staff\n</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: nowIso,
        tool_calls: [
          { name: 'edit_file', args: { Path: JSON.stringify('/Users/alice/chief-of-staff/src/cli/tui.ts') } },
          { name: 'edit_file', args: { Path: JSON.stringify('/Users/alice/chief-of-staff/src/cli/tui-render.ts') } },
          { name: 'edit_file', args: { Path: JSON.stringify('/Users/alice/chief-of-staff/src/engine/dedup.ts') } },
          { name: 'read_file', args: { Path: JSON.stringify('/Users/alice/Notebound/docs/plans/README.md') } },
          { name: 'edit_file', args: { Path: JSON.stringify('/Users/alice/Notebound/docs/TRACKER.md') } },
        ],
      }),
    ].join('\n');

    const cosSession = parseAntigravityTranscript(jsonl, 'conv-9fc224d0', '/Users/alice/chief-of-staff');
    expect(cosSession).not.toBeNull();
    // Strips leading slash command line and uses meaningful brief
    expect(cosSession!.summary).toBe('A few notes for the chief of staff');
    expect(cosSession!.summary).not.toContain('9fc224d0');

    // Must NOT leak into Notebound even though it touched 1 file there
    expect(parseAntigravityTranscript(jsonl, 'conv-9fc224d0', '/Users/alice/Notebound')).toBeNull();
  });

  it('never falls back to raw hash in summary when user text is missing', () => {
    const jsonl = JSON.stringify({
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      created_at: '2026-12-13T16:42:00Z',
      tool_calls: [{ name: 'edit_file', args: { Path: '/Users/alice/my-app/src/index.ts' } }],
    });
    const session = parseAntigravityTranscript(jsonl, 'abcdef123456', '/Users/alice/my-app');
    expect(session).not.toBeNull();
    expect(session!.summary).toBe('Editing src/index.ts');
    expect(session!.summary).not.toContain('abcdef12');
  });
});
