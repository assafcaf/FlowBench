/**
 * The few git facts a run launch needs (design-2 §1.3, §1.4): is the folder a repo, which branch
 * is checked out, its HEAD, what is uncommitted; and the one commit a launch makes.
 */
import { spawnSync } from 'node:child_process';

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
}

export function gitInfo(dir: string): GitInfo {
  if (git(dir, ['rev-parse', '--is-inside-work-tree']).stdout.trim() !== 'true') return { repo: false, dirty: [] };
  const b = git(dir, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const h = git(dir, ['rev-parse', '-q', '--verify', 'HEAD']);
  const prefix = git(dir, ['rev-parse', '--show-prefix']).stdout.trim();
  const parts = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout.split('\0');
  const dirty: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]!;
    if (e.length < 4) continue;
    if (e[0] === 'R' || e[0] === 'C') i++; // the next part is the old path
    const p = e.slice(3);
    if (!prefix) dirty.push(p);
    else if (p.startsWith(prefix)) dirty.push(p.slice(prefix.length));
  }
  return {
    repo: true,
    ...(b.code === 0 && b.stdout.trim() ? { branch: b.stdout.trim() } : {}),
    ...(h.code === 0 && h.stdout.trim() ? { head: h.stdout.trim() } : {}),
    dirty: dirty.sort(),
  };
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
