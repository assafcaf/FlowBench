/**
 * Real git repositories in temporary folders, for the workspace, script and agent workers and the
 * end-to-end tests. Every repository is made from nothing here, so no test depends on a machine's
 * own repositories, settings or global git config.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** git with no user or system config, a fixed author, and no prompts. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim();
}

export interface Repo {
  root: string;
  write(path: string, text: string, mode?: number): void;
  read(path: string): string;
  has(path: string): boolean;
  commit(message: string): string;
  git(...args: string[]): string;
  /** Uncommitted changes, as `git status --porcelain` lines. */
  dirty(): string[];
  dispose(): void;
}

/** A repository with one commit on `main`, holding `files`. */
export function makeRepo(files: Record<string, string | { text: string; mode: number }> = { 'README.md': '# test\n' }): Repo {
  const root = mkdtempSync(join(tmpdir(), 'fb-repo-'));
  const r: Repo = {
    root,
    write(path, text, mode) {
      const p = join(root, path);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, text);
      if (mode !== undefined) chmodSync(p, mode);
    },
    read: (path) => readFileSync(join(root, path), 'utf8'),
    has: (path) => existsSync(join(root, path)),
    commit(message) {
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '--allow-empty', '-m', message);
      return git(root, 'rev-parse', 'HEAD');
    },
    git: (...args) => git(root, ...args),
    dirty: () => git(root, 'status', '--porcelain').split('\n').filter(Boolean),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
  git(root, 'init', '-q', '-b', 'main');
  for (const [p, f] of Object.entries(files)) {
    if (typeof f === 'string') r.write(p, f);
    else r.write(p, f.text, f.mode);
  }
  r.commit('start');
  return r;
}

/** Wait until `cond` holds or `ms` pass; true when it held. */
export async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return cond();
}
