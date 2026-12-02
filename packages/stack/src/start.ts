/**
 * Starting a run on this machine (docs/cutover-spec.md §1): the studio has dressed, committed and
 * preflighted the repository; this names where the run works and asks the Gateway to start the
 * published version there. The engine makes its own checkout from `base` on `branch`
 * (ADR-0019); nothing here touches the person's folder.
 *
 * - The repository is named as the engine knows it: the entry of `FLOWBENCH_ENGINE_REPOS` whose
 *   path is this folder (START1). A folder it does not list cannot run, and the answer says so.
 * - `base` is the folder's commit now (the dress commit, when there was one) (START2).
 * - `branch` is a new run branch, `flowbench/run-<12 hex>`, so runs never share one (START3).
 */
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { GatewayClient, type Fetch } from '@flowbench/gateway-client';
import type { SessionKeeper } from './door.js';

export interface StartOptions {
  gateway: string;
  keeper: SessionKeeper;
  /** `FLOWBENCH_ENGINE_REPOS`: repository name → absolute path of its clone here. */
  repos: Readonly<Record<string, string>>;
  /** 6 random bytes as 12 hex digits. */
  random: () => string;
  /** A new idempotency key. */
  key: () => string;
  fetch?: Fetch;
}

export interface StartSpec {
  dir: string;
  project: string;
  version: number;
  inputs: Record<string, string>;
  params: Record<string, string>;
}

/** `FLOWBENCH_ENGINE_REPOS`, proven: a JSON object of names to absolute paths. */
export function readRepos(text: string | undefined): Record<string, string> {
  if (text === undefined || text.trim() === '') return {};
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error('FLOWBENCH_ENGINE_REPOS is not JSON. Set it to {"<name>": "<absolute path>", …}.');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('FLOWBENCH_ENGINE_REPOS must be an object of repository names to paths.');
  const out: Record<string, string> = {};
  for (const [name, path] of Object.entries(v)) {
    if (typeof path !== 'string') throw new Error(`FLOWBENCH_ENGINE_REPOS: the path of ${name} is not text.`);
    out[name] = path;
  }
  return out;
}

const head = (dir: string): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile('git', ['rev-parse', 'HEAD'], { cwd: dir, windowsHide: true, timeout: 30_000 }, (e, stdout) => {
      if (e) reject(new Error(`${dir} has no commit to start from (git rev-parse HEAD failed).`));
      else resolve(stdout.trim());
    });
  });

const same = async (a: string, b: string): Promise<boolean> => {
  try {
    return (await realpath(a)) === (await realpath(b));
  } catch {
    return false;
  }
};

/** The studio's `start`: answers the new run's id, or throws why it could not start. */
export function engineStart(o: StartOptions): (s: StartSpec) => Promise<string> {
  const client = new GatewayClient({ url: o.gateway, client: 'web', session: () => current, ...(o.fetch ? { fetch: o.fetch } : {}) });
  let current: string | undefined;
  return async (s) => {
    let repo: string | undefined;
    for (const [name, path] of Object.entries(o.repos)) if (await same(path, s.dir)) repo = name;
    if (repo === undefined) throw new Error(`The engine does not know ${s.dir}. Add it to FLOWBENCH_ENGINE_REPOS (for the engine and this server), then Run again.`);
    const base = await head(s.dir);
    const key = o.key();
    const body = { project: s.project, version: s.version, place: { repo, base, branch: `flowbench/run-${o.random()}` }, inputs: s.inputs, params: s.params };
    current = await o.keeper.session(false);
    let r = await client.start(key, body);
    // a session the Gateway forgot: sign in again once, same key (the start happens once)
    if (!r.ok && r.error.code === 'refused' && /session/i.test(r.error.message)) {
      current = await o.keeper.session(true);
      r = await client.start(key, body);
    }
    if (!r.ok) throw new Error(r.error.message);
    return r.value.runId;
  };
}
