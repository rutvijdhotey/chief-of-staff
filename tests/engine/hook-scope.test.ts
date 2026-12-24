import { describe, expect, it } from 'vitest';
import { hookBelongsToProject } from '../../src/engine/hook-scope.js';
import type { HookEvent } from '../../src/types.js';

const hook = (repoPath?: string, sessionId = 's'): HookEvent => ({
  id: 'h',
  event: 'PermissionRequest',
  tool: 'claude',
  sessionId,
  repoPath,
  message: 'Bash',
  timestamp: '2026-12-22T08:00:00Z',
});
const scope = {
  target: '/code/app',
  worktreePaths: ['/elsewhere/app-wt'],
  sessionIds: new Set(['known']),
  otherProjects: ['/code/app/vendor/lib'],
};

describe('hookBelongsToProject', () => {
  it.each([
    ['the repo itself', hook('/code/app'), true],
    ['a nested worktree', hook('/code/app/.claude/worktrees/x'), true],
    ['a worktree outside the repo', hook('/elsewhere/app-wt/src'), true],
    ['a hook with no folder', hook(undefined), true],
    ['a known session that changed folder', hook('/tmp', 'known'), true],
    ['a sibling with the same prefix', hook('/code/app-other'), false],
    ['another registered project inside this one', hook('/code/app/vendor/lib/src'), false],
  ])('%s', (_name, ev, expected) => {
    expect(hookBelongsToProject(ev, scope)).toBe(expected);
  });
});
