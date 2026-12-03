/**
 * Throwaway git repositories a run works on, and the facts a test reads from them itself (commits,
 * branches, files), never from the app: a test checks what the app shows against these.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const GIT_IDENTITY = ['-c', 'user.name=ui-e2e', '-c', 'user.email=ui-e2e@example.invalid', '-c', 'commit.gpgsign=false'];

/** A new empty folder under the system temp folder, named for the test that owns it. */
export function scratch(name: string): string {
  return mkdtempSync(join(tmpdir(), `fb-ui-${name}-`));
}

/** `git <args>` in `repo`; a failure throws with git's own words. */
export function git(repo: string, ...args: string[]): string {
  return execFileSync('git', [...GIT_IDENTITY, ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A repository on `main` with one commit holding `files` (path → text). */
export function makeRepo(parent: string, name: string, files: Readonly<Record<string, string>>): string {
  const repo = join(parent, name);
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  // the app commits as the repository's own identity (the mock stack has no person's HOME)
  git(repo, 'config', 'user.name', 'ui-e2e');
  git(repo, 'config', 'user.email', 'ui-e2e@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  for (const [path, text] of Object.entries(files)) {
    const abs = join(repo, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return repo;
}

/** Every local branch of `repo`. */
export function branches(repo: string): string[] {
  return git(repo, 'branch', '--format=%(refname:short)').split('\n').filter((b) => b !== '');
}

/** The text of `path` at `ref`, or undefined when the ref has no such file. */
export function fileAt(repo: string, ref: string, path: string): string | undefined {
  try {
    return git(repo, 'show', `${ref}:${path}`);
  } catch {
    return undefined;
  }
}

/** Paths under `prefix` in the tree of `ref`. */
export function filesAt(repo: string, ref: string, prefix: string): string[] {
  return git(repo, 'ls-tree', '-r', '--name-only', ref, '--', prefix).split('\n').filter((p) => p !== '');
}

/** The subjects of the commits on `ref` that `base` lacks, oldest first. */
export function commitsSince(repo: string, base: string, ref: string): string[] {
  return git(repo, 'log', '--reverse', '--format=%s', `${base}..${ref}`).split('\n').filter((s) => s !== '');
}
