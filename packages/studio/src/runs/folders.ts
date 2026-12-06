/**
 * The folders a run may start in: FLOWBENCH_READ_DIRS, the repos added in the app, and every folder
 * in the repositories folder (ADR-0044, read on each ask), each with what the Run dialog shows
 * (dressed, git state, commands).
 */
import { existsSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { foldersIn } from '@flowbench/service-node';
import { inside, realPath } from '../paths.js';
import { lockHarness, readManifest, type RunManagerOptions } from './common.js';
import { defaultBranchAsync, gitInfoAsync, isRunBranch } from './git.js';
import type { FolderInfo } from './types.js';

export function createFolders(o: Pick<RunManagerOptions, 'readDirs' | 'repos' | 'recents' | 'root'>) {
  /** The repos added in the app that still exist, real paths. */
  const added = (): string[] => (o.repos?.repos() ?? []).filter((p) => isAbsolute(p) && existsSync(p)).map((p) => realPath(p));
  /** The folders in the repositories folder now, git repositories or not (a plain folder shows its one fix, Make it a git repository). */
  const inRoot = (): string[] => (o.root === undefined ? [] : foldersIn(o.root, { repos: false }).map((f) => realPath(f.path)));
  /** FLOWBENCH_READ_DIRS, then the repositories folder's, then the repos added in the app, each once. */
  const readDirs = (): string[] => {
    const out: string[] = [];
    for (const d of [...o.readDirs.map((x) => realPath(x)), ...inRoot(), ...added()]) if (!out.some((x) => inside(x, d) && inside(d, x))) out.push(d);
    return out;
  };
  const known = (folder: string): string | undefined => {
    if (typeof folder !== 'string' || !folder || !isAbsolute(folder)) return undefined;
    const real = realPath(folder);
    return readDirs().find((d) => inside(d, real) && inside(real, d));
  };

  /** The folders' paths in list order: with `project`, its recent repos first. No git asked. */
  function paths(project?: string): { ordered: string[]; recent: string[] } {
    const dirs = readDirs();
    const recent = project && o.recents ? o.recents.recent(project).map((p) => known(p)).filter((p): p is string => !!p) : [];
    return { ordered: [...recent.filter((p, i) => recent.indexOf(p) === i), ...dirs.filter((d) => !recent.includes(d))], recent };
  }

  /** The folders a run may use; with `project`, its recent repos first (marked `recent`). Git is
   *  asked for all of them at once, off the server's thread, so a long list never stalls it. */
  async function folders(project?: string): Promise<FolderInfo[]> {
    const { ordered, recent } = paths(project);
    const fromApp = new Set(added());
    const fromEnv = o.readDirs.map((x) => realPath(x));
    const gits = await Promise.all(
      ordered.map(async (path) => {
        const g = await gitInfoAsync(path, 'normal');
        return { g, base: isRunBranch(g.branch) ? ((await defaultBranchAsync(path)) ?? 'main') : undefined };
      }),
    );
    return ordered.map((path, at) => {
      const m = readManifest(path);
      const { g, base } = gits[at]!;
      const info: FolderInfo = {
        path,
        name: basename(path),
        dressed: !!m,
        ...(recent.includes(path) ? { recent: true as const } : {}),
        ...(fromApp.has(path) && !fromEnv.some((d) => inside(d, path) && inside(path, d)) ? { added: true as const } : {}),
        git: { repo: g.repo, ...(g.branch ? { branch: g.branch } : {}), dirty: g.dirty.length, ...(base ? { base } : {}), ...(g.outside !== undefined ? { outside: g.outside } : {}) },
        commands: [],
      };
      const lock = lockHarness(path);
      if (!m) {
        if (lock) info.harness = lock;
        return info;
      }
      info.harness = { name: m.harness?.name, version: m.harness?.version, ...(lock?.hash && lock.name === m.harness?.name ? { hash: lock.hash } : {}) };
      for (const e of m.entries) {
        const wf = m.workflows.find((w) => w.id === e.workflow);
        const trig = wf?.steps.find((s) => s.id === e.trigger);
        info.commands.push({
          command: e.command,
          skill: e.skill,
          workflow: e.workflow,
          workflowName: wf?.name ?? e.workflow,
          inputs: (trig?.outputs ?? []).map((p) => ({ port: p.port, ...(p.artifact ? { artifact: p.artifact } : {}), path: p.path ?? '', label: p.artifact ?? p.port })),
        });
      }
      return info;
    });
  }

  return { added, readDirs, known, paths, folders };
}
