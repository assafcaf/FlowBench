/**
 * The few git facts a run launch needs (design-2 §1.3, §1.4): is the folder a repo, which branch
 * is checked out, its HEAD, what is uncommitted; and the one commit a launch makes.
 */
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { GIT_READ } from '@flowbench/kit/node';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function git(cwd: string, args: string[]): GitResult {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error?.message ?? '') };
}

export interface GitInfo {
  repo: boolean;
  /** The checked-out branch; absent on a detached HEAD. */
  branch?: string;
  /** HEAD's sha; absent before the first commit. */
  head?: string;
  /** Uncommitted paths (untracked too), relative to the folder, sorted. */
  dirty: string[];
  /** Not a repository git can read here: its `.git` is a file pointing to this folder outside it
   *  (a worktree's or a submodule's, often a host path a container can't follow). Never `init` it. */
  outside?: string;
}

/**
 * Where the folder's `.git` *file* points, when that is outside the folder (a worktree or a
 * submodule keeps its repository elsewhere). Undefined for a `.git` folder, no `.git`, or a
 * pointer into the folder itself. Asked only when git could not read the folder, so a pointer
 * git can follow (a worktree on the same disk) stays a repository.
 */
export function gitPointer(dir: string): string | undefined {
  const dot = resolve(dir, '.git');
  try {
    if (!statSync(dot).isFile()) return undefined;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, 'utf8'));
    if (!m) return undefined;
    const to = m[1]!;
    // a Windows path seen from Linux (C:\…, C:/…) is outside whatever this folder is
    if (/^[A-Za-z]:[\\/]/.test(to) && !isAbsolute(to)) return to;
    const rel = relative(dir, resolve(dir, to));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) ? undefined : to;
  } catch {
    return undefined;
  }
}

/** A folder git could not read: plain, or pointing outside (see `gitPointer`). */
const notRepo = (dir: string): GitInfo => {
  const outside = gitPointer(dir);
  return { repo: false, dirty: [], ...(outside !== undefined ? { outside } : {}) };
};

/** The two git calls `gitInfo` makes: where the folder is in its repo, then its status with the
 *  branch, read only (`GIT_READ`: fast on a checkout whose index another OS wrote). */
const WHERE_ARGS = ['rev-parse', '--is-inside-work-tree', '--show-prefix'];
export const statusArgs = (untracked: 'all' | 'normal'): string[] => [...GIT_READ, 'status', '--porcelain=v2', '--branch', '-z', `--untracked-files=${untracked}`];

/** The folder's git facts from those two calls' output (status v2: `# branch.*` headers, then entries). */
function infoOf(where: GitResult, status: GitResult): GitInfo {
  const [inside, prefix = ''] = where.stdout.split('\n').map((l) => l.trim());
  if (where.code !== 0 || inside !== 'true') return { repo: false, dirty: [] };
  let branch: string | undefined;
  let head: string | undefined;
  const dirty: string[] = [];
  const parts = status.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]!;
    if (!e) continue;
    if (e.startsWith('# ')) {
      const [, k, v = ''] = e.split(' ');
      if (k === 'branch.oid' && /^[0-9a-f]{7,}$/.test(v)) head = v;
      if (k === 'branch.head' && v !== '(detached)') branch = e.slice('# branch.head '.length);
      continue;
    }
    // "1 XY … path", "2 XY … score path" + the old path next, "u XY … path", "? path"
    const f = e.split(' ');
    const p = e[0] === '1' ? f.slice(8).join(' ') : e[0] === '2' ? f.slice(9).join(' ') : e[0] === 'u' ? f.slice(10).join(' ') : e[0] === '?' ? e.slice(2) : '';
    if (e[0] === '2') i++;
    if (!p) continue;
    if (!prefix) dirty.push(p);
    else if (p.startsWith(prefix)) dirty.push(p.slice(prefix.length));
  }
  return { repo: true, ...(branch ? { branch } : {}), ...(head ? { head } : {}), dirty: dirty.sort() };
}

export function gitInfo(dir: string): GitInfo {
  const where = git(dir, WHERE_ARGS);
  if (where.stdout.split('\n')[0]?.trim() !== 'true') return notRepo(dir);
  return infoOf(where, git(dir, statusArgs('all')));
}

/** `git` without blocking the server: for lists of folders that each ask git. */
export function gitAsync(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: stdout ?? '', stderr: stderr || (err && !stdout ? err.message : '') });
    });
  });
}

/**
 * `gitInfo` without blocking the server, for a list of folders. `untracked: 'normal'` names an
 * untracked folder once instead of walking every file in it: enough to say whether the checkout
 * has changes, and much less to read on a slow mount. `dirty` then counts entries, not files.
 */
export async function gitInfoAsync(dir: string, untracked: 'all' | 'normal' = 'all'): Promise<GitInfo> {
  const where = await gitAsync(dir, WHERE_ARGS);
  if (where.stdout.split('\n')[0]?.trim() !== 'true') return notRepo(dir);
  return infoOf(where, await gitAsync(dir, statusArgs(untracked)));
}

/** `defaultBranch` without blocking the server. */
export async function defaultBranchAsync(dir: string): Promise<string | undefined> {
  const o = await gitAsync(dir, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  if (o.code === 0 && o.stdout.trim()) return o.stdout.trim().replace(/^refs\/remotes\/origin\//, '');
  for (const b of ['main', 'master']) if ((await gitAsync(dir, ['show-ref', '--verify', '--quiet', `refs/heads/${b}`])).code === 0) return b;
  return undefined;
}

/** `git add -A -- <paths>` then `git commit -m <message> -- <paths>`: nothing else is staged. */
export function commitPaths(dir: string, paths: string[], message: string): GitResult {
  const add = git(dir, ['add', '-A', '--', ...paths]);
  if (add.code !== 0) return add;
  return git(dir, ['commit', '-q', '-m', message, '--', ...paths]);
}

/** The repo's default branch as fb.sh's `default-branch` finds it: origin/HEAD, else main or master; absent when none. */
export function defaultBranch(dir: string): string | undefined {
  const o = git(dir, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  if (o.code === 0 && o.stdout.trim()) return o.stdout.trim().replace(/^refs\/remotes\/origin\//, '');
  for (const b of ['main', 'master']) if (git(dir, ['show-ref', '--verify', '--quiet', `refs/heads/${b}`]).code === 0) return b;
  return undefined;
}

/** A branch fb.sh made for a run (`flowbench/<run id>`): a run's work, never a base for another run. */
export const isRunBranch = (branch: string | undefined): boolean => !!branch && branch.startsWith('flowbench/');
