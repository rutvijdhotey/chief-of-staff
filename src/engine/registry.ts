import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const MAX_REGISTERED_PROJECTS = 100;

export async function resolveCanonicalDir(dirPath: string): Promise<string | null> {
  if (!dirPath || typeof dirPath !== 'string') return null;
  const trimmed = dirPath.trim();
  if (!trimmed) return null;
  try {
    const resolved = resolve(trimmed);
    const st = await stat(resolved);
    if (!st.isDirectory()) return null;
    return await realpath(resolved);
  } catch {
    return null;
  }
}

export async function loadRegisteredProjects(filePath: string): Promise<string[]> {
  let parsed: unknown;
  try {
    const raw = await readFile(filePath, 'utf8');
    if (!raw.trim()) return [];
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { projects?: unknown }).projects)
      ? (parsed as { projects: unknown[] }).projects
      : [];

  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const canonical = await resolveCanonicalDir(item);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      result.push(canonical);
      if (result.length >= MAX_REGISTERED_PROJECTS) break;
    }
  }
  return result;
}

export async function saveRegisteredProjects(filePath: string, projects: string[]): Promise<void> {
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const p of projects) {
    if (typeof p !== 'string' || !p.trim()) continue;
    const canonical = (await resolveCanonicalDir(p)) ?? resolve(p);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      deduped.push(canonical);
      if (deduped.length >= MAX_REGISTERED_PROJECTS) break;
    }
  }

  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify({ projects: deduped }, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}
