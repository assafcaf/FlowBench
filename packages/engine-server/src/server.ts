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
import { mkdir } from 'node:fs/promises';
import { checkEvent, fail, ok, planHarnesses, type EngineAgent, type HarnessSignIn, type Probe, type RunLayout, type RunPlace as RunPin } from '@flowbench/contracts';
import { agentsByHarness, bindingGaps, harnessOf } from '@flowbench/agent-acp';
import { repoFolder, urlOf } from '@flowbench/service-node';
import type { Workers } from '@flowbench/engine';
import { SqliteLogStore, makeRunPlace, nodeWorkers, removeRunPlace, runPlaceIn, type MachineTools, type TurnRunner } from '@flowbench/engine-node';
import { CommandStore, Idempotent, KEY_DAYS } from './commands.js';
import type { EngineConfig } from './config.js';
import { CallSecrets, guarded } from './guard.js';
import { RunHost, type Clock } from './host.js';
import { engineApi } from './http.js';
import { secretsIn } from './secrets.js';
import { StreamHub } from './stream.js';

/** How a repository becomes known to the engine. */
const ADD_IT = 'Add it from the Run dialog, put it in the repositories folder (FLOWBENCH_ENGINE_REPOS_ROOT), or name it in FLOWBENCH_ENGINE_REPOS.';

export interface EngineDeps {
  /** Runs agent turns. It reads the secret values of its call from `calls`. */
  runner: (calls: CallSecrets) => TurnRunner;
  /** Whether the runner can start an agent now (the `runner` readiness check). */
  runnerReady: () => Promise<Probe>;
  /** Whether each harness's agent is signed in, as it says itself (ES28, engine-api/1.6), started in the empty folder `cwd`. Left out: not asked. */
  signIn?: (cwd: string) => Promise<HarnessSignIn[]>;
  /** The service token the Gateway presents, already read from its file. */
  token: string;
  tools: MachineTools;
  clock: Clock;
  /** Runs `f` every `ms` until the returned stop is called: `setInterval` in `main.ts`, by hand in tests (R7, R8). */
  every: Every;
  /** Whether file permission bits protect secrets here (not on Windows). */
  posix: boolean;
  report: (what: string, error: unknown) => void;
  /** The engine's environment, which the tool servers' `${NAME}`s are filled from (the runner's own). */
  env: Readonly<Record<string, string | undefined>>;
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
/** ES28: an answer where every agent is signed in is kept this long; any other is asked again next time, so a sign-in shows at once. */
export const SIGNED_IN_KEEP_MS = 5 * 60 * 1000;

export async function startEngine(cfg: EngineConfig, d: EngineDeps): Promise<RunningEngine> {
  // a run's own folder (ADR-0022): its files, its checkout and its worktrees
  const runDir = (runId: string): string => join(cfg.dataDir, 'runs', runId);
  // ADR-0044: a repository by name, from FLOWBENCH_ENGINE_REPOS or the repositories folder, read when asked (one added since this engine started is found)
  const repoOf = (name: string): string | undefined => repoFolder(cfg.repos, cfg.reposRoot, name);
  // every harness this engine runs an agent for (ADR-0043), the default agent's first
  const harnesses = [...agentsByHarness(cfg.agent, cfg.agents).keys()];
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
        const place = await makeRunPlace(clone, runDir(runId), runId, { base: pin.base, branch: pin.branch, layout });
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
    clear: (runId, repo, branches) => removeRunPlace(repo === undefined ? undefined : repoOf(repo), runDir(runId), branches),
    onDeleted: (runId) => {
      hub.end(runId);
    },
    admit: (start) => {
      if (repoOf(start.place.repo) === undefined) return fail('refused', `This engine has no clone of the repository "${start.place.repo}". ${ADD_IT} Then start the run again.`);
      // ADR-0037: every server the run binds is one this engine can start now, or nothing starts
      const gaps = bindingGaps(cfg.servers, start.bindings, d.env);
      if (gaps.length > 0) return fail('refused', `${gaps.join(' ')} Then start the run again.`);
      // ADR-0043: every harness the plan names has an agent here, or nothing starts
      const missing = planHarnesses(start.plan).filter((h) => !harnesses.includes(h));
      return missing.length === 0 ? ok(undefined) : fail('refused', `This run's workflow runs agents on ${missing.map((h) => `"${h}"`).join(', ')}, and this engine runs none for ${missing.length > 1 ? 'them' : 'it'} (it runs ${harnesses.map((h) => `"${h}"`).join(', ')}). Add ${missing.length > 1 ? 'them' : 'it'} to FLOWBENCH_ENGINE_AGENTS, then start the run again.`);
    },
  });
  const idempotent = new Idempotent(commands, () => d.clock.ms());
  commands.forget(d.clock.ms() - KEY_DAYS * 24 * HOUR);
  await host.sweep();

  const agent = engineAgent({ target: harnessOf(cfg.agent), harnesses }, d.signIn === undefined ? undefined : signInFolder(join(cfg.dataDir, 'sign-in'), d.signIn), () => d.clock.ms());
  const server: Server = createServer(engineApi({ host, hub, idempotent, filesOf: async (runId) => runPlaceIn(runDir(runId), runId, '', await layoutOf(runId)).files, agent, token: d.token, probes: async () => [await d.runnerReady()], report: d.report }));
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

/** The sign-in check, started in its own empty folder (made when first asked). */
function signInFolder(cwd: string, check: (cwd: string) => Promise<HarnessSignIn[]>): () => Promise<HarnessSignIn[]> {
  return async () => {
    await mkdir(cwd, { recursive: true });
    return check(cwd);
  };
}

/**
 * `GET /v1/agent` (ES28): the engine's agents from its configuration, plus whether each is signed
 * in when the engine can ask. Asks running at once share one check; an all-signed-in answer is
 * kept `SIGNED_IN_KEEP_MS`, any other is asked afresh.
 */
export function engineAgent(base: EngineAgent, signIn: (() => Promise<HarnessSignIn[]>) | undefined, now: () => number): () => Promise<EngineAgent> {
  if (signIn === undefined) return () => Promise.resolve(base);
  let kept: { at: number; value: HarnessSignIn[] } | undefined;
  let asking: Promise<HarnessSignIn[]> | undefined;
  return async () => {
    if (kept !== undefined && now() - kept.at < SIGNED_IN_KEEP_MS) return { ...base, signIn: kept.value };
    asking ??= signIn().finally(() => {
      asking = undefined;
    });
    const value = await asking;
    kept = value.every((s) => s.state === 'signed-in') ? { at: now(), value } : undefined;
    return { ...base, signIn: value };
  };
}
