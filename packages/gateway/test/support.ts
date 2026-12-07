/**
 * What the Gateway tests share: a real engine process's server (engine-server) on a real git clone,
 * a Registry stand-in that answers `version.plan` from a table, a clock moved by hand, and a
 * Gateway started in front of them with two people who may sign in.
 */
import { execFileSync } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { urlOf } from '@flowbench/service-node';
import { join } from 'node:path';
import { CONTRACT_HEADER, GATEWAY_CONTRACT, IDEMPOTENCY_HEADER, MyRun, fail, ok, type PlanAgent, type PlanStep, type Readiness, type RequestEnvelope, type Result, type RunPlanContract } from '@flowbench/contracts';
import { Machine, SetupStore, ToolChecks, startEngine, type EngineConfig, type EngineDeps, type RunningEngine } from '@flowbench/engine-server';
import { afterEach, expect } from 'vitest';
import { startGateway, type CompilerPort, type GatewayConfig, type LibraryPort, type RegistryPort, type RunnableVersion, type RunningGateway } from '../src/index.js';

export const tmp = (prefix = 'fb-gw-'): string => mkdtempSync(join(tmpdir(), prefix));
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

export const ENGINE_TOKEN = 'the-engine-service-token-of-thirty-two-chars';
export const TOKENS = { assaf: 'access-token-of-assaf-0123456789abcdef', dana: 'access-token-of-dana-0123456789abcdefgh' } as const;

/** A clone with one commit on main; its base. */
export function clone(): { dir: string; base: string } {
  const dir = tmp('fb-gw-clone-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return { dir, base: git(dir, 'rev-parse', 'HEAD').trim() };
}

const agent = (id: string): PlanAgent => ({ id, key: `main.${id}`, name: id, kind: 'agent', agent: `a-${id}`, me: id, canAsk: false, worktree: false, commit: false, brief: { text: `Do ${id}.`, outputs: [`${id}.md`], checks: [], params: [] }, talksTo: [] });

export function plan(steps: readonly PlanStep[] = [agent('write')]): RunPlanContract {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Main', stages: [['start'], ...steps.map((s) => [s.id]), ['end']], steps: all, isRoot: true } }, entries: [] };
}

/** A version of project `p1` that runs. */
export const V1: RunnableVersion = { project: 'p1', version: 1, hash: `sha256:${'1'.repeat(64)}`, harness: `sha256:${'0'.repeat(64)}`, root: 'main', plan: plan() };

/**
 * A Registry stand-in: `version.plan` from a table (a version it lacks is refused as the Registry
 * refuses it); any other request is answered by `answer`, which a test sets. Every request it is
 * handed is kept, to see what the Gateway sent.
 */
export class TableRegistry implements RegistryPort {
  requests: RequestEnvelope[] = [];
  readiness: Result<Readiness> = ok({ service: 'registry', version: '0.1.0', ready: true, checks: [{ name: 'store', ok: true }] });
  answer: (r: RequestEnvelope) => Result<unknown> = (r) => fail('invalid', `The stand-in has no answer for ${r.type}.`);
  constructor(readonly table: RunnableVersion[] = [V1]) {}
  /** The (project, version) pairs asked for a plan. */
  get asked(): Array<[string, number]> {
    return this.requests.filter((r) => r.type === 'version.plan').map((r) => [(r.body as PlanAsk).project, (r.body as PlanAsk).version]);
  }
  handle(r: RequestEnvelope): Promise<Result<unknown>> {
    this.requests.push(r);
    if (r.type !== 'version.plan') return Promise.resolve(this.answer(r));
    const b = r.body as PlanAsk;
    const v = this.table.find((x) => x.project === b.project && x.version === b.version);
    return Promise.resolve(v === undefined ? fail('not_found', `Project ${b.project} has no version ${String(b.version)}.`) : ok(v));
  }
  ready(): Promise<Result<Readiness>> {
    return Promise.resolve(this.readiness);
  }
}

interface PlanAsk {
  project: string;
  version: number;
}

/** The engine's agent runner, as engine-server takes it. */
type TurnRunner = ReturnType<EngineDeps['runner']>;
type TurnCall = Parameters<TurnRunner>[0];
type TurnEnd = Awaited<ReturnType<TurnRunner>>;

/** A clock tests move by hand. */
export class TestClock {
  t = Date.UTC(2026, 11, 2, 10);
}

/** Errors a service reported; each test ends with none unless it takes them. */
export const reported: Array<{ what: string; error: unknown }> = [];
afterEach(() => {
  expect(reported.splice(0)).toEqual([]);
});

/** A runner that writes each output it is asked for, or waits for its turn to be stopped when `hold` is set. */
export function runner(o: { hold?: boolean; calls?: TurnCall[] } = {}): TurnRunner {
  let n = 0;
  return (c: TurnCall): Promise<TurnEnd> => {
    o.calls?.push(c);
    if (o.hold === true) {
      return new Promise((_, reject) => {
        c.ctx.signal.addEventListener('abort', () => {
          reject(new Error('Stopped.'));
        });
      });
    }
    writeFileSync(join(c.cwd, `${c.step}.md`), `${c.step}, write ${String((n += 1))}\n`);
    return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' });
  };
}

export interface World {
  engine: RunningEngine;
  gw: RunningGateway;
  registry: TableRegistry;
  /** The engine's data folder (a run's own folder is named by its summary, ADR-0049). */
  engineData: string;
  /** The Gateway's data folder (its database). */
  gwData: string;
  clock: TestClock;
  base: string;
  /** Sign `person` in; their session. */
  signIn(person: keyof typeof TOKENS): Promise<string>;
  /** A request to the Gateway with its contract header, as the session (if any). */
  call(path: string, init?: { method?: string; session?: string; key?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; body: unknown }>;
  close(): Promise<void>;
}

let keys = 0;
/** A fresh idempotency key. */
export const newKey = (): string => `key-${String((keys += 1))}`;

/** Where the engine keeps a run on its disk, as the run's summary names it (ADR-0049: the folder's name does not say which run it is). */
export async function folderOf(w: World, session: string, runId: string): Promise<string> {
  const got = MyRun.parse((await w.call(`/v1/runs/${runId}`, { session })).body);
  const folder = got.engine?.folder;
  if (folder === undefined) throw new Error(`The engine names no folder for run ${runId}.`);
  return folder;
}

/**
 * What a stand-in in front of the engine does with one request: answer it itself (a status and a
 * JSON body), drop the connection, or pass it on (undefined).
 */
export type EngineFront = (method: string, path: string) => { status: number; body: unknown } | 'drop' | undefined;

/** A server in front of the engine: each request goes to `front` first, then on to the engine as it came. */
async function frontOf(engineUrl: string, front: EngineFront): Promise<{ url: string; close: () => Promise<void> }> {
  const body = async (req: IncomingMessage): Promise<string> => {
    const parts: Buffer[] = [];
    for await (const part of req) if (Buffer.isBuffer(part)) parts.push(part);
    return Buffer.concat(parts).toString('utf8');
  };
  const server = createServer((req, res) => {
    const method = req.method ?? 'GET';
    const own = front(method, new URL(req.url ?? '/', 'http://front').pathname);
    if (own === 'drop') {
      req.socket.destroy();
      return;
    }
    if (own !== undefined) {
      res.writeHead(own.status, { 'content-type': 'application/json' }).end(JSON.stringify(own.body));
      return;
    }
    void body(req).then(async (text) => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && k !== 'host' && k !== 'content-length') headers[k] = v;
      const r = await fetch(`${engineUrl}${req.url ?? '/'}`, { method, headers, ...(method === 'GET' || method === 'HEAD' ? {} : { body: text }) });
      const out: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        if (k !== 'content-length' && k !== 'transfer-encoding' && k !== 'connection') out[k] = v;
      });
      res.writeHead(r.status, out).end(await r.text());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: urlOf(server.address()),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

export async function world(o: { hold?: boolean; registry?: TableRegistry; library?: LibraryPort; compiler?: CompilerPort; repo?: { dir: string; base: string }; gateway?: Partial<GatewayConfig>; timers?: Array<() => void>; assistantToken?: string; launcherKey?: string; engineFront?: EngineFront; pending?: () => string | undefined; picks?: Array<{ project: string; repo: string; picks: Array<{ capability: string; plugin: string }>; values?: Array<{ name: string; value: string }> }>; signInFetch?: SignInFetch } = {}): Promise<World> {
  const c = o.repo ?? clone();
  const data = tmp();
  const engineCfg: EngineConfig = {
    dataDir: join(data, 'engine'),
    host: '127.0.0.1',
    port: 0,
    tokenFile: join(data, 'token'),
    secretsDir: join(data, 'secrets'),
    repos: { demo: c.dir },
    reposRoot: undefined,
    leaseMs: 30_000,
    turnDeadlineMs: 60_000,
    effectDeadlineMs: 60_000,
    shutdownMs: 10_000,
    bash: process.env['FLOWBENCH_BASH'] ?? 'bash',
    python: undefined,
    instance: 'engine-A',
    agent: { command: 'agent', args: [], env: {} },
    agents: {},
    servers: {},
    memoryFloorMb: 1024,
  };
  const engine = await startEngine(
    engineCfg,
    {
      runner: () => runner({ hold: o.hold === true }),
      runnerReady: () => Promise.resolve({ name: 'runner', ok: true }),
      token: ENGINE_TOKEN,
      tools: { platform: process.platform, bash: process.env['FLOWBENCH_BASH'] ?? 'bash', python: null },
      clock: { ms: () => Date.UTC(2026, 11, 2, 10), iso: () => new Date(Date.UTC(2026, 11, 2, 10)).toISOString() },
      every: () => () => undefined,
      posix: process.platform !== 'win32',
      report: (what, error) => reported.push({ what, error }),
      machine: new Machine({
        agent: engineCfg.agent,
        agents: engineCfg.agents,
        env: {},
        store: setupWith(o.picks ?? []),
        servers: [],
        tools: new ToolChecks({ check: () => Promise.resolve({ state: 'reachable', tools: 1 }), now: () => 0, cwd: join(data, 'engine', 'readiness'), env: {} }),
        probe: (harness, cmd) => Promise.resolve({ harness, command: cmd.command, found: true, started: true, transports: { http: true, sse: true }, authMethods: [], signIn: 'signed-in', signInBy: 'agent' }),
        programFound: () => Promise.resolve(true),
        cwd: join(data, 'engine', 'readiness'),
        now: () => new Date(Date.UTC(2026, 11, 2, 10)).toISOString(),
        // ADR-0061: a big machine with memory to spare, so no test waits on the CI runner's size
        size: () => ({ cores: 64, memoryMb: 256 * 1024 }),
        available: () => 128 * 1024,
        // ADR-0057: a sign-in reaches no real provider from a test
        fetchFn: o.signInFetch ?? (() => Promise.reject(new Error('no network in tests'))),
      }),
    },
  );
  const registry = o.registry ?? new TableRegistry();
  const clock = new TestClock();
  const front = o.engineFront !== undefined ? await frontOf(engine.url, o.engineFront) : undefined;
  let ids = 0;
  const gw = await startGateway(
    { dataDir: join(data, 'gateway'), host: '127.0.0.1', port: 0, engineUrl: front?.url ?? engine.url, engineTokenFile: join(data, 'token'), sessionMs: 60 * 60 * 1000, shutdownMs: 10_000, ...o.gateway },
    {
      engineToken: ENGINE_TOKEN,
      ...(o.assistantToken !== undefined ? { assistantToken: o.assistantToken } : {}),
      ...(o.launcherKey !== undefined ? { launcherKey: o.launcherKey } : {}),
      ...(o.pending !== undefined ? { pending: o.pending } : {}),
      registry,
      ...(o.library ? { library: o.library } : {}),
      ...(o.compiler ? { compiler: o.compiler } : {}),
      now: () => clock.t,
      secret: () => `secret-${String((ids += 1))}-${'s'.repeat(40)}`,
      uuid: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
      every: (_ms, f) => {
        o.timers?.push(f);
        return () => undefined;
      },
      report: (what, error) => reported.push({ what, error }),
    },
  );
  for (const [person, token] of Object.entries(TOKENS)) gw.store.issue(person, token, clock.t);
  const call: World['call'] = async (path, init = {}) => {
    const headers: Record<string, string> = { [CONTRACT_HEADER]: GATEWAY_CONTRACT, ...init.headers };
    if (init.session !== undefined) headers['authorization'] = `Bearer ${init.session}`;
    if (init.key !== undefined) headers[IDEMPOTENCY_HEADER] = init.key;
    const r = await fetch(`${gw.url}${path}`, { method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
    const text = await r.text();
    return { status: r.status, body: text === '' ? undefined : (JSON.parse(text) as unknown) };
  };
  return {
    engine,
    gw,
    registry,
    engineData: join(data, 'engine'),
    gwData: o.gateway?.dataDir ?? join(data, 'gateway'),
    clock,
    base: c.base,
    async signIn(person) {
      const r = await call('/v1/sign-in', { method: 'POST', body: { token: TOKENS[person] } });
      expect(r.status).toBe(200);
      return (r.body as { session: string }).session;
    },
    call,
    async close() {
      await gw.close();
      await front?.close();
      await engine.close();
    },
  };
}

export type SignInFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * A provider for a remote server's sign-in (ADR-0057), answered in memory: its authorization server
 * sits at the server's own origin (no resource metadata), lets a client register, and gives
 * `access-1` for the code `good-code`.
 */
export function oauthProvider(origin = 'https://mcp.tracker.example'): SignInFetch {
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return (input, init) => {
    const u = new URL(String(input));
    if (u.origin !== origin) return Promise.resolve(new Response('not here', { status: 404 }));
    if (u.pathname.startsWith('/.well-known/oauth-authorization-server'))
      return Promise.resolve(json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }));
    const sent = init?.body;
    const body = sent instanceof URLSearchParams ? sent.toString() : typeof sent === 'string' ? sent : '';
    if (u.pathname === '/register') return Promise.resolve(json({ ...(JSON.parse(body) as object), client_id: 'client-1', token_endpoint_auth_method: 'none' }, 201));
    if (u.pathname === '/token') return Promise.resolve(new URLSearchParams(body).get('code') === 'good-code' ? json({ access_token: 'access-1', token_type: 'Bearer', expires_in: 3600 }) : json({ error: 'invalid_grant' }, 400));
    return Promise.resolve(new Response('not here', { status: 404 }));
  };
}

/** A start request for V1 on the clone. */
export const startOf = (base: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ project: 'p1', version: 1, place: { repo: 'demo', base, branch: `flowbench/${newKey()}` }, ...extra });

/** Wait until the engine has settled the run (R8: on its own signal). */
export async function settled(w: World, runId: string): Promise<void> {
  const run = w.engine.host.get(runId);
  if (run === undefined) throw new Error(`run ${runId} is not open in the engine`);
  await run.settled();
}

/** An engine's setup store holding `picks` and setting values (P17-1). */
function setupWith(picks: ReadonlyArray<{ project: string; repo: string; picks: Array<{ capability: string; plugin: string }>; values?: Array<{ name: string; value: string }> }>): SetupStore {
  const store = new SetupStore(':memory:', false);
  for (const p of picks) {
    store.putPicks(p.project, p.repo, p.picks);
    store.putValues(p.project, p.repo, p.values ?? []);
  }
  return store;
}
