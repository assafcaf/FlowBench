/**
 * The repositories folder (ADR-0044): one folder whose direct sub-folders are repositories runs may
 * use, each named by its folder. The engine, the web app's server and the launcher read it live,
 * so a repository put there, or added from the app, is usable without editing a setting or
 * restarting anything. A name `FLOWBENCH_ENGINE_REPOS` gives explicitly stays as it is and wins.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** A repository's name in the folder: its folder's name, the same on every OS. Never starts with a dot, so `.` and `..` never match. */
export const REPO_FOLDER_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
/** Windows device names, which no folder may take. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** Whether `name` may name a repository in the folder: a plain folder name, no device name, no trailing dot. */
export function repoFolderName(name: string): boolean {
  return REPO_FOLDER_NAME.test(name) && !RESERVED.test(name) && !name.endsWith('.');
}

/** Whether `dir` is a git repository's working folder (`.git` is a folder, or a file in a worktree). */
const isRepo = (dir: string): boolean => existsSync(join(dir, '.git'));

/** The folder's direct sub-folders with a usable name, sorted; `repos: true` keeps only git repositories. A folder that cannot be read has none. */
export function foldersIn(root: string, o: { repos: boolean }): Array<{ name: string; path: string }> {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const out: Array<{ name: string; path: string }> = [];
  for (const name of names.sort()) {
    if (!repoFolderName(name)) continue;
    const path = join(root, name);
    try {
      if (!statSync(path).isDirectory()) continue;
    } catch {
      continue;
    }
    if (o.repos && !isRepo(path)) continue;
    out.push({ name, path });
  }
  return out;
}

/**
 * Every repository a run may name: the explicit map first, then each git repository in `root` by
 * its folder name, unless the map already has that name.
 */
export function reposWith(explicit: Readonly<Record<string, string>>, root: string | undefined): Record<string, string> {
  const out: Record<string, string> = { ...explicit };
  if (root === undefined) return out;
  for (const { name, path } of foldersIn(root, { repos: true })) if (out[name] === undefined) out[name] = path;
  return out;
}

/** The folder of the repository `name`: the explicit map's, else `root/<name>` when that is a git repository; undefined otherwise. */
export function repoFolder(explicit: Readonly<Record<string, string>>, root: string | undefined, name: string): string | undefined {
  const named = explicit[name];
  if (named !== undefined) return named;
  if (root === undefined || !repoFolderName(name)) return undefined;
  const path = join(root, name);
  try {
    return statSync(path).isDirectory() && isRepo(path) ? path : undefined;
  } catch {
    return undefined;
  }
}
