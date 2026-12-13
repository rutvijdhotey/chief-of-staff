import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, stat, writeFile, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadRegisteredProjects,
  resolveCanonicalDir,
  saveRegisteredProjects,
} from '../../src/engine/registry.js';
import { CosAggregator } from '../../src/engine/aggregator.js';

describe('project registry persistence (D13)', () => {
  const temps: string[] = [];

  afterEach(async () => {
    for (const dir of temps.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('canonicalizes real directories via realpath and rejects files or missing paths', async () => {
    const base = await mkdtemp(join(tmpdir(), 'cos-reg-'));
    temps.push(base);
    const repoDir = join(base, 'repo-a');
    await mkdir(repoDir);
    const linkDir = join(base, 'repo-a-link');
    await symlink(repoDir, linkDir);
    const filePath = join(base, 'not-a-dir.txt');
    await writeFile(filePath, 'hi', 'utf8');

    const canonical = await realpath(repoDir);
    expect(await resolveCanonicalDir(linkDir)).toBe(canonical);
    expect(await resolveCanonicalDir(filePath)).toBeNull();
    expect(await resolveCanonicalDir(join(base, 'missing'))).toBeNull();
  });

  it('saves atomically with 0600 mode, dedupes, and recovers cleanly from missing or corrupt JSON', async () => {
    const base = await mkdtemp(join(tmpdir(), 'cos-reg-'));
    temps.push(base);
    const regFile = join(base, 'projects.json');
    const repoA = join(base, 'a');
    const repoB = join(base, 'b');
    await mkdir(repoA);
    await mkdir(repoB);

    // Missing file -> []
    expect(await loadRegisteredProjects(regFile)).toEqual([]);

    // Corrupt JSON -> []
    await writeFile(regFile, '{not valid json', 'utf8');
    expect(await loadRegisteredProjects(regFile)).toEqual([]);

    // Save with duplicates -> atomic 0600 write & deduped
    await saveRegisteredProjects(regFile, [repoA, repoB, repoA]);
    const st = await stat(regFile);
    expect(st.mode & 0o777).toBe(0o600);

    const loaded = await loadRegisteredProjects(regFile);
    expect(loaded).toEqual([await realpath(repoA), await realpath(repoB)]);

    // Deleted directory is filtered out on load
    await rm(repoB, { recursive: true, force: true });
    expect(await loadRegisteredProjects(regFile)).toEqual([await realpath(repoA)]);
  });

  it('CosAggregator.registerProject and unregisterProject persist and guard against removing last project', async () => {
    const base = await mkdtemp(join(tmpdir(), 'cos-reg-'));
    temps.push(base);
    const regFile = join(base, 'projects.json');
    const repoA = await realpath(await mkdtemp(join(base, 'a-')));
    const repoB = await realpath(await mkdtemp(join(base, 'b-')));

    const agg = new CosAggregator({ projects: [repoA], projectsFile: regFile });
    const regRes = await agg.registerProject(repoB);
    expect(regRes.ok).toBe(true);
    expect(regRes.repoPath).toBe(repoB);
    expect(agg.listProjects()).toEqual([repoA, repoB]);
    expect(await loadRegisteredProjects(regFile)).toEqual([repoA, repoB]);

    const badRes = await agg.registerProject(join(base, 'does-not-exist'));
    expect(badRes.ok).toBe(false);
    expect(agg.listProjects()).toEqual([repoA, repoB]);

    const delRes = await agg.unregisterProject(repoB);
    expect(delRes.ok).toBe(true);
    expect(agg.listProjects()).toEqual([repoA]);
    expect(await loadRegisteredProjects(regFile)).toEqual([repoA]);

    // Refuse removing the last remaining project
    const lastRes = await agg.unregisterProject(repoA);
    expect(lastRes.ok).toBe(false);
    expect(agg.listProjects()).toEqual([repoA]);
  });

  it('serializes concurrent register/unregister calls and rolls back in-memory state on persistence failure', async () => {
    const base = await mkdtemp(join(tmpdir(), 'cos-reg-conc-'));
    temps.push(base);
    const regFile = join(base, 'projects.json');
    const repoA = await realpath(await mkdtemp(join(base, 'a-')));
    const repoB = await realpath(await mkdtemp(join(base, 'b-')));
    const repoC = await realpath(await mkdtemp(join(base, 'c-')));

    const agg = new CosAggregator({ projects: [repoA], projectsFile: regFile });
    await Promise.all([agg.registerProject(repoB), agg.registerProject(repoC)]);
    expect(agg.listProjects()).toEqual([repoA, repoB, repoC]);
    expect(await loadRegisteredProjects(regFile)).toEqual([repoA, repoB, repoC]);

    // Make projectsFile point to a directory so rename fails -> in-memory state must remain unchanged
    const badPath = join(base, 'is-a-dir');
    await mkdir(badPath);
    const failingAgg = new CosAggregator({ projects: [repoA], projectsFile: badPath });
    await expect(failingAgg.registerProject(repoB)).rejects.toThrow();
    expect(failingAgg.listProjects()).toEqual([repoA]);
  });

  it('includes existing Antigravity brain directory in CosAggregator.getWatchPaths', async () => {
    const base = await mkdtemp(join(tmpdir(), 'cos-watch-'));
    temps.push(base);
    const repo = join(base, 'repo');
    const brain = join(base, 'brain');
    await mkdir(join(repo, 'docs'), { recursive: true });
    await mkdir(brain, { recursive: true });

    const agg = new CosAggregator({ projects: [repo], antigravityBrainDir: brain });
    const paths = agg.getWatchPaths(repo);
    expect(paths).toContain(join(repo, 'docs'));
    expect(paths).toContain(brain);
  });
});
