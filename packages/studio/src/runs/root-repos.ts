/**
 * Adding a repository from the app (ADR-0044): a new one, or a clone of an https address, made in
 * the repositories folder (`FLOWBENCH_REPOS_ROOT`). The folder is the store: the engine and the
 * Run dialog find what is in it by name, so nothing else is recorded. The browser names only a
 * folder name inside it and, for a clone, the address; never a path.
 *
 * A clone runs in the background into a hidden folder (`.cloning-<name>`, which no list shows)
 * and becomes `<name>` only when it finished, so a half-made repository is never listed or run.
 * Its progress is in `clones()`, which the folder list carries until a failure is dismissed; the
 * Run dialog reads the list again while one is under way.
 */
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { REPO_NAME_RULE, repoNameProblem } from '@flowbench/contracts';
import { repoFolderName } from '@flowbench/service-node';
import type { RepoClone } from '@flowbench/schema';
import { RunError } from './common.js';
import { identity, initRepo } from './repos.js';

/** RR1: a clone stops after 30 minutes. */
export const CLONE_MS = 30 * 60_000;
/** RR2: at most 3 clones at once. */
export const CLONES_AT_ONCE = 3;
/** RR3: an address is at most 2,000 characters. */
export const URL_CHARS = 2000;

/** Runs `git clone` of `url` into `dest`: the exit code and git's last words. */
export type Cloner = (url: string, dest: string) => Promise<{ code: number; output: string }>;

/** `git clone`, never asking for a password (a repository that needs one fails at once instead of waiting). */
/**
 * RR7: the settings every repository FlowBench adds to the repositories folder gets. The folder is
 * shared with the host (a bind mount, often from Windows), where the same files are edited: file
 * modes do not cross it, so git must not count them as changes, and line endings stay as committed.
 */
export const FOLDER_REPO_CONFIG: Readonly<Record<string, string>> = { 'core.filemode': 'false', 'core.autocrlf': 'false' };

/** The `git clone` arguments for `url` into `dest`, with `FOLDER_REPO_CONFIG` written into the new repository. */
export function cloneArgs(url: string, dest: string): string[] {
  return ['clone', '--quiet', ...Object.entries(FOLDER_REPO_CONFIG).flatMap(([k, v]) => ['-c', `${k}=${v}`]), '--', url, dest];
}

export const gitClone: Cloner = (url, dest) =>
  new Promise((resolve) => {
    execFile('git', cloneArgs(url, dest), { encoding: 'utf8', windowsHide: true, timeout: CLONE_MS, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, output: `${stderr}${stdout}`.trim().slice(-2000) });
    });
  });


/** The address to clone, proven, and the folder name it suggests; or why it cannot be cloned. */
export function cloneSource(text: string): { url: string; name: string } | { error: string } {
  const t = text.trim();
  if (t === '') return { error: 'Paste the repository\'s https address.' };
  if (t.length > URL_CHARS) return { error: `That address is longer than ${String(URL_CHARS)} characters.` };
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return { error: 'That is not an address. Paste one that starts with https://, as on the repository\'s page.' };
  }
  if (u.protocol !== 'https:') return { error: 'FlowBench clones https addresses only (https://…). Copy the HTTPS one from the repository\'s page.' };
  if (u.username !== '' || u.password !== '') return { error: 'Leave the name and password out of the address: FlowBench clones public repositories only.' };
  const last = u.pathname.split('/').filter((p) => p !== '').at(-1) ?? '';
  const name = last.replace(/\.git$/i, '');
  return { url: u.href, name: repoFolderName(name) ? name : '' };
}

/** Why a clone failed, in plain words, from git's own. */
function cloneError(output: string): string {
  if (/could not read Username|Authentication failed|terminal prompts disabled|403|401/i.test(output)) return 'The repository asked to sign in: it is private, or there is none at that address. FlowBench clones public repositories only; put a private one in the repositories folder yourself.';
  if (/not found|does not exist|404/i.test(output)) return 'There is no repository at that address, or it is private.';
  if (/Could not resolve host|unable to access|Failed to connect|timed out/i.test(output)) return 'The address could not be reached from FlowBench. Check it, and that FlowBench may reach that site.';
  return 'git could not clone it.';
}

/**
 * Why FlowBench cannot add a repository to `root`, in people's words with the fix, or nothing when
 * it can. The usual cause is a bind-mounted folder owned by another user than the one FlowBench
 * runs as (Linux), which `docker compose` makes as root when the folder did not exist.
 */
export function unwritable(root: string, uid: number | undefined, shown: string = root): string | undefined {
  try {
    accessSync(root, constants.W_OK);
    return undefined;
  } catch {
    const who = uid === undefined ? 'the user FlowBench runs as' : `the user FlowBench runs as (uid ${String(uid)})`;
    const own = uid === undefined ? '' : ` or sudo chown -R ${String(uid)} <that folder>`;
    return `FlowBench may not write in the repositories folder (${shown}). On this machine, give ${who} write access to the folder FLOWBENCH_REPOS_DIR names: chmod -R a+rwX <that folder>${own}. Then try again.`;
  }
}

/**
 * `label`: the folder as the person knows it (FLOWBENCH_REPOS_LABEL: the host folder a container
 * sees as /repos, ADR-0054); the app shows it, never the container's path. Default: `root`.
 */
export function createRootRepos(root: string, o: { clone?: Cloner; label?: string } = {}) {
  const shown = o.label?.trim() || root;
  /** A path in the folder, as the person knows it. */
  const shownPath = (p: string): string => {
    const rel = relative(root, p);
    if (rel === '') return shown;
    if (rel.startsWith('..') || isAbsolute(rel)) return p;
    const sep = shown.includes('\\') && !shown.includes('/') ? '\\' : '/';
    return `${shown.replace(/[\\/]+$/, '')}${sep}${rel.split(/[\\/]/).join(sep)}`;
  };
  const runClone = o.clone ?? gitClone;
  /** Clones under way or failed, by folder name. */
  const clones = new Map<string, RepoClone>();

  /** Refuses a name that is not a plain folder name, or one already taken in the folder, and a folder FlowBench may not write in. */
  function free(name: string): string {
    const n = name.trim();
    const cannot = unwritable(root, process.getuid?.(), shown);
    if (cannot !== undefined) throw new RunError(409, cannot);
    const bad = repoNameProblem(n);
    if (bad !== undefined) throw new RunError(400, bad);
    if (existsSync(join(root, n))) throw new RunError(409, repoNameProblem(n, [n]) ?? n);
    if (clones.get(n)?.state === 'cloning') throw new RunError(409, `${n} is being cloned already.`);
    return n;
  }

  return {
    /** The repositories folder. */
    root,
    /** The folder as the person knows it, and a path in it so. */
    shown,
    shownPath,

    /** Clones under way, then failed ones, by name. */
    clones(): RepoClone[] {
      return [...clones.values()].sort((a, b) => (a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'cloning' ? -1 : 1));
    },

    /** A new repository: a folder in the repositories folder, git on main, a README and a first commit. */
    create(b: Record<string, unknown>): { ok: true; path: string; text: string } {
      const name = free(typeof b.name === 'string' ? b.name : '');
      const who = identity(root);
      if (who !== undefined) throw new RunError(409, who);
      const dir = join(root, name);
      mkdirSync(dir);
      try {
        initRepo(dir, { readme: `# ${name}\n`, config: FOLDER_REPO_CONFIG });
      } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        throw e;
      }
      clones.delete(name);
      return { ok: true, path: dir, text: `Created ${name} on main.` };
    },

    /** Starts cloning an https address into the folder; answers at once, the list shows how it goes. */
    clone(b: Record<string, unknown>): { ok: true; name: string; text: string } {
      const src = cloneSource(typeof b.url === 'string' ? b.url : '');
      if ('error' in src) throw new RunError(400, src.error);
      const asked = typeof b.name === 'string' && b.name.trim() !== '' ? b.name : src.name;
      if (asked === '') throw new RunError(400, `Name the folder it goes in. ${REPO_NAME_RULE}`);
      const name = free(asked);
      if ([...clones.values()].filter((c) => c.state === 'cloning').length >= CLONES_AT_ONCE) throw new RunError(429, `${String(CLONES_AT_ONCE)} repositories are being cloned already. Wait for one of them.`);
      const temp = join(root, `.cloning-${name}`);
      rmSync(temp, { recursive: true, force: true }); // what a stopped server left
      clones.set(name, { name, url: src.url, state: 'cloning' });
      const failed = (error: string): void => {
        rmSync(temp, { recursive: true, force: true });
        clones.set(name, { name, url: src.url, state: 'failed', error });
      };
      void runClone(src.url, temp).then(
        (r) => {
          if (r.code !== 0) return failed(cloneError(r.output));
          if (existsSync(join(root, name))) return failed(`${name} appeared in the repositories folder while it was cloning. Clone it under another name.`);
          try {
            renameSync(temp, join(root, name));
          } catch (e) {
            return failed(`The clone could not be moved into place: ${e instanceof Error ? e.message : String(e)}`);
          }
          clones.delete(name);
        },
        (e: unknown) => failed(`git could not be started: ${e instanceof Error ? e.message : String(e)}`),
      );
      return { ok: true, name, text: `Cloning ${name}…` };
    },

    /** Forgets a failed clone. */
    dismiss(b: Record<string, unknown>): { ok: true; text: string } {
      const name = typeof b.name === 'string' ? b.name : '';
      if (clones.get(name)?.state !== 'failed') throw new RunError(400, 'There is no failed clone of that name.');
      clones.delete(name);
      return { ok: true, text: 'Dismissed.' };
    },
  };
}

export type RootRepos = ReturnType<typeof createRootRepos>;
