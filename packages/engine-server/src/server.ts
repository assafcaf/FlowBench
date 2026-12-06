/**
 * The engine process, put together (docs/engine-service-spec.md §1): its stores in its own data
 * folder, the runs it leases, its workers, its HTTP API and stream, its timers. `main.ts` calls
 * this with the real machine; tests call it with stand-ins for the agent runner and the clock.
 *
 * Order at start (ES2): stores open, unfinished runs are leased and opened, and only then does it
 * listen. Order at shutdown (ES3): stop listening, end streams, close runs, give back leases,
 * close stores.
 */
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { checkEvent, factsOfServer, fail, machineGaps, ok, type MachineDemand, type Probe, type RunLayout, type RunPlace as RunPin, type RunPlanContract } from '@flowbench/contracts';
import { factsOf, harnessOf, type ServerDefs } from '@flowbench/agent-acp';
import { repoFolder, urlOf } from '@flowbench/service-node';
import type { Workers } from '@flowbench/engine';
import { SqliteLogStore, makeRunPlace, nodeWorkers, removeRunPlace, runFolder, runPlaceIn, type MachineTools, type TurnRunner } from '@flowbench/engine-node';
import { CommandStore, Idempotent, KEY_DAYS } from './commands.js';
import type { EngineConfig } from './config.js';
import { CallSecrets, guarded } from './guard.js';
import { RunHost, type Clock } from './host.js';
import type { Machine } from './machine.js';
import { engineApi } from './http.js';
import { secretsIn } from './secrets.js';
import { StreamHub } from './stream.js';

/** How a repository becomes known to the engine. */
const ADD_IT = 'Add it from the Run dialog, put it in the repositories folder (FLOWBENCH_ENGINE_REPOS_ROOT), or name it in FLOWBENCH_ENGINE_REPOS.';

export interface EngineDeps {
  /** The commit this process's image was built from (`FLOWBENCH_COMMIT`), named in `/readyz`. */
  build?: string;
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

export async function startEngine(cfg: EngineConfig, d: EngineDeps): Promise<RunningEngine> {
  // a run's own folder (ADR-0022): its files, its checkout and its worktrees
  const runDir = (runId: string, layout: RunLayout | undefined): string => runFolder(cfg.dataDir, runId, layout);
  // ADR-0044: a repository by name, from FLOWBENCH_ENGINE_REPOS or the repositories folder, read when asked (one added since this engine started is found)
  const repoOf = (name: string): string | undefined => repoFolder(cfg.repos, cfg.reposRoot, name);
  const machine = d.machine;
  const store = new SqliteLogStore(join(cfg.dataDir, 'engine.db'), { owner: cfg.instance });
  const commands = new CommandStore(join(cfg.dataDir, 'commands.db'));
  const calls = new CallSecrets();
  const runner = d.runner(calls);
  const secrets = secretsIn(cfg.secretsDir, d.posix);

  /** The workers of one run: its own folder is made (or found again) before its first effect, in the place the run is pinned to. */
  const workersFor = (runId: string): Workers => {
    let ready: Promise<Workers> | undefined;
    const get = (pin: RunPin, layout: RunLayout | undefined): Promise<Workers> =>
      (ready ??= (async () => {
        const clone = repoOf(pin.repo);
        if (clone === undefined) throw new Error(`This engine has no clone of the repository "${pin.repo}". ${ADD_IT}`);
        const place = await makeRunPlace(clone, runDir(runId, layout), runId, { base: pin.base, branch: pin.branch, layout });
        return guarded(nodeWorkers({ place, runner, tools: d.tools }), { turnDeadlineMs: cfg.turnDeadlineMs, effectDeadlineMs: cfg.effectDeadlineMs, secrets, calls });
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

  /** The layout a run's folder was made in, as its RunStarted records it (ADR-0049). */
  const layoutOf = async (runId: string): Promise<RunLayout | undefined> => {
    const first = checkEvent((await store.page(runId, 0, 1))[0]);
    return first.ok && first.value.type === 'RunStarted' ? first.value.layout : undefined;
  };

  const hub = new StreamHub((id, after, limit) => store.page(id, after, limit), d.report);
  const host = new RunHost({
    store,
    workers: workersFor,
    clock: d.clock,
    leaseMs: cfg.leaseMs,
    report: d.report,
    onEvents: (id, evs) => {
      hub.publish(id, evs);
    },
    clear: async (runId, repo, branches) => removeRunPlace(repo === undefined ? undefined : repoOf(repo), runDir(runId, await layoutOf(runId)), branches),
    folderOf: runDir,
    ...(d.info !== undefined ? { info: d.info } : {}),
    onDeleted: (runId) => {
      hub.end(runId);
    },
    admit: async (start) => {
      if (repoOf(start.place.repo) === undefined) return fail('refused', `This engine has no clone of the repository "${start.place.repo}". ${ADD_IT} Then start the run again.`);
      // ADR-0046: the machine checked now for what this run asks, by the one function every screen uses
      const { demand, undefinedServers } = runDemand(start.plan, start.bindings, cfg.servers, harnessOf(cfg.agent));
      const ready = await machine.readiness({ harnesses: [...demand.harnesses], secrets: demand.servers.flatMap((x) => [...x.secrets]), programs: demand.servers.flatMap((x) => (x.program === undefined ? [] : [x.program])) });
      const errors = [...undefinedServers, ...machineGaps(demand, ready).filter((g) => g.level === 'error').map((g) => g.message)];
      return errors.length === 0 ? ok(undefined) : fail('refused', `${errors.join(' ')} Then start the run again.`);
    },
  });
  const idempotent = new Idempotent(commands, () => d.clock.ms());
  commands.forget(d.clock.ms() - KEY_DAYS * 24 * HOUR);
  await host.sweep();

  // ADR-0046 §4: the machine is checked when the engine starts; screens and admit read it from here on
  machine.readiness({ fresh: true }).catch((e: unknown) => {
    d.report('the first readiness check', e);
  });
  const agent = () => Promise.resolve({ target: harnessOf(cfg.agent), harnesses: [...machine.agents().keys()] });
  const server: Server = createServer(engineApi({ host, hub, idempotent, filesOf: async (runId) => {
      const layout = await layoutOf(runId);
      return runPlaceIn(runDir(runId, layout), runId, '', layout).files;
    }, agent, machine, token: d.token, probes: async () => [await d.runnerReady()], report: d.report, ...(d.build !== undefined ? { build: d.build } : {}) }));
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
export function runDemand(plan: RunPlanContract, bindings: ReadonlyArray<{ capability: string; servers: readonly string[] }>, defs: ServerDefs, defaultHarness: string): { demand: MachineDemand; undefinedServers: string[] } {
  const agents = Object.values(plan.workflows).flatMap((w) => Object.values(w.steps)).flatMap((st) => (st.kind === 'agent' ? [st] : []));
  const harnessOfStep = (st: (typeof agents)[number]): string => st.harness ?? defaultHarness;
  const harnesses = [...new Set(agents.map(harnessOfStep))];
  const servers: Array<MachineDemand['servers'][number]> = [];
  const undefinedServers: string[] = [];
  // ADR-0047: a server is the plan's pinned definition, unless this machine overrides it by name
  const one = (server: string, usedBy: string, on: readonly string[]) => {
    const own = defs[server];
    const pinned = plan.servers?.[server];
    const f = own !== undefined ? factsOf(server, own) : pinned !== undefined ? factsOfServer(server, pinned) : undefined;
    if (f === undefined) {
      undefinedServers.push(`${usedBy.charAt(0).toUpperCase()}${usedBy.slice(1)} is the tool server "${server}", and neither the workflow version nor this machine defines it. Publish the version again, or add "${server}" to FLOWBENCH_ENGINE_SERVERS.`);
      return;
    }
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
  return { demand: { harnesses, servers }, undefinedServers };
}
