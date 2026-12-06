/**
 * What `npm run docker:up` and `docker:dev` check before they start the stack (docs/docker.md
 * "Start"): the mistakes a first install makes most, said in plain words with their fix, before
 * Docker turns them into a build or mount error.
 *
 * - no `.env`: compose would stop on FLOWBENCH_REPOS_DIR with no word on where to start;
 * - a repositories folder that does not exist: Docker would make it, owned by root on Linux, and
 *   FlowBench (uid 1000 in its containers) could not add a repository to it;
 * - no agent sign-in: everything starts, and the first run stops at its first step.
 *
 * Pure: no file is read here. `docker-images-main.ts` reads `.env` and the folder, and acts.
 */
import { isAbsolute, resolve } from 'node:path';

/** The variables in `.env` that sign the default agent in (compose.yaml passes them to the engine and the Assistant). */
export const SIGN_IN_VARS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const;

/** compose.yaml's defaults, used when `.env` names none. */
export const DEFAULT_WEB_PORT = '5180';
export const DEFAULT_REPOS_DIR = './repos';

/**
 * `KEY=value` lines as compose reads a `.env`: `#` lines and blank lines skipped, `export ` allowed,
 * one pair of matching quotes around a value taken off. Later lines win.
 */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).replace(/^export\s+/u, '').trim();
    let value = line.slice(eq + 1).trim();
    const q = value[0];
    if ((q === '"' || q === "'") && value.length >= 2 && value.endsWith(q)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

export interface SetupFacts {
  /** The folder compose runs in (the repository root). */
  readonly dir: string;
  /** `.env`'s text, or undefined when there is none. */
  readonly env: string | undefined;
  /** The shell's own variables: compose lets them win over `.env`. */
  readonly shell: Readonly<Record<string, string | undefined>>;
  /** Whether a folder exists. */
  readonly exists: (path: string) => boolean;
}

export type SetupPlan =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      /** The repositories folder, absolute. */
      readonly repos: string;
      /** Make it first, as the person running this (so they own it, not Docker's root). */
      readonly makeRepos: boolean;
      /** Things to say before starting: they do not stop it. */
      readonly notes: readonly string[];
      /** Where the web app answers once it is up. */
      readonly url: string;
    };

/** A setting as compose reads it: the shell's own value wins over `.env`'s; empty is unset. */
function setting(file: Readonly<Record<string, string>>, shell: SetupFacts['shell'], k: string): string {
  const own = shell[k];
  return own !== undefined && own !== '' ? own : (file[k] ?? '');
}

/** The repositories folder `.env` (or the shell) names, absolute: relative paths are from `dir`, as compose reads them. */
export function reposOf(dir: string, env: string, shell: SetupFacts['shell']): string {
  const named = setting(parseEnv(env), shell, 'FLOWBENCH_REPOS_DIR');
  const p = named === '' ? DEFAULT_REPOS_DIR : named;
  return isAbsolute(p) || /^[A-Za-z]:[\\/]/u.test(p) ? p : resolve(dir, p);
}

/** What to do before `docker compose up`, from the facts of this machine. */
export function planSetup(f: SetupFacts): SetupPlan {
  if (f.env === undefined) {
    return {
      ok: false,
      error: 'There is no .env here. Copy the example and fill it in first: cp .env.example .env (Windows: copy .env.example .env), then set FLOWBENCH_REPOS_DIR and your agent\'s sign-in (docs/docker.md, "Start").',
    };
  }
  const file = parseEnv(f.env);
  const get = (k: string): string => setting(file, f.shell, k);
  const repos = reposOf(f.dir, f.env, f.shell);
  const notes: string[] = [];
  const makeRepos = !f.exists(repos);
  if (makeRepos) notes.push(`The repositories folder ${repos} does not exist yet: it is made now, empty. Add repositories from the Run dialog, or put clones there.`);
  if (SIGN_IN_VARS.every((k) => get(k) === '')) {
    notes.push(`No agent sign-in in .env (${SIGN_IN_VARS.join(' or ')}): FlowBench starts, but a run cannot start its agents until you set one and run this again (docs/docker.md, "Sign in").`);
  }
  const port = get('FLOWBENCH_WEB_PUBLISH') === '' ? DEFAULT_WEB_PORT : get('FLOWBENCH_WEB_PUBLISH');
  return { ok: true, repos, makeRepos, notes, url: `http://127.0.0.1:${port}` };
}
