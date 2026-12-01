/**
 * The folders a run may start in: FLOWBENCH_READ_DIRS and the repos added in the app, each with
 * what the Run dialog shows (dressed, git state, commands, the open run).
 */
import { existsSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { inside, realPath } from '../paths.js';
import { lockHarness, readManifest } from './common.js';
import { defaultBranch, gitInfo, isRunBranch } from './git.js';
import { openIn, type RunCtx } from './records.js';
import type { FolderInfo } from './types.js';

export function createFolders(ctx: RunCtx) {
  const { o } = ctx;
  /** The repos added in the app that still exist, real paths. */
  const added = (): string[] => (o.repos?.repos() ?? []).filter((p) => isAbsolute(p) && existsSync(p)).map((p) => realPath(p));
  /** FLOWBENCH_READ_DIRS, then the repos added in the app, each once. */
  const readDirs = (): string[] => {
    const out: string[] = [];
    for (const d of [...o.readDirs.map((x) => realPath(x)), ...added()]) if (!out.some((x) => inside(x, d) && inside(d, x))) out.push(d);
    return out;
  };
  const known = (folder: string): string | undefined => {
    if (typeof folder !== 'string' || !folder || !isAbsolute(folder)) return undefined;
    const real = realPath(folder);
    return readDirs().find((d) => inside(d, real) && inside(real, d));
  };

  /** The folders a run may use; with `project`, its recent repos first (marked `recent`). */

  function folders(project?: string): FolderInfo[] {
    const dirs = readDirs();
    const recent = project && o.recents ? o.recents.recent(project).map((p) => known(p)).filter((p): p is string => !!p) : [];
    const ordered = [...recent.filter((p, i) => recent.indexOf(p) === i), ...dirs.filter((d) => !recent.includes(d))];
    const fromApp = new Set(added());
    const fromEnv = o.readDirs.map((x) => realPath(x));
    return ordered.map((path) => {
      const m = readManifest(path);
      const g = gitInfo(path);
      const info: FolderInfo = {
        path,
        name: basename(path),
        dressed: !!m,
        ...(recent.includes(path) ? { recent: true as const } : {}),
        ...(fromApp.has(path) && !fromEnv.some((d) => inside(d, path) && inside(path, d)) ? { added: true as const } : {}),
        git: { repo: g.repo, ...(g.branch ? { branch: g.branch } : {}), dirty: g.dirty.length, ...(isRunBranch(g.branch) ? { base: defaultBranch(path) ?? 'main' } : {}) },
        commands: [],
      };
      const open = openIn(ctx, path);
      if (open) info.open = open;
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

  return { added, readDirs, known, folders };
}
