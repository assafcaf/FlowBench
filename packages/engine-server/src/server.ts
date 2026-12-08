/**
 * The engine process, put together (docs/engine-service-spec.md §1): its stores in its own data
 * folder, the runs it leases, its workers, its HTTP API and stream, its timers. `main.ts` calls
 * this with the real machine; tests call it with stand-ins for the agent runner and the clock.
 *
 * Order at start (ES2): stores open, unfinished runs are leased and opened, and only then does it
 * listen. Order at shutdown (ES3): stop listening, end streams, close runs, give back leases,
 * close stores.
 */
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DRESS_BASE_DIRS, DRESS_STATE_PATHS, REPOSITORY_SLOT, RUN_LAYOUT, checkEvent, credentialsOf, factsOfServer, fail, hooksOn, machineGaps, ok, usesRepository, type StartCheckAnswer, type HookEnforcement, type Binding, type EngineEventBody, type MachineDemand, type PlanServer, type Probe, type RepoInstall, type RepoInstallAnswer, type RepoRead, type RepoReadAnswer, type Result, type RunLayout, type RunPlace as RunPin, type RunPlanContract, type StartDress, type StartRun, type Build, type CheckContinues, type EngineEvent } from '@flowbench/contracts';
import { asPlanServer, harnessOf, type ServerDefs } from '@flowbench/agent-acp';
import { fingerprint, repoFolder, urlOf } from '@flowbench/service-node';
import { carriedFiles, type CarriedFile, type Workers } from '@flowbench/engine';
import { InstallMoved, NoAuthor, SqliteLogStore, carriedProblems, cloneIn, layCarried, commitIn, installHarness, readAt, dropMirror, makeRunPlace, mirrorBranch, nodeWorkers, originRepository, originUrl, credentialHost, pushKeeper, keepDurable, removeRunPlace, runFolder, runPlaceIn, storeHolds, syncClone, type DressEffect, type MachineTools, type TurnRunner } from '@flowbench/engine-node';
import { CommandStore, Idempotent, KEY_DAYS } from './commands.js';
import type { EngineConfig } from './config.js';
import { CallSecrets, guarded } from './guard.js';
import { RunHost, type Clock } from './host.js';
import { secretNames, type Machine } from './machine.js';
import { engineApi } from './http.js';
import { secretsIn } from './secrets.js';
import { StreamHub } from './stream.js';

/** How a repository becomes known to the engine. */
const ADD_IT = 'Add it from the Run dialog, put it in the repositories folder (FLOWBENCH_ENGINE_REPOS_ROOT), or name it in FLOWBENCH_ENGINE_REPOS.';

export interface EngineDeps {
  /** The commit this process's image was built from (`FLOWBENCH_COMMIT`), named in `/readyz`. */
  build?: () => Build;
  /** Set while an update waits to be applied (ADR-0055 item 5, QA P16-1): reads are answered, new work is refused. */
  pending?: () => string | undefined;
  /** Runs agent turns. It reads the secret values of its call from `calls`. */
  runner: (calls: CallSecrets) => TurnRunner;
  /** Whether the runner can start an agent now (the `runner` readiness check). */
  runnerReady: () => Promise<Probe>;
  /** What this machine is set up with and whether it is ready (ADR-0046): the runner reads the same one. */
  machine: Machine;
  /** The service token the Gateway presents, already read from its file. */
  token: string;
  tools: MachineTools;
  clock: Clock;
  /** Runs `f` every `ms` until the returned stop is called: `setInterval` in `main.ts`, by hand in tests (R7, R8). */
  every: Every;
  /** Whether file permission bits protect secrets here (not on Windows). */
  posix: boolean;
  report: (what: string, error: unknown) => void;
  /** What an operator should know that is not an error: the process log. */
  info?: (what: string) => void;
}

/** A repeating timer: runs `f` every `ms`; the answer stops it. */
export type Every = (ms: number, f: () => void) => () => void;

export interface RunningEngine {
  /** Where it listens, `http://host:port`. */
  url: string;
  host: RunHost;
  /** ES3: shut down in order; resolves when everything is closed. */
  close(): Promise<void>;
}

const HOUR = 60 * 60 * 1000;

/**
 * Keeps a run's harness file (ADR-0056). It is named by the hash of its text, so it is written once:
 * one that exists is never written again (the runs of one version share it, and a rewrite in place
 * once gave a run's reader an empty file: "Unexpected end of JSON input"). The first write goes to
 * another name and is renamed into place; a rename that loses to a racing first write (EPERM or
 * EEXIST on Windows, where the file is held open) is that write, once the file is there.
 */
export async function keepWhole(file: string, text: string, move: (from: string, to: string) => Promise<void> = rename): Promise<void> {
  if (existsSync(file)) return;
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.${randomUUID()}.tmp`;
  await writeFile(tmp, text);
  try {
    await move(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    if (!existsSync(file)) throw e;
  }
}

export async function startEngine(cfg: EngineConfig, d: EngineDeps): Promise<RunningEngine> {
  // a run's own folder (ADR-0022): its files, its checkout and its worktrees
  const runDir = (runId: string, layout: RunLayout | undefined): string => runFolder(cfg.dataDir, runId, layout);
  // ADR-0044: a repository by name, from FLOWBENCH_ENGINE_REPOS or the repositories folder, read when asked (one added since this engine started is found)
  const repoOf = (name: string): string | undefined => repoFolder(cfg.repos, cfg.reposRoot, name);
  const machine = d.machine;
  const store = new SqliteLogStore(join(cfg.dataDir, 'engine.db'), { owner: cfg.instance, now: () => new Date(d.clock.ms()) });
  const commands = new CommandStore(join(cfg.dataDir, 'commands.db'));
  const calls = new CallSecrets();
  const runner = d.runner(calls);
  const secrets = secretsIn(cfg.secretsDir, d.posix);
  // ADR-0048 amendment 5: the engine's own credential helper, answering a run's worktrees with the push secret the person granted
  const push = await pushKeeper({ dataDir: cfg.dataDir, value: (name) => d.machine.value(name), report: d.report });

  /**
   * The engine's own clone of a repository (ADR-0054 item 2), fetched from the person's folder now:
   * a run is checked and started from what the person's repository holds at this moment.
   */
  const fetched = async (repo: string): Promise<Result<{ source: string; clone: string }>> => {
    const source = repoOf(repo);
    if (source === undefined) return fail('refused', `This engine has no clone of the repository "${repo}". ${ADD_IT} Then start the run again.`);
    try {
      return ok({ source, clone: await syncClone(source, cloneIn(cfg.dataDir, repo), undefined, { helper: push.helper }) });
    } catch (e) {
      return fail('refused', `Could not bring ${repo} up to date in the engine's clone: ${said(e)}`);
    }
  };

  /**
   * ADR-0048 item 3: why a run of `plan` on `repo` with `bindings` could not start here now. The
   * Run dialog asks it (`/v1/check`) and admission runs it, so both refuse for the same reasons.
   */
  const startCheck = async (repo: string, plan: RunPlanContract, bindings: readonly Binding[], hooked: readonly string[] = [], project?: string, continues?: CheckContinues): Promise<StartCheckAnswer> => {
    const source = repoOf(repo);
    if (source === undefined) return { problems: [`This engine has no clone of the repository "${repo}". ${ADD_IT}`] };
    // ADR-0059 amendment 1: every run file the carried steps wrote, still in the old run's folder as its log recorded it
    const carrying = continues === undefined ? [] : await carryProblems(continues);
    // ADR-0046: the machine checked now for what this run asks, by the one function every screen uses
    const { demand, undefinedServers, defs } = runDemand(plan, bindings, cfg.servers, harnessOf(cfg.agent));
    // P7-3: each server checked as a step would be given it, unless a check young enough is kept
    const tools = [...defs].map(([server, def]) => ({ server, def }));
    const ready = await machine.readiness({ harnesses: [...demand.harnesses], secrets: demand.servers.flatMap((x) => [...x.secrets]), programs: demand.servers.flatMap((x) => (x.program === undefined ? [] : [x.program])), tools: { servers: tools, check: 'due' } });
    // ADR-0047 amendment 1: the run's repository is the one its branch is made in, as its origin names it; never another
    const repository = await originRepository(source);
    const scoped = [...defs].filter(([, def]) => usesRepository(def)).map(([name]) => name);
    const unscoped = repository === undefined && scoped.length > 0 ? [`${scoped.join(', ')} ${scoped.length === 1 ? 'is' : 'are'} limited to the run's repository, but ${repo} has no origin on a host (its remote "origin" names no owner/name), so there is nothing to limit ${scoped.length === 1 ? 'it' : 'them'} to. Add the origin to ${repo}, or use a definition that does not read \${${REPOSITORY_SLOT}}.`] : [];
    const problems = [...carrying, ...undefinedServers, ...unscoped, ...machineGaps(demand, ready).filter((g) => g.level === 'error').map((g) => g.message), ...unhooked(plan, hooked, ready.harnesses, harnessOf(cfg.agent))];
    const credentials = credentialsOf(demand, ready, defs, repository);
    // ADR-0048 amendment 5: where the run can push, and every secret the machine holds that the person can grant for it
    const origin = await originUrl(source);
    const host = origin === undefined ? undefined : credentialHost(origin);
    const held = host === undefined ? [] : ready.secrets.filter((x) => x.present).map((x) => ({ name: x.name, ...(x.reach !== undefined ? { reach: x.reach } : {}) }));
    const push = origin === undefined ? undefined : { origin, ...(host !== undefined ? { host } : {}), secrets: held };
    // P17-1: what the person picked for this project's needs on this repository at its last start
    const picks = project === undefined ? [] : machine.picks(project, repo);
    const values = project === undefined ? [] : machine.values(project, repo);
    return { problems, ...(credentials.length > 0 ? { credentials } : {}), ...(repository !== undefined ? { repository } : {}), ...(push !== undefined ? { push } : {}), ...(picks.length > 0 ? { picks } : {}), ...(values.length > 0 ? { values } : {}) };
  };

  /** engine-api 1.11 (ADR-0056): what a dress plan reads, at a commit or branch of the repository as the person's folder holds it now. */
  const readRepo = async (q: RepoRead): Promise<Result<RepoReadAnswer>> => {
    const at = await fetched(q.repo);
    if (!at.ok) return at;
    const { clone } = at.value;
    try {
      const commit = await commitIn(clone, q.at);
      if (commit === undefined) return fail('not_found', `${q.repo} has no branch or commit "${q.at}".`);
      const r = await readAt(clone, commit, [...new Set([...DRESS_STATE_PATHS, ...q.paths])], DRESS_BASE_DIRS);
      const found = new Map(Object.entries(r.files));
      const locks = DRESS_STATE_PATHS.flatMap((path) => [...found].filter(([p]) => p === path).map(([, text]) => ({ path, text })));
      const files = Object.fromEntries(q.paths.flatMap((p) => [...found].filter(([f]) => f === p)));
      // each file under a base folder, named by the folder it is under and its path inside it
      const base = Object.entries(r.under).flatMap(([path, text]) => DRESS_BASE_DIRS.filter((dir) => path.startsWith(dir)).slice(0, 1).map((dir) => ({ dir, path: path.slice(dir.length), text })));
      return ok({ repo: q.repo, commit, snapshot: { locks, files, base, git: { isRepo: true, dirtyPaths: [] } } });
    } catch (e) {
      return fail('unavailable', `Could not read ${q.repo} at ${q.at}: ${said(e)}`);
    }
  };

  /**
   * Part 2b, Install harness: the installable harness as one commit of the
   * person's on its flowbench/install- branch of the engine's clone, mirrored into their repository.
   */
  const installRepo = async (q: RepoInstall): Promise<Result<RepoInstallAnswer>> => {
    if (fingerprint(q.dress.effects) !== q.dress.hash) return fail('invalid', `The harness sent is not the one its hash names (${q.dress.hash}). Plan the install again.`);
    const at = await fetched(q.repo);
    if (!at.ok) return at;
    const { source, clone } = at.value;
    try {
      if ((await commitIn(clone, q.at)) === undefined) return fail('not_found', `${q.repo} has no commit ${q.at}.`);
      const r = await installHarness(clone, source, { branch: q.branch, at: q.at, effects: q.dress.effects, message: q.message, author: q.author });
      return ok({ repo: q.repo, branch: q.branch, ...r });
    } catch (e) {
      if (e instanceof InstallMoved) return fail('conflict', e.message);
      if (e instanceof NoAuthor) return fail('refused', e.message);
      return fail('unavailable', `Could not install on ${q.repo}: ${said(e)}`);
    }
  };

  /** Where the engine keeps a run's harness (ADR-0056): by its hash, so it is laid again over any checkout or worktree the run makes. */
  const overlayFile = (hash: string): string => join(cfg.dataDir, 'overlays', `${hash.replace(/^sha256:/, '')}.json`);

  /** A run's RunStarted, the first line of its log; undefined before it is written. */
  const startedOf = async (runId: string): Promise<Extract<EngineEventBody, { type: 'RunStarted' }> | undefined> => {
    const first = checkEvent((await store.page(runId, 0, 1))[0]);
    return first.ok && first.value.type === 'RunStarted' ? first.value : undefined;
  };

  /** The harness a run laid down, as RunStarted names it; undefined for a run started before ADR-0048. */
  const overlayOf = async (runId: string): Promise<DressEffect[] | undefined> => {
    const dress = (await startedOf(runId))?.dress;
    if (dress === undefined) return undefined;
    const effects = JSON.parse(await readFile(overlayFile(dress.hash), 'utf8')) as DressEffect[];
    if (fingerprint(effects) !== dress.hash) throw new Error(`The harness kept for run ${runId} is not the one it started with (${dress.hash}).`);
    return effects;
  };

  /**
   * ADR-0048 (amended): the run's checkout from the engine's clone at its base, with its harness laid
   * over it and hidden from git, and the run's branch shown in the person's repository. Answers the
   * dress laid (none: an empty one), which RunStarted records.
   */
  const layRunDown = async (runId: string, start: Omit<StartRun, 'runId'>): Promise<Result<StartDress>> => {
    const at = await fetched(start.place.repo);
    if (!at.ok) return at;
    const { source, clone } = at.value;
    const dress = start.dress ?? { effects: [], hash: fingerprint([]) };
    const hash = fingerprint(dress.effects);
    if (hash !== dress.hash) return fail('invalid', `The start's dress says its hash is ${dress.hash}, and its effects hash to ${hash}. Plan the dress again.`);
    const branch = start.place.branch;
    // the run branch is the platform's: shown in the person's repository, so only under flowbench/, where no branch of theirs is
    if (!branch.startsWith('flowbench/')) return fail('invalid', `A run branch is under flowbench/; ${branch} is not.`);
    const c = start.continues;
    // a new run: its folder in the layout it records (ADR-0049 amendment 1)
    const dir = runDir(runId, RUN_LAYOUT);
    try {
      await keepWhole(overlayFile(hash), JSON.stringify(dress.effects));
      // a start cut short before its log was written left a folder and a branch: they go, and it is made again
      await removeRunPlace(clone, dir, [branch]);
      const place = await makeRunPlace(clone, dir, runId, { base: start.place.base, branch, layout: RUN_LAYOUT, overlay: dress.effects });
      // ADR-0059 amendment 1: the carried steps' run files, proven against the old run's log, before any step can read them
      if (c !== undefined) {
        const { from, files } = await carriedOf(c);
        layCarried(from, place.files, c.run, files);
      }
      await mirrorBranch(clone, source, branch);
      return ok(dress);
    } catch (e) {
      await removeRunPlace(clone, dir, [branch]).catch((r: unknown) => {
        d.report(`Run ${runId}: could not remove what a refused start left`, r);
      });
      return fail('refused', `The run could not start: ${said(e)}`);
    }
  };

  /** The workers of one run: its own folder is made (or found again) before its first effect, in the place the run is pinned to. */
  const workersFor = (runId: string): Workers => {
    let ready: Promise<Workers> | undefined;
    const get = (pin: RunPin, layout: RunLayout | undefined): Promise<Workers> =>
      (ready ??= (async () => {
        const source = repoOf(pin.repo);
        if (source === undefined) throw new Error(`This engine has no clone of the repository "${pin.repo}". ${ADD_IT}`);
        // ADR-0048: a run that laid a harness down was made from the engine's clone; one started before works in a worktree of the person's repository
        const overlay = await overlayOf(runId);
        const ours = overlay !== undefined;
        const clone = ours ? cloneIn(cfg.dataDir, pin.repo) : source;
        // ADR-0062: the clone's writes durable, and what the run stands on read, once per run per process; a failed check is asked again by the next effect
        if (ours && existsSync(clone)) {
          await keepDurable(clone);
          await storeHolds(clone, runPlaceIn(runDir(runId, layout), runId, pin.base, layout, overlay, pin.branch), pin.repo);
          d.info?.(`Run ${runId}: the engine's copy of ${pin.repo} holds what the run stands on.`);
        }
        const place = await makeRunPlace(clone, runDir(runId, layout), runId, { base: pin.base, branch: pin.branch, layout, overlay });
        // ADR-0048 amendment 5: the push credential the person granted, answered to this run's folder only
        const granted = (await startedOf(runId))?.push;
        if (granted !== undefined && ours) push.grant(runDir(runId, layout), granted);
        const mirror = ours ? () => mirrorBranch(clone, source, pin.branch, undefined, pin.base, place.checkout) : undefined;
        // the granted value is redacted from everything the run's workers say, as a tool server's is
        const held = (): ReadonlyMap<string, string> => {
          const v = granted === undefined ? undefined : d.machine.value(granted.secret);
          return granted === undefined || v === undefined ? new Map() : new Map([[granted.secret, v]]);
        };
        return guarded(nodeWorkers({ place, runner, tools: d.tools, ...(mirror !== undefined ? { mirror } : {}), ...(granted !== undefined ? { withheld: [granted.secret] } : {}) }), { turnDeadlineMs: cfg.turnDeadlineMs, effectDeadlineMs: cfg.effectDeadlineMs, secrets, calls, held });
      })());
    return {
      perform: async (e, ctx) => {
        let w: Workers;
        try {
          w = await get(ctx.pinned.place, ctx.pinned.layout);
        } catch (err) {
          // a place that could not be made is tried again by the next effect, never kept as a failure
          ready = undefined;
          throw err;
        }
        return w.perform(e, ctx);
      },
    };
  };

  /**
   * ES26 with ADR-0048: the run's folder, its branches in the engine's clone, and their copies in the
   * person's repository (the mirrors, and the branches of a run started before, which lived there).
   */
  const clear = async (runId: string, repo: string | undefined, branches: readonly string[]): Promise<{ files: boolean; branches: string[] }> => {
    const source = repo === undefined ? undefined : repoOf(repo);
    const clone = repo === undefined ? undefined : cloneIn(cfg.dataDir, repo);
    const ours = clone !== undefined && existsSync(clone) ? clone : undefined;
    if (ours === undefined && source === undefined && branches.length > 0) throw new Error(`This engine has no clone of the run's repository, so it cannot delete its branches (${branches.join(', ')}). Delete the run keeping its branches.`);
    const dir = runDir(runId, await layoutOf(runId));
    push.forget(dir);
    const gone = await removeRunPlace(ours ?? source, dir, ours !== undefined ? branches : []);
    const deleted = new Set(gone.branches);
    if (source !== undefined) {
      // a run started before ADR-0048 had its worktrees in the person's repository
      const old = await removeRunPlace(source, dir, []);
      for (const b of branches) if (await dropMirror(source, b)) deleted.add(b);
      return { files: gone.files || old.files, branches: [...deleted] };
    }
    return { files: gone.files, branches: [...deleted] };
  };

  /** A run's whole log, each line proven; a line that is not is an error naming the run. */
  const logOf = async (runId: string): Promise<EngineEvent[]> => {
    const out: EngineEvent[] = [];
    for (;;) {
      const page = await store.page(runId, out.at(-1)?.seq ?? 0, 1000);
      for (const line of page) {
        const e = checkEvent(line);
        if (!e.ok) throw new Error(`A line of run ${runId}'s log does not read: ${e.error.message}`);
        out.push(e.value);
      }
      if (page.length < 1000) return out;
    }
  };

  /** ADR-0059 amendment 1: the files a continued start carries from `c.run`, and that run's files folder. */
  const carriedOf = async (c: { run: string; carry: readonly string[] }): Promise<{ from: string; files: CarriedFile[] }> => {
    const events = await logOf(c.run);
    if (events.length === 0) throw new Error(`Run ${c.run} is not in this engine's store, so nothing of it can carry over.`);
    const layout = await layoutOf(c.run);
    return { from: runPlaceIn(runDir(c.run, layout), c.run, '', layout).files, files: carriedFiles(events, c.carry) };
  };
  const carryProblems = async (c: CheckContinues): Promise<string[]> => {
    try {
      const { from, files } = await carriedOf(c);
      return carriedProblems(from, c.run, files);
    } catch (e) {
      return [said(e)];
    }
  };

  /** The layout a run's folder was made in, as its RunStarted records it (ADR-0049). */
  const layoutOf = async (runId: string): Promise<RunLayout | undefined> => (await startedOf(runId))?.layout;

  const hub = new StreamHub((id, after, limit) => store.page(id, after, limit), d.report);
  const host = new RunHost({
    store,
    workers: workersFor,
    clock: d.clock,
    leaseMs: cfg.leaseMs,
    report: d.report,
    admission: machine.room,
    onEvents: (id, evs) => {
      hub.publish(id, evs);
    },
    clear,
    layDown: layRunDown,
    folderOf: runDir,
    ...(d.info !== undefined ? { info: d.info } : {}),
    onDeleted: (runId) => {
      hub.end(runId);
    },
    admit: async (start) => {
      // a run that continues another starts from that run's work, as the old run last recorded it
      const o = start.continues;
      if (o !== undefined && o.commit !== start.place.base) return fail('invalid', `A run that continues ${o.run} starts from its work: place.base must be ${o.commit}.`);
      const c = await startCheck(start.place.repo, start.plan, start.bindings, start.dress?.hooked, undefined, start.continues);
      // ADR-0048 amendment 5: a grant is for the origin as the engine reads it now, with a secret the machine holds
      const grant = start.push === undefined ? [] : grantProblems(start.push.secret, c.push, start.place.repo);
      const problems = [...c.problems, ...grant];
      if (problems.length > 0) return fail('refused', `${problems.join(' ')} Then start the run again.`);
      // P17-1: the person's picks are kept for this project and repository until they pick again
      machine.keepPicks(start.project, start.place.repo, start.bindings);
      const unkept = machine.keepValues(start.project, start.place.repo, start.params, secretNames(start.plan, start.secrets));
      if (unkept.length > 0) d.info?.(`Did not keep ${String(unkept.length)} setting${unkept.length === 1 ? '' : 's'} of ${start.project}'s start on ${start.place.repo} for the Run dialog, as ${unkept.length === 1 ? 'it is' : 'they are'} or name${unkept.length === 1 ? 's' : ''} a secret: ${unkept.join(', ')}.`);
      const pushTo = start.push !== undefined && c.push !== undefined ? { secret: start.push.secret, origin: c.push.origin } : undefined;
      return ok({ ...(c.repository !== undefined ? { repository: c.repository } : {}), ...(pushTo !== undefined ? { push: pushTo } : {}) });
    },
  });
  const idempotent = new Idempotent(commands, () => d.clock.ms());
  commands.forget(d.clock.ms() - KEY_DAYS * 24 * HOUR);
  await host.sweep();
  // P17-1: picks and settings given before the engine kept them, carried forward once from the runs that used them
  const seeded = await machine.seedPicks(() => store.starts());
  if (seeded.picks + seeded.values > 0) d.info?.(`Kept ${String(seeded.picks)} plugin pick${seeded.picks === 1 ? '' : 's'} and ${String(seeded.values)} repository setting${seeded.values === 1 ? '' : 's'} from earlier runs, so the Run dialog offers them again.`);

  // ADR-0046 §4: the machine is checked when the engine starts; screens and admit read it from here on
  machine.readiness({ fresh: true }).catch((e: unknown) => {
    // a check the engine's own stop ended is no news
    if (!machine.closed()) d.report('the first readiness check', e);
  });
  const agent = () => Promise.resolve({ target: harnessOf(cfg.agent), harnesses: [...machine.agents().keys()] });
  const server: Server = createServer(engineApi({ host, hub, idempotent, read: readRepo, install: installRepo, check: (c) => startCheck(c.repo, c.plan, c.bindings, c.hooked, c.project, c.continues), filesOf: async (runId) => {
      const layout = await layoutOf(runId);
      return runPlaceIn(runDir(runId, layout), runId, '', layout).files;
    }, agent, machine, token: d.token, probes: async () => [await d.runnerReady()], report: d.report, ...(d.build !== undefined ? { build: d.build } : {}), ...(d.pending !== undefined ? { pending: d.pending } : {}) }));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const url = urlOf(server.address());

  const tick = (f: () => Promise<void>, ms: number): (() => void) =>
    d.every(ms, () => {
      f().catch((e: unknown) => {
        d.report('A timer of the engine failed', e);
      });
    });
  const timers = [
    tick(() => host.renew(), Math.max(1, Math.floor(cfg.leaseMs / 3))),
    tick(() => host.sweep(), cfg.leaseMs),
    tick(() => {
      commands.forget(d.clock.ms() - KEY_DAYS * 24 * HOUR);
      return Promise.resolve();
    }, HOUR),
  ];

  let closing: Promise<void> | undefined;
  return {
    url,
    host,
    close: () =>
      (closing ??= (async () => {
        for (const stop of timers) stop();
        const stopped = new Promise<void>((resolve) => server.close(() => {
          resolve();
        }));
        hub.close();
        server.closeAllConnections();
        await stopped;
        await host.close();
        // its checks in flight end with it: an agent that does not answer must not keep the engine alive
        await machine.stop();
        await push.close();
        commands.close();
        store.close();
      })()),
  };
}

/**
 * What a run's plan and bindings ask of the machine (ADR-0046): the harness of every agent step
 * (the default agent's for a step that names none), and each bound server with the harnesses of
 * the steps that need it.
 */
export function runDemand(plan: RunPlanContract, bindings: ReadonlyArray<{ capability: string; servers: readonly string[] }>, defs: ServerDefs, defaultHarness: string): { demand: MachineDemand; undefinedServers: string[]; defs: Map<string, PlanServer> } {
  const agents = Object.values(plan.workflows).flatMap((w) => Object.values(w.steps)).flatMap((st) => (st.kind === 'agent' ? [st] : []));
  const harnessOfStep = (st: (typeof agents)[number]): string => st.harness ?? defaultHarness;
  const harnesses = [...new Set(agents.map(harnessOfStep))];
  const servers: Array<MachineDemand['servers'][number]> = [];
  const undefinedServers: string[] = [];
  const used = new Map<string, PlanServer>();
  // ADR-0047: a server is the plan's pinned definition, unless this machine overrides it by name
  const one = (server: string, usedBy: string, on: readonly string[]) => {
    const own = defs[server];
    const def = own !== undefined ? asPlanServer(own) : plan.servers?.[server];
    if (def === undefined) {
      undefinedServers.push(`${usedBy.charAt(0).toUpperCase()}${usedBy.slice(1)} is the tool server "${server}", and neither the workflow version nor this machine defines it. Publish the version again, or add "${server}" to FLOWBENCH_ENGINE_SERVERS.`);
      return;
    }
    used.set(server, def);
    const f = factsOfServer(server, def);
    servers.push({ server, usedBy, transport: f.transport, harnesses: [...on], secrets: f.secrets, ...(f.program !== undefined ? { program: f.program } : {}) });
  };
  for (const b of bindings) {
    const on = [...new Set(agents.filter((st) => (st.needs ?? []).some((n) => n.capability === b.capability)).map(harnessOfStep))];
    for (const server of b.servers) one(server, `the run's ${b.capability}`, on);
  }
  // each agent's own plugins, on the harnesses of the steps it runs
  const own = new Map<string, Set<string>>();
  for (const st of agents) for (const server of st.servers ?? []) own.set(server, (own.get(server) ?? new Set()).add(harnessOfStep(st)));
  for (const [server, on] of own) one(server, `a plugin of the run's agents`, [...on]);
  return { demand: { harnesses, servers }, undefinedServers, defs: used };
}

/**
 * ADR-0058 with ADR-0046: a step whose agent's hooks the version's harness declares, on a harness
 * that does not run hooks in an engine run here, would run with those hooks silently unrun. Each
 * such step is a reason not to start, in the words of compile rule T10. The build is never
 * re-judged; what this machine's harness enforces is checked for every run.
 */
export function unhooked(plan: RunPlanContract, hooked: readonly string[], harnesses: ReadonlyArray<{ harness: string; hooks?: HookEnforcement | undefined }>, defaultHarness: string): string[] {
  if (!hooked.length) return [];
  const declared = new Set(hooked);
  const out: string[] = [];
  for (const w of Object.values(plan.workflows))
    for (const st of Object.values(w.steps)) {
      if (st.kind !== 'agent' || !declared.has(st.agent)) continue;
      const h = st.harness ?? defaultHarness;
      if ((harnesses.find((x) => x.harness === h)?.hooks ?? hooksOn(h)) !== 'none') continue;
      out.push(`"${st.name}" runs agent "${st.agent}" on ${h}, which does not run hooks in an engine run, so the hooks this version gives "${st.agent}" would never run and the rules they keep would not hold. Publish the version again with "${st.agent}" on a harness that enforces hooks, or with those rules as permissions.`);
    }
  return out;
}

/** What a thrown value says. */
function said(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * ADR-0048 amendment 5: why a push grant cannot be taken: the repository has no origin (a push has
 * nowhere to go), git asks no credential for it (SSH, a local path), or the machine has no value
 * for the secret. Each says how to start without it.
 */
export function grantProblems(secret: string, push: StartCheckAnswer['push'], repo: string): string[] {
  if (push === undefined) return [`${repo} has no origin, so a push from the run has nowhere to go and there is nothing to grant ${secret} for. Start the run without a push credential, or add an origin to ${repo}.`];
  if (push.host === undefined) return [`git asks no credential for ${push.origin} (SSH or a local path), so ${secret} cannot be granted for it. Start the run without a push credential.`];
  if (!push.secrets.some((x) => x.name === secret)) return [`This machine has no value for ${secret}, the push credential granted. Set it in Settings › Runs, or grant another.`];
  return [];
}
