/**
 * The folders a run may start in: FLOWBENCH_READ_DIRS, the repos added in the app, and every folder
 * in the repositories folder (ADR-0044, read on each ask), each with what the Run dialog shows
 * (dressed, commands), and each folder's git state asked on its own (FLOW-76).
 */
import { existsSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { foldersIn } from '@flowbench/service-node';
import { inside, realPath } from '../paths.js';
import { lockHarness, readManifest, type RunManagerOptions } from './common.js';
import { defaultBranchAsync, gitInfoAsync, isRunBranch } from './git.js';
import type { FolderGit, FolderInfo, FolderRow } from './types.js';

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

  /** A folder's git state: asked off the server's thread, so a slow repository stalls nothing else. */
  async function gitOf(path: string): Promise<FolderGit> {
    const g = await gitInfoAsync(path, 'normal');
    const base = isRunBranch(g.branch) ? ((await defaultBranchAsync(path)) ?? 'main') : undefined;
    return { repo: g.repo, ...(g.branch ? { branch: g.branch } : {}), dirty: g.dirty.length, ...(base ? { base } : {}), ...(g.outside !== undefined ? { outside: g.outside } : {}) };
  }

  /** FLOW-76: the folders a run may use, with no git asked (paths, names, manifests, commands), so
   *  the list answers at once; with `project`, its recent repos first (marked `recent`). */
  function rows(project?: string): FolderRow[] {
    const { ordered, recent } = paths(project);
    const fromApp = new Set(added());
    const fromEnv = o.readDirs.map((x) => realPath(x));
    return ordered.map((path) => {
      const m = readManifest(path);
      const info: FolderRow = {
        path,
        name: basename(path),
        dressed: !!m,
        ...(recent.includes(path) ? { recent: true as const } : {}),
        ...(fromApp.has(path) && !fromEnv.some((d) => inside(d, path) && inside(path, d)) ? { added: true as const } : {}),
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

  /** The folders with their git state, every folder's asked at once (the full `/folders` answer, kept for older clients). */
  async function folders(project?: string): Promise<FolderInfo[]> {
    return Promise.all(rows(project).map(async (f): Promise<FolderInfo> => ({ ...f, git: await gitOf(f.path) })));
  }

  /** FLOW-76: one listed folder's git state; undefined when the folder is not one a run may use. */
  async function state(folder: string): Promise<{ path: string; git: FolderGit } | undefined> {
    const path = known(folder);
    return path === undefined ? undefined : { path, git: await gitOf(path) };
  }

  return { added, readDirs, known, paths, rows, folders, state };
}
