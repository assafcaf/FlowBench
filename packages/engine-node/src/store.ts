/**
 * The engine's clone after a hard reboot (ADR-0062): a bounded check that the objects and refs a
 * run stands on can be read, made once per run per process before its first effect. A power cut can
 * leave an empty object file or a torn ref in the clone; without this, the damage surfaces later,
 * mid-step, in git's raw words. The check reads; it never repairs, fetches, collects or rewrites
 * anything, and never reads the person's repository.
 *
 * - **Base:** the run's base commit and its root tree, read in full (`cat-file commit`, `ls-tree`).
 * - **Tips:** the run branch, and the branch of each attempt worktree under the run's folder, each
 *   a ref that reads (a torn ref is named as a ref) and points at a commit that reads.
 * - **The run's own objects:** `rev-list --objects --verify-objects` from the tips, not past the
 *   base, over the newest STORE_CHECK_COMMITS commits (W30): it parses and hashes what the run stands on
 *   and never walks the base's history.
 */
import { existsSync, readdirSync } from 'node:fs';
import { git as machineGit, type Git, type GitResult } from './git.js';
import type { RunPlace } from './workspace.js';

/** The newest run commits whose objects the check reads (W30); older run commits are not checked. */
export const STORE_CHECK_COMMITS = 1000;

/** What part of the clone does not read. */
export type DamagedPart = 'base' | 'ref' | 'object';

/**
 * The engine's clone of a repository is damaged (ADR-0062): the step that met it halts with Retry,
 * which checks it again. Its words name the repository by its name only, the part that does not
 * read, the short object id and git's first line; FlowBench does not repair it.
 */
export class StoreDamaged extends Error {
  constructor(
    readonly repo: string,
    readonly part: DamagedPart,
    readonly what: string,
    readonly said: string,
  ) {
    super(`The engine's copy of ${repo} is damaged: ${what}${said !== '' ? ` (git: ${said})` : ''}. FlowBench does not repair it. Retry checks it again.`);
    this.name = 'StoreDamaged';
  }
}

/** The first 7 hex digits of an object id. */
const short = (oid: string): string => oid.slice(0, 7);

/** The object a line of git's names: by its loose file (`objects/ab/cdef…`) or by its id. */
function objectIn(line: string): string | undefined {
  const file = /objects[\\/]([0-9a-f]{2})[\\/]([0-9a-f]{38}(?:[0-9a-f]{24})?)\b/.exec(line);
  if (file !== null) return `${file[1] ?? ''}${file[2] ?? ''}`;
  return /\b([0-9a-f]{40}|[0-9a-f]{64})\b/.exec(line)?.[1];
}

/** git's lines that say it could not read something: its errors, and a warning about a broken ref. */
const troubled = (r: GitResult): string[] =>
  r.stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(error|fatal):/.test(l) || /^warning: ignoring broken ref/.test(l));

/**
 * Check the clone at `clone` holds what the run at `place` stands on (ADR-0062). Answers when it
 * does; throws StoreDamaged naming the first part that does not read. `repo` is the repository's
 * name, the only name of a place its words carry.
 */
export async function storeHolds(clone: string, place: RunPlace, repo: string, run: Git = machineGit, o: { commits?: number } = {}): Promise<void> {
  // git's words name the clone's own files relative to it (`./objects/…`); a full path, if git gives one, becomes the repository's name
  const plain = (line: string): string => [clone, clone.replace(/\\/g, '/')].reduce((t, p) => t.split(p).join(repo), line).replace(/\.$/, '');
  const firstOf = (r: GitResult): string => plain(troubled(r)[0] ?? r.stderr.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? `git exited ${String(r.code)}`);
  const damaged = (part: DamagedPart, what: string, r: GitResult): StoreDamaged => new StoreDamaged(repo, part, what, firstOf(r));

  // the base: its commit and its root tree, read in full (an empty loose object exists, and only reading it shows it is empty)
  const commit = await run(clone, ['cat-file', 'commit', place.base]);
  if (commit.code !== 0) throw damaged('base', `the run's base commit ${short(place.base)} cannot be read`, commit);
  const tree = /^tree ([0-9a-f]+)$/m.exec(commit.stdout)?.[1];
  if (tree === undefined) throw new StoreDamaged(repo, 'base', `the run's base commit ${short(place.base)} names no tree`, '');
  const listed = await run(clone, ['ls-tree', tree]);
  if (listed.code !== 0) throw damaged('base', `the root folder of the run's base commit ${short(place.base)} (${short(tree)}) cannot be read`, listed);

  // the tips: the run branch must be there; an attempt worktree's branch is checked when it is there
  const tips: string[] = [];
  const branches = [{ branch: place.branch, must: true }, ...worktreeBranches(place).map((branch) => ({ branch, must: false }))];
  for (const { branch, must } of branches) {
    if (branch === undefined) continue;
    const ref = await run(clone, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    const bad = troubled(ref);
    if (ref.code !== 0 || bad.length > 0) {
      if (bad.length > 0 || ref.code !== 1) throw damaged('ref', `the branch ${branch} cannot be read`, ref);
      if (must) throw new StoreDamaged(repo, 'ref', `the run branch ${branch} is not there`, '');
      continue;
    }
    const oid = ref.stdout.trim();
    const head = await run(clone, ['rev-parse', '--verify', '--quiet', `${oid}^{commit}`]);
    if (head.code !== 0 || troubled(head).length > 0) throw damaged('object', `the branch ${branch} points at ${short(oid)}, which cannot be read`, head);
    tips.push(oid);
  }
  if (tips.length === 0) return;

  // what the run stands on, newest first, up to the bound (W30); git ≤ 2.43 may say an object is broken and still exit 0
  const max = o.commits ?? STORE_CHECK_COMMITS;
  const walked = await run(clone, ['rev-list', '--objects', '--verify-objects', '--quiet', `--max-count=${String(max)}`, ...new Set(tips), '--not', place.base]);
  const bad = troubled(walked);
  if (walked.code !== 0 || bad.length > 0) {
    const oid = objectIn(bad[0] ?? '');
    throw damaged('object', `an object the run stands on${oid !== undefined ? `, ${short(oid)},` : ''} cannot be read`, walked);
  }
}

/** The branch of each attempt worktree in the run's folder, by the engine's naming (`flowbench/<run>-<folder>`, W2). */
function worktreeBranches(place: RunPlace): string[] {
  if (!existsSync(place.worktrees)) return [];
  return readdirSync(place.worktrees, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .map((name) => `flowbench/${place.runId}-${name}`);
}
