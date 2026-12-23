import type { HookEvent } from '../types.js';

export interface HookScope {
  target: string;
  worktreePaths: string[];
  sessionIds: Set<string>;
  otherProjects: string[];
}

function isWithin(path: string, root: string): boolean {
  const r = root.replace(/[/\\]+$/, '');
  return path === r || path.startsWith(`${r}/`);
}

/** Hooks report the chat's folder, which is often a worktree or subfolder of the project. */
export function hookBelongsToProject(ev: HookEvent, scope: HookScope): boolean {
  const path = ev.repoPath;
  if (!path || scope.sessionIds.has(ev.sessionId)) return true;
  const roots = [scope.target, ...scope.worktreePaths].filter((r) => isWithin(path, r));
  if (roots.length === 0) return false;
  const deepest = Math.max(...roots.map((r) => r.length));
  return !scope.otherProjects.some((p) => p.length > deepest && isWithin(path, p));
}
