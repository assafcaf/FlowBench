/**
 * Starting a run on this machine (docs/cutover-spec.md §1): the studio has dressed, committed and
 * preflighted the repository; this names where the run works and asks the Gateway to start the
 * published version there. The engine makes its own checkout from `base` on `branch`
 * (ADR-0019); nothing here touches the person's folder.
 *
 * - The repository is named as the engine knows it: the entry of `FLOWBENCH_ENGINE_REPOS` whose
 *   path is this folder (START1). A folder it does not list cannot run, and the answer says so.
 * - `base` is the folder's commit now (START2); the engine lays the version's harness down on the
 *   run's own branch from it (ADR-0048), and the folder is never written.
 * - `branch` is a new run branch, `flowbench/run-<12 hex>`, so runs never share one (START3).
 * - The run's bindings are what the studio read from the repository's own picks
 *   (`use_<need>` in `.flowbench/config.env`), for every need of the version (START6).
 * - A run that continues another (docs/runs-update.md) names the old run, its branch's head and the
 *   instances it carries, and starts from that head: the new version's harness is laid over it like
 *   any run's (START4, ADR-0048).
 *
 * `engineRuns` reads what continuing needs through the same session: one run with its events and
 * the folder of its repository, whether a newer run continues it already, and a version's
 * document from the Registry (RUNS1–3).
 */
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { isSkipped, type EngineEvent, type MachineReadiness, type InstallAnswer, type MyRun, type PreflightAnswer, type ReadinessAsk, type Result, type ServiceError } from '@flowbench/contracts';
import { GatewayClient, type Fetch } from '@flowbench/gateway-client';
import { repoFolder, reposWith } from '@flowbench/service-node';
import type { SessionKeeper } from './door.js';

export interface StartOptions {
  gateway: string;
  keeper: SessionKeeper;
  /** `FLOWBENCH_ENGINE_REPOS`: repository name → absolute path of its clone here. */
  repos: Readonly<Record<string, string>>;
  /** ADR-0044: the repositories folder (`FLOWBENCH_REPOS_ROOT`); each git repository directly in it is known by its folder's name, read on each ask. */
  root?: string;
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
  /** START6: the capabilities the run's steps need, bound to the servers of the plugins the repo picked. */
  bindings: Array<{ capability: string; servers: string[]; plugin?: string }>;
  /** START5: the workflow to start (a root one); the version's root when none is named. */
  workflow?: string;
  /** The commit the run starts from (the one the plan checked); the folder's HEAD when absent. */
  base?: string;
  /** The branch `base` is the head of, as the launch found it (run.env `base_branch`); none when the run starts from a commit (ADR-0059). */
  baseRef?: string;
  /** gateway/1.8: how the harness is laid on the run's branch (settings for a config.env it makes; replace conflicting files). */
  dress?: { set?: Record<string, string>; replace?: boolean };
  /** START4: continue `run`, carrying `carry` (instances done there, their work at `commit`, which the engine merges onto the run's branch). */
  continues?: { run: string; commit: string; carry: string[] };
  /** ADR-0048 amendment 5: the machine secret the person granted for pushes to the run's origin, by name. */
  push?: { secret: string };
  /** ADR-0069: start the version this many times as a set of trials (gateway `StartRequest.trials`); answers the first run. */
  trials?: number;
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

/** The branch checked out in `dir`, or undefined on a detached HEAD: the branch a run's base is taken from. */
const branchOf = (dir: string): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: dir, windowsHide: true, timeout: 30_000 }, (e, stdout) => {
      resolve(e ? undefined : stdout.trim() || undefined);
    });
  });

const same = async (a: string, b: string): Promise<boolean> => {
  try {
    return (await realpath(a)) === (await realpath(b));
  } catch {
    return false;
  }
};

/** A client on the kept session: `call` signs in again once when the Gateway forgot the session. */
function sessioned(o: Pick<StartOptions, 'gateway' | 'keeper' | 'fetch'>): <T>(call: (c: GatewayClient) => Promise<Result<T>>) => Promise<T> {
  let current: string | undefined;
  const client = new GatewayClient({ url: o.gateway, client: 'web', session: () => current, ...(o.fetch ? { fetch: o.fetch } : {}) });
  return async (call) => {
    current = await o.keeper.session(false);
    let r = await call(client);
    // a session the Gateway forgot: sign in again once (a start keeps its key, so it happens once)
    if (!r.ok && r.error.code === 'refused' && /session/i.test(r.error.message)) {
      current = await o.keeper.session(true);
      r = await call(client);
    }
    if (!r.ok) throw new GatewayRefusal(r.error);
    return r.value;
  };
}

/** A Gateway answer that refused, thrown with the whole refusal: its words, and the reason and details a caller acts on (ADR-0055). */
export class GatewayRefusal extends Error {
  constructor(readonly service: ServiceError) {
    super(service.message);
    this.name = 'GatewayRefusal';
  }
}

/** The studio's `start`: answers the new run's id, or throws why it could not start. */
export function engineStart(o: StartOptions): (s: StartSpec) => Promise<string> {
  const ask = sessioned(o);
  return async (s) => {
    const repo = await repoOf(o, s.dir);
    const c = s.continues;
    // ADR-0048: the run starts from the folder's commit now, or, continuing another run, from that
    // run's work (its branch's head, in the engine's clone); the engine lays the harness over it
    const base = c !== undefined ? c.commit : (s.base ?? (await head(s.dir)));
    // the branch the base is the head of (run.env base_branch=, fb.sh base --branch), for scripts: as the
    // launch found it; the folder's own only when the start names no commit. A run that continues
    // another, or starts from a past run's work, starts from a commit and names none (ADR-0059)
    const baseRef = c !== undefined ? undefined : (s.baseRef ?? (s.base === undefined ? await branchOf(s.dir) : undefined));
    const key = o.key();
    const body = {
      project: s.project,
      version: s.version,
      place: { repo, base, ...(baseRef !== undefined ? { baseRef } : {}), branch: `flowbench/run-${o.random()}` },
      inputs: s.inputs,
      params: s.params,
      bindings: s.bindings,
      ...(s.workflow !== undefined ? { workflow: s.workflow } : {}),
      ...(c ? { continues: { run: c.run, commit: c.commit, carry: c.carry } } : {}),
      ...(s.dress !== undefined ? { dress: s.dress } : {}),
      ...(s.push !== undefined ? { push: s.push } : {}),
      ...(s.trials !== undefined ? { trials: s.trials } : {}),
    };
    return (await ask((client) => client.start(key, body))).runId;
  };
}

/** The repository's name as the engine knows it: the entry whose path is this folder (START1). */
async function repoOf(o: Pick<StartOptions, 'repos' | 'root'>, dir: string): Promise<string> {
  for (const [name, path] of Object.entries(reposWith(o.repos, o.root))) if (await same(path, dir)) return name;
  throw new Error(`The engine does not know ${dir}. Put it in the repositories folder, or name it in FLOWBENCH_ENGINE_REPOS (for the engine and this server).`);
}

/** What `enginePreflight` asks: the version, the folder and the commit a start would run from. */
export interface PreflightSpec {
  dir: string;
  project: string;
  version: number;
  workflow?: string;
  at: string;
  bindings: Array<{ capability: string; servers: string[]; plugin?: string }>;
  dress?: { set?: Record<string, string>; replace?: boolean };
  /** ADR-0059 amendment 1: the run this start continues and the steps it carries; the engine checks their files. */
  continues?: { run: string; carry: string[] };
}

/** ADR-0048 item 3: the Gateway's preflight of a start from `at` of the folder's repository; nothing is written anywhere. */
export function enginePreflight(o: Pick<StartOptions, 'gateway' | 'keeper' | 'repos' | 'root' | 'fetch'>): (s: PreflightSpec) => Promise<PreflightAnswer> {
  const ask = sessioned(o);
  return async (s) => {
    const repo = await repoOf(o, s.dir);
    return ask((client) =>
      client.preflight({ project: s.project, version: s.version, repo, at: s.at, bindings: s.bindings, ...(s.workflow !== undefined ? { workflow: s.workflow } : {}), ...(s.dress !== undefined ? { dress: s.dress } : {}), ...(s.continues !== undefined ? { continues: s.continues } : {}) }),
    );
  };
}

/** What `engineInstall` asks (part 2b): the version, the folder, where its install branch starts, and the author when given. */
export interface InstallSpec {
  dir: string;
  project: string;
  version: number;
  at: string;
  author?: { name: string; email: string };
  /** ADR-0068: also install the suggested way of working. */
  wayOfWorking?: 'skill';
}

/** Part 2b: the Gateway's install of a version's installable harness on its own branch of the folder's repository. */
export function engineInstall(o: Pick<StartOptions, 'gateway' | 'keeper' | 'repos' | 'root' | 'fetch'>): (s: InstallSpec) => Promise<InstallAnswer> {
  const ask = sessioned(o);
  return async (s) => {
    const repo = await repoOf(o, s.dir);
    return ask((client) => client.install({ project: s.project, version: s.version, repo, at: s.at, ...(s.author !== undefined ? { author: s.author } : {}), ...(s.wayOfWorking !== undefined ? { wayOfWorking: s.wayOfWorking } : {}) }));
  };
}

/** ADR-0033: who this server's session is (`GET /v1/me`), asked once and kept; a failed ask is not kept. */
export function sessionPerson(o: Pick<StartOptions, 'gateway' | 'keeper' | 'fetch'>): () => Promise<string> {
  const ask = sessioned(o);
  let person: Promise<string> | undefined;
  return () => {
    if (person === undefined) {
      const p = ask((c) => c.me()).then((m) => m.person);
      person = p;
      p.catch(() => {
        if (person === p) person = undefined;
      });
    }
    return person;
  };
}

/** One run as continuing reads it (RUNS1). */
export interface EngineRunFacts {
  run: MyRun;
  /** Its whole log, in order. */
  events: EngineEvent[];
  /** The folder of its repository here (`FLOWBENCH_ENGINE_REPOS`); undefined when this server does not know it. */
  dir?: string;
  /** RUNS2: a newer run of the person's that continues it, when there is one. */
  continuedAs?: string;
}

export interface EngineRuns {
  run(runId: string): Promise<EngineRunFacts>;
  /** RUNS3: a published version's document, from the Registry. */
  version(project: string, version: number): Promise<unknown>;
  /** RUNS4: the machine's readiness (ADR-0046), so a plan checks against the machine that runs it. */
  readiness(ask: ReadinessAsk): Promise<MachineReadiness>;
}

/** A page of events, and of runs, while reading. */
const PAGE = 1000;
const RUN_PAGE = 100;

/** What continuing a run reads through the Gateway (RUNS1–3). */
export function engineRuns(o: Pick<StartOptions, 'gateway' | 'keeper' | 'repos' | 'root' | 'fetch'>): EngineRuns {
  const ask = sessioned(o);
  const events = async (runId: string, after: number, limit: number): Promise<EngineEvent[]> => {
    const out: EngineEvent[] = [];
    for (let seq = after; ; ) {
      const page = await ask((c) => c.events(runId, seq, Math.min(PAGE, limit - out.length)));
      // a line of a type a newer engine added is not one this reader acts on (ADR-0055)
      for (const e of page.events) if (!isSkipped(e)) out.push(e);
      const last = page.events.at(-1);
      if (last === undefined || out.length >= limit || last.seq >= page.last) return out;
      seq = last.seq;
    }
  };
  /** RUNS2: the person's runs newer than this one, newest first, whose start names it; at most one page. */
  const continuedAs = async (run: MyRun): Promise<string | undefined> => {
    const page = await ask((c) => c.runs(undefined, RUN_PAGE));
    for (const r of page.runs) {
      if (r.createdAt < run.createdAt || r.runId === run.runId) continue;
      const first = (await events(r.runId, 0, 1))[0];
      if (first?.type === 'RunStarted' && first.continues?.run === run.runId) return r.runId;
    }
    return undefined;
  };
  return {
    async run(runId) {
      const run = await ask((c) => c.run(runId));
      const log = await events(runId, 0, Number.MAX_SAFE_INTEGER);
      const started = log.find((e) => e.type === 'RunStarted');
      const repo = started?.type === 'RunStarted' ? started.place.repo : undefined;
      const dir = repo === undefined ? undefined : repoFolder(o.repos, o.root, repo);
      const next = await continuedAs(run);
      return { run, events: log, ...(dir !== undefined ? { dir } : {}), ...(next !== undefined ? { continuedAs: next } : {}) };
    },
    async version(project, version) {
      return (await ask((c) => c.versionGet(project, version))).doc;
    },
    readiness(r) {
      return ask((c) => c.engineReadiness(r));
    },
  };
}
