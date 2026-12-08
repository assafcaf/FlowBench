/**
 * The engine's own clone of each repository (ADR-0054 item 2, ADR-0056): a bare repository in the
 * engine's data folder, fetched from the person's repository when a run is checked or started. Run
 * checkouts and attempt worktrees are worktrees of it, so mode bits, line endings and a slow mount
 * of the person's folder never reach a run, and nothing a run does is written into the person's
 * repository except the mirror of its own branch (ADR-0048 item 6).
 *
 * - The person's branches are fetched as the clone's own branches (`main` is their `main`, so a
 *   script that names the run's base branch finds it), except `flowbench/*`: those are the runs'
 *   branches, which live here, and a fetch must never move one back. The person's copies of them
 *   (mirrors, and branches of runs made before ADR-0048) are fetched into `refs/source/flowbench/*`,
 *   so a run that continues an old one has its commits.
 * - The clone carries their repository's own identity, so a commit in a run is by whom it would be.
 * - **Its one remote is the person's origin (ADR-0048 amendment 5, replacing amendment 3's no-push).**
 *   The clone's `origin` is the URL of the person's repository's own `origin` (without any sign-in
 *   the URL carries), for fetch and push; with no origin there, the clone has no remote, and a
 *   push fails in git's own words. The engine never invents a remote. The source itself is fetched
 *   by its path, never through a remote.
 * - **The only credential is one the person granted.** Every wider scope's credential helpers are
 *   cleared (an empty `credential.helper`), and the engine's own helper (`helper`, push.ts) is the
 *   one left: it answers a run's worktree with the secret the person granted for that run's origin
 *   in the Run dialog, and nothing else. With no grant, git's own error applies.
 * - The run's commits reach the person's repository only by the engine's mirror, a fetch run in the
 *   person's repository (`mirrorBranch`), which reads the clone and never pushes from it.
 *
 * Every git move is one command with an argument list (SE3), bounded (W9), and a failure names
 * what failed (R6).
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { gitOk, gitSaid, git as machineGit, type Git } from './git.js';
import { holdBranch, holdRunFiles } from './runfiles.js';

/** ADR-0048 amendment 3's scheme every push was rewritten to: a clone made then loses it on its next sync (amendment 5). */
export const NO_PUSH = 'flowbench-no-push://';
/** Amendment 3's settings that refused every push, taken off on every sync (amendment 5). */
const RETIRED = [`url.${NO_PUSH}.pushinsteadof`, 'push.default'] as const;
/** What the clone's origin fetches into: the host's branches as `origin/*`, apart from the person's, which are the clone's own. */
export const ORIGIN_FETCH = '+refs/heads/*:refs/remotes/origin/*';
/** Where the person's copies of run branches are, in the clone. */
export const SOURCE_RUNS = 'refs/source/flowbench/';
/**
 * How the clone's writes reach the disk (ADR-0062, W31): objects, refs and packs (`committed`) and
 * the index are flushed before git says it wrote them, so a power cut leaves no empty object or
 * torn ref behind. Run checkouts and worktrees share the clone's settings. git before 2.36 ignores
 * the key; `core.fsyncObjectFiles`, its older form, warns from 2.36 and is not used.
 */
export const CLONE_FSYNC = 'committed,index';

/** Settings of the person's repository the clone copies, so commits and pushes in a run do what they do there. */
const COPIED = ['user.name', 'user.email'] as const;

/** A repository's name (`app`, `org/app`) as its clone's folder in `dir`: one segment per part, `.git` at the end. */
export function cloneIn(dir: string, repo: string): string {
  const parts = repo.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`"${repo}" is not a repository name.`);
  return `${join(dir, 'clones', ...parts)}.git`;
}

/** Whether `p` is a full commit id. */
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

/** One move per clone at a time in this process: two starts of one repository never fetch over each other. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(clone: string, f: () => Promise<T>): Promise<T> {
  const before = queues.get(clone) ?? Promise.resolve();
  const next = before.then(f, f);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(clone, tail);
  void tail.then(() => {
    if (queues.get(clone) === tail) queues.delete(clone);
  });
  return next;
}

/** `git config --local --get-regexp`, as name → values; none when the key is not set (exit 1). */
async function localConfig(run: Git, repo: string, pattern: string): Promise<Array<[string, string]>> {
  const r = await run(repo, ['config', '--local', '--get-regexp', pattern]);
  if (r.code === 1) return [];
  if (r.code !== 0) throw new Error(`Could not read the git settings of ${repo}: ${gitSaid(r)}`);
  return r.stdout
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l): [string, string] => {
      const at = l.indexOf(' ');
      return at < 0 ? [l, ''] : [l.slice(0, at), l.slice(at + 1)];
    });
}

/** `core.fsync` set on the clone when it is not set; a value already there is kept as it is. */
async function durable(run: Git, clone: string): Promise<void> {
  const r = await run(clone, ['config', '--local', '--get', 'core.fsync']);
  // 1: the key is not set
  if (r.code === 0) return;
  if (r.code !== 1) throw new Error(`Could not read the git settings of ${clone}: ${gitSaid(r)}`);
  await gitOk(run, clone, ['config', '--local', 'core.fsync', CLONE_FSYNC], `Could not set how ${clone} writes to the disk`);
}

/**
 * The clone's writes are made durable (`core.fsync`, ADR-0062) when they are not yet: for a clone
 * made before, at a run's resume, in the clone's queue so it never meets a fetch.
 */
export function keepDurable(clone: string, run: Git = machineGit): Promise<void> {
  return serial(clone, () => durable(run, clone));
}

/** Every value of `key` taken off the repository's own settings; a key that was not set is what was wanted. */
async function unset(run: Git, repo: string, key: string): Promise<void> {
  const r = await run(repo, ['config', '--local', '--unset-all', key]);
  // 5: the key was not set
  if (r.code !== 0 && r.code !== 5) throw new Error(`Could not clear ${key} in ${repo}: ${gitSaid(r)}`);
}

/**
 * Make the clone of `source` at `clone` when it is not there, bring its remotes and identity in
 * line with the source's, and fetch the source's branches and tags. Answers the clone's folder.
 * A source that is not a git repository with a commit is an error naming it.
 */
export function syncClone(source: string, clone: string, run: Git = machineGit, o: { helper?: string } = {}): Promise<string> {
  return serial(clone, async () => {
    if (!existsSync(source)) throw new Error(`The repository folder ${source} is not there.`);
    const top = await run(source, ['rev-parse', '--git-dir']);
    if (top.code !== 0) throw new Error(`${source} is not a git repository: ${gitSaid(top)}`);
    if (!existsSync(join(clone, 'HEAD'))) {
      mkdirSync(dirname(clone), { recursive: true });
      await gitOk(run, dirname(clone), ['init', '--bare', '-q', clone], `Could not make the engine's clone ${clone}`);
    }
    // ADR-0048 amendment 5: origin, the person's own, is the one remote; any other (a clone made before kept the person's, and the source) goes
    const origin = await originUrl(source, run);
    const remotes = new Set((await localConfig(run, clone, '^remote\\.')).map(([k]) => /^remote\.(.+)\.[^.]+$/.exec(k)?.[1] ?? ''));
    for (const name of remotes) if (name !== '' && (name !== 'origin' || origin === undefined)) await gitOk(run, clone, ['remote', 'remove', name], `Could not drop the remote ${name} from ${clone}`);
    if (origin !== undefined) {
      await gitOk(run, clone, ['config', '--replace-all', 'remote.origin.url', origin], `Could not set the origin of ${clone}`);
      await gitOk(run, clone, ['config', '--replace-all', 'remote.origin.fetch', ORIGIN_FETCH], `Could not set what the origin of ${clone} fetches`);
      // a push goes where a fetch comes from: the origin's URL, never another of the clone's own
      await unset(run, clone, 'remote.origin.pushurl');
    }
    for (const key of RETIRED) await unset(run, clone, key);
    await durable(run, clone);
    // no helper of a wider scope (the machine's, the user's) is ever asked; the engine's own is the one left
    await gitOk(run, clone, ['config', '--replace-all', 'credential.helper', ''], `Could not clear the credential helpers of ${clone}`);
    if (o.helper !== undefined) await gitOk(run, clone, ['config', '--add', 'credential.helper', o.helper], `Could not set the engine's credential helper in ${clone}`);
    for (const key of COPIED) {
      const [found] = (await localConfig(run, source, `^${key.replace('.', '\\.')}$`)).map(([, v]) => v);
      if (found !== undefined) await gitOk(run, clone, ['config', key, found], `Could not set ${key} in ${clone}`);
      else await unset(run, clone, key);
    }
    // the source by its path, never a remote; no --prune: it would take the runs' own branches, which the source does not have, for stale ones
    await gitOk(run, clone, ['fetch', '-q', '--no-prune', '--update-head-ok', '--no-write-fetch-head', '--', source, '+refs/heads/*:refs/heads/*', '^refs/heads/flowbench/*', '+refs/tags/*:refs/tags/*'], `Could not fetch ${source} into the engine's clone`);
    // a negative refspec holds for the whole fetch, so the person's copies of run branches come in a second one
    await gitOk(run, clone, ['fetch', '-q', '--no-prune', '--no-tags', '--no-write-fetch-head', '--', source, `+refs/heads/flowbench/*:${SOURCE_RUNS}*`], `Could not fetch the run branches of ${source} into the engine's clone`);
    return clone;
  });
}

/**
 * The full commit id `at` names in the clone: a commit id, or a branch of the person's (as the
 * last fetch brought it). Undefined when the clone has no such commit or branch.
 */
export async function commitIn(clone: string, at: string, run: Git = machineGit): Promise<string | undefined> {
  const ref = COMMIT.test(at) ? at : `refs/heads/${at}`;
  const r = await run(clone, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (r.code === 1) return undefined;
  if (r.code !== 0) throw new Error(`Could not read ${at} in ${clone}: ${gitSaid(r)}`);
  return r.stdout.trim();
}

/** What a commit holds at the paths asked: the files that exist there, as text. */
export interface ReadAt {
  commit: string;
  /** Path → text, for each file asked that the commit has. */
  files: Record<string, string>;
  /** Every file under each folder asked (`dirs`, each ending in "/"), by its full path. */
  under: Record<string, string>;
}

/** The most paths one read may name (R5): far above what a dress reads. */
export const READ_PATHS_LIMIT = 5000;

/**
 * The files at `paths`, and every file under `dirs`, as `commit` holds them (no working tree is
 * read: a commit is never dirty). A path that is not a file there is left out.
 */
export async function readAt(clone: string, commit: string, paths: readonly string[], dirs: readonly string[], run: Git = machineGit): Promise<ReadAt> {
  if (!COMMIT.test(commit)) throw new Error(`${commit} is not a full commit id.`);
  if (paths.length + dirs.length > READ_PATHS_LIMIT) throw new Error(`A read names ${String(paths.length + dirs.length)} paths; at most ${String(READ_PATHS_LIMIT)}.`);
  const out: ReadAt = { commit, files: {}, under: {} };
  const asked = [...new Set([...paths, ...dirs.map((d) => d.replace(/\/+$/, ''))])];
  if (asked.length === 0) return out;
  const listed = await gitOk(run, clone, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...asked], `Could not list ${commit} in ${clone}`);
  const want = new Set(paths);
  for (const entry of listed.split('\0')) {
    if (entry === '') continue;
    const tab = entry.indexOf('\t');
    const [mode, type, oid] = entry.slice(0, tab).split(' ');
    const path = entry.slice(tab + 1);
    // a submodule (commit) or a link (120000) is not a file the harness reads
    if (type !== 'blob' || mode === '120000' || oid === undefined) continue;
    const inDir = dirs.some((d) => path.startsWith(d.endsWith('/') ? d : `${d}/`));
    if (!want.has(path) && !inDir) continue;
    const text = await gitOk(run, clone, ['cat-file', 'blob', oid], `Could not read ${path} at ${commit}`);
    if (want.has(path)) out.files[path] = text;
    if (inDir) out.under[path] = text;
  }
  return out;
}

/**
 * Show the run branch `branch` in the person's repository, under the same name
 * (`refs/heads/flowbench/…`, ADR-0048 item 6). It is the platform's ref there: it is moved to the
 * run branch's head whatever it held. It is a fetch run in the person's repository from the
 * clone's path (ADR-0048 amendment 3): the clone itself never pushes to the person's repository, and nothing else of the
 * person's repository moves (no tags, no pruning, no FETCH_HEAD, no garbage collection).
 * Given the run's `base`, a branch that tracks FlowBench's run files is never mirrored: the
 * effect that moved it stops naming them (ADR-0049 amendment 2). Given the run's `checkout`, it is
 * never mirrored while that checkout is on another branch: the effect that moved it stops naming
 * both (ADR-0049 amendment 3).
 */
export async function mirrorBranch(clone: string, source: string, branch: string, run: Git = machineGit, base?: string, checkout?: string): Promise<void> {
  if (!branch.startsWith('flowbench/')) throw new Error(`Only a run's own branch is mirrored; ${branch} is not under flowbench/.`);
  if (checkout !== undefined) await holdBranch(checkout, branch, run);
  if (base !== undefined) await holdRunFiles(clone, base, `refs/heads/${branch}`, branch, run);
  await gitOk(run, source, ['-c', 'gc.auto=0', 'fetch', '-q', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules', '--', clone, `+refs/heads/${branch}:refs/heads/${branch}`], `Could not show the run branch ${branch} in ${source}`);
}

/**
 * Delete the mirror of a run branch from the person's repository: asked again, nothing more
 * happens. A branch that is checked out there is git's refusal, named.
 */
export async function dropMirror(source: string, branch: string, run: Git = machineGit): Promise<boolean> {
  if (!branch.startsWith('flowbench/')) throw new Error(`Only a run's own branch is removed; ${branch} is not under flowbench/.`);
  const had = await run(source, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (had.code === 1) return false;
  if (had.code !== 0) throw new Error(`Could not tell whether ${source} has a branch ${branch}: ${gitSaid(had)}`);
  await gitOk(run, source, ['branch', '-D', '--', branch], `Could not delete the branch ${branch} in ${source}`);
  return true;
}

/** A repository as a host names it: `owner/name`, or a group path (`group/sub/name`). */
const REPOSITORY = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/;

/**
 * The repository a remote URL names on its host (ADR-0047 amendment 1): the path of an `https://`,
 * `http://` or `ssh://` URL, or of a scp-style `user@host:path`, without a trailing `.git` or `/`.
 * Undefined for a local path or a `file://` URL (no host names it) and for a path that is not
 * `owner/name` or a group path. The sign-in a URL may carry is never part of the answer.
 */
export function repositoryOfUrl(url: string): string | undefined {
  const text = url.trim();
  let path: string | undefined;
  const scheme = /^(https?|ssh|git):\/\/[^/]+\/(.+)$/i.exec(text);
  if (scheme !== null) path = scheme[2];
  else {
    // scp-style: no scheme, a host before the first `:`, and no `/` before it (a local path has one)
    const scp = /^(?:[^@/:\s]+@)?[^@/:\s]+:(?!\/\/)(.+)$/.exec(text);
    // a Windows drive letter (`C:\…` or `C:/…`) is a local path, never a host
    if (scp !== null && !/^[A-Za-z]:[\\/]/.test(text)) path = scp[1];
  }
  if (path === undefined) return undefined;
  const name = path.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/, '').replace(/^\/+/, '');
  return REPOSITORY.test(name) ? name : undefined;
}

/**
 * The run's repository as its host names it (ADR-0047 amendment 1): what the `origin` remote of
 * `repo` (the repository the run's branch is made in) names. Undefined when it has no `origin` or
 * its URL names no hosted repository; the engine never picks another remote in its place.
 */
export async function originRepository(repo: string, run: Git = machineGit): Promise<string | undefined> {
  const r = await run(repo, ['config', '--get', 'remote.origin.url']);
  // 1: the key is not set
  if (r.code === 1) return undefined;
  if (r.code !== 0) throw new Error(`Could not read the origin of ${repo}: ${gitSaid(r)}`);
  return repositoryOfUrl(r.stdout);
}

/**
 * A remote URL without the password or token it may carry (`https://me:tok@host/…` →
 * `https://me@host/…`): what the engine's clone is given, so no credential reaches it but one the
 * person granted (ADR-0048 amendment 5).
 */
export function withoutSignIn(url: string): string {
  return url.trim().replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^@/?#]*)@/, (_, scheme: string, info: string) => {
    const user = info.split(':')[0] ?? '';
    return user === '' ? scheme : `${scheme}${user}@`;
  });
}

/** The URL of `repo`'s `origin`, without any sign-in it carries; undefined when it has none. */
export async function originUrl(repo: string, run: Git = machineGit): Promise<string | undefined> {
  const r = await run(repo, ['config', '--get', 'remote.origin.url']);
  // 1: the key is not set
  if (r.code === 1) return undefined;
  if (r.code !== 0) throw new Error(`Could not read the origin of ${repo}: ${gitSaid(r)}`);
  const url = withoutSignIn(r.stdout);
  if (url === '') return undefined;
  // a relative path names a folder from the person's repository; the clone is elsewhere, so it gets the whole path
  const local = !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(url) && !/^[^/\\]+:/.test(url.replace(/^[A-Za-z]:[\\/]/, '/'));
  return local && !isAbsolute(url) ? resolve(repo, url) : url;
}

/**
 * The `protocol://host[:port]` git asks a credential helper about for a push to `url` (ADR-0048
 * amendment 5); undefined where git asks none: SSH, scp-style `host:path`, `git://`, a local path.
 */
export function credentialHost(url: string): string | undefined {
  const m = /^(https?):\/\/(?:[^@/?#]*@)?([^/?#]+)/i.exec(url.trim());
  return m === null ? undefined : `${(m[1] ?? '').toLowerCase()}://${(m[2] ?? '').toLowerCase()}`;
}
