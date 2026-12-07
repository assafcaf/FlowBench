/**
 * Install harness (part 2b): the installable harness as one commit of the person's, made in the
 * engine's own clone on a `flowbench/install-…` branch, and shown in the person's repository through
 * the same mirror as a run's branch (ADR-0048 amendment 3). Nothing is written to the person's
 * working tree, and no other branch moves. The author is the person (as given, else as the
 * repository's own git settings hold them); the committer is FlowBench.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Author, Effect } from '@flowbench/contracts';
import { commitIn, mirrorBranch } from './clone.js';
import { gitOk, gitSaid, git as machineGit, type Git } from './git.js';
import { COMMITTER, applyEffects } from './workspace.js';

/** The install branch moved since the plan read it: plan again. */
export class InstallMoved extends Error {
  constructor(
    readonly branch: string,
    readonly head: string,
  ) {
    super(`${branch} moved since it was read (it is at ${head.slice(0, 7)} now). Install again.`);
    this.name = 'InstallMoved';
  }
}

/** No author was given and the repository's git settings name none. */
export class NoAuthor extends Error {
  constructor() {
    super("The repository's git settings name no author, and none was given. Give your name and email address for the commit.");
    this.name = 'NoAuthor';
  }
}

export interface InstallAsk {
  branch: string;
  /** The commit the plan read: the branch's head when it exists, else the commit it starts from. */
  at: string;
  effects: readonly Effect[];
  message: string;
  author?: Author | undefined;
}

/** The author the clone's copy of the repository's own git settings gives, when it holds both a name and an address. */
async function authorIn(clone: string, run: Git): Promise<Author | undefined> {
  const one = async (key: string): Promise<string | undefined> => {
    const r = await run(clone, ['config', '--local', '--get', key]);
    if (r.code === 1) return undefined;
    if (r.code !== 0) throw new Error(`Could not read ${key} in ${clone}: ${gitSaid(r)}`);
    return r.stdout.trim() || undefined;
  };
  const name = await one('user.name');
  const email = await one('user.email');
  return name === undefined || email === undefined ? undefined : { name, email };
}

const ZERO = '0'.repeat(40);

/**
 * Make the install commit on `q.branch` in `clone` and mirror the branch into `source`. A branch that
 * exists must be at `q.at`. Answers the branch's head and whether a commit was made (none when the
 * effects change nothing: the branch is then at `q.at`).
 */
export async function installHarness(clone: string, source: string, q: InstallAsk, run: Git = machineGit): Promise<{ commit: string; made: boolean }> {
  if (!q.branch.startsWith('flowbench/install-')) throw new Error(`An installed harness goes on a flowbench/install- branch, not ${q.branch}.`);
  const head = await commitIn(clone, q.branch, run);
  if (head !== undefined && head !== q.at) throw new InstallMoved(q.branch, head);
  const author = q.author ?? (await authorIn(clone, run));
  if (author === undefined) throw new NoAuthor();
  const dir = mkdtempSync(join(tmpdir(), 'fb-install-'));
  let commit = q.at;
  try {
    await gitOk(run, clone, ['worktree', 'add', '-q', '--detach', '--', dir, q.at], `Could not check out ${q.at.slice(0, 7)} to install on`);
    applyEffects(dir, q.effects);
    // a fresh checkout: only the effects are changes; -f, because a harness file may be one the repository ignores
    await gitOk(run, dir, ['add', '-A', '-f', '--', '.'], `Could not stage the harness in ${dir}`);
    // the effects say each file's mode; git takes it from the disk only where the file system keeps one
    // (core.filemode is false on Windows), so the index gets it from the effects; a file is named by the
    // last effect on it, which a later remove may have taken away
    const last = new Map(q.effects.map((e) => [e.path, e] as const));
    for (const [flag, mode] of [['+x', 'exec'], ['-x', 'plain']] as const) {
      const paths = [...last.values()].flatMap((e) => (e.op === 'write' && e.mode === mode && existsSync(join(dir, e.path)) ? [e.path] : []));
      if (paths.length) await gitOk(run, dir, ['update-index', `--chmod=${flag}`, '--', ...paths], `Could not set the harness's file modes in ${dir}`);
    }
    const staged = await run(dir, ['diff', '--cached', '--quiet']);
    if (staged.code !== 0 && staged.code !== 1) throw new Error(`Could not read what is staged in ${dir}: ${gitSaid(staged)}`);
    if (staged.code === 1) {
      await gitOk(run, dir, ['-c', `user.name=${COMMITTER.name}`, '-c', `user.email=${COMMITTER.email}`, '-c', 'user.useConfigOnly=false', 'commit', '-q', '--no-verify', '--author', `${author.name} <${author.email}>`, '-m', q.message], `Could not commit the harness in ${dir}`);
      commit = (await gitOk(run, dir, ['rev-parse', 'HEAD'], `Could not read the commit made in ${dir}`)).trim();
    }
  } finally {
    const r = await run(clone, ['worktree', 'remove', '--force', '--', dir]);
    if (r.code !== 0) rmSync(dir, { recursive: true, force: true });
    await run(clone, ['worktree', 'prune']);
  }
  // compare-and-swap: a second install that raced this one fails here, never overwrites it
  if (head !== commit) await gitOk(run, clone, ['update-ref', `refs/heads/${q.branch}`, commit, head ?? ZERO], `Could not move ${q.branch}`);
  await mirrorBranch(clone, source, q.branch, run, q.at);
  return { commit, made: commit !== q.at };
}
