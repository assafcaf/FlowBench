/**
 * What the engine service tests share: a real git clone to run in, a plan built from the
 * contract's own types, a clock tests move by hand, an agent runner that writes the step's
 * outputs, and an engine started on a free port with all of it.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENGINE_API_CONTRACT, RUN_LAYOUT, type Build, type CommandRequest, type EngineCommandType, type PlanAgent, type PlanStep, type Probe, type RunPlanContract, type StartRunInput } from '@flowbench/contracts';
import type { Workers } from '@flowbench/engine';
import { runFolder, type TurnCall, type TurnEnd, type TurnRunner } from '@flowbench/engine-node';
import { serverFacts, ToolChecks, type CheckServer } from '@flowbench/agent-acp';
import { afterEach, expect } from 'vitest';
import { Machine, SetupStore, startEngine, type CallSecrets, type EngineConfig, type MachineOptions, type RunningEngine } from '../src/index.js';

export const tmp = (prefix = 'fb-srv-'): string => mkdtempSync(join(tmpdir(), prefix));
export const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

export const TOKEN = 'a-service-token-of-thirty-two-chars-or-more';

/** A clone with one commit on main; its base. */
export function clone(at?: string): { dir: string; base: string } {
  const dir = at ?? tmp('fb-clone-');
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 't');
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  return { dir, base: sh(dir, 'rev-parse', 'HEAD').trim() };
}

export const agent = (id: string, extra: Partial<PlanAgent> = {}): PlanAgent => ({
  id,
  key: `main.${id}`,
  name: id,
  kind: 'agent',
  agent: `a-${id}`,
  me: id,
  canAsk: false,
  worktree: false,
  commit: false,
  brief: { text: `Do ${id}.`, outputs: [`${id}.md`], checks: [], params: [] },
  talksTo: [],
  ...extra,
});

/** A one-workflow plan: start, the steps one stage each, end. */
export function plan(steps: readonly PlanStep[]): RunPlanContract {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Main', stages: [['start'], ...steps.map((s) => [s.id]), ['end']], steps: all, isRoot: true } }, entries: [] };
}

/** A start body for `base` of the repository known as `demo`. */
export function startBody(base: string, steps: readonly PlanStep[] = [agent('write')], extra: Partial<StartRunInput> = {}): Omit<StartRunInput, 'runId'> {
  return {
    plan: plan(steps),
    project: 'p1',
    versionHash: `sha256:${'1'.repeat(64)}`,
    harness: `sha256:${'0'.repeat(64)}`,
    place: { repo: 'demo', base, branch: 'flowbench/run' },
    workflow: 'main',
    ...extra,
  };
}

let n = 0;
/** A command in its envelope; the key is fresh unless given. */
export function command(type: EngineCommandType, runId: string, body: unknown, key = `k${String((n += 1))}`): CommandRequest {
  return { id: `req-${String(n)}`, type, v: 1, at: '2026-12-02T10:00:00.000Z', by: { client: 'test', person: 'assaf' }, idempotencyKey: key, runId, body };
}

/** A clock tests move by hand. */
export class TestClock {
  t = Date.UTC(2026, 11, 2, 10);
  ms(): number {
    return this.t;
  }
  iso(): string {
    return new Date(this.t).toISOString();
  }
}

/** Errors the engine reported; each test ends with none unless it takes them. */
export const reported: Array<{ what: string; error: unknown }> = [];
afterEach(() => {
  const got = reported.splice(0);
  expect(got).toEqual([]);
});

/** What the engine logged as information (`info`), in order; a test takes the lines it reads. */
export const infos: string[] = [];
afterEach(() => {
  infos.splice(0);
});

/** Writes across every runner of a test file, so no two turns write the same content. */
let written = 0;

/** An agent runner that writes each output it is asked for (new content each time), and remembers each call. */
export function writingRunner(calls: TurnCall[] = [], answer: (c: TurnCall) => Promise<TurnEnd> = () => Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' })): TurnRunner & { calls: TurnCall[] } {
  const r = async (c: TurnCall): Promise<TurnEnd> => {
    calls.push(c);
    const id = c.step;
    writeFileSync(join(c.cwd, `${id}.md`), `${id}, write ${String((written += 1))}\n`);
    return answer(c);
  };
  return Object.assign(r, { calls });
}

export interface TestEngine extends RunningEngine {
  cfg: EngineConfig;
  clock: TestClock;
  clone: { dir: string; base: string };
  secrets: CallSecrets | undefined;
  /** The engine's timers, run by hand: `fire(ms)` runs each timer of that period once. */
  timers: Array<{ ms: number; f: () => void; stopped: boolean }>;
  fire(ms: number): void;
  /** POST a command; the HTTP status and the JSON answer. */
  send(c: CommandRequest, headers?: Record<string, string>): Promise<{ status: number; body: unknown }>;
  get(path: string, headers?: Record<string, string>): Promise<{ status: number; body: unknown }>;
  del(path: string): Promise<{ status: number; body: unknown }>;
  post(path: string, body: unknown): Promise<{ status: number; body: unknown }>;
  put(path: string, body: unknown): Promise<{ status: number; body: unknown }>;
}

export function config(dataDir: string, repos: Record<string, string>, extra: Partial<EngineConfig> = {}): EngineConfig {
  return {
    dataDir,
    host: '127.0.0.1',
    port: 0,
    tokenFile: join(dataDir, 'token'),
    secretsDir: join(dataDir, 'secrets'),
    repos,
    reposRoot: undefined,
    leaseMs: 30_000,
    turnDeadlineMs: 60_000,
    effectDeadlineMs: 60_000,
    shutdownMs: 10_000,
    bash: process.env['FLOWBENCH_BASH'] ?? 'bash',
    python: undefined,
    instance: 'engine-A',
    agent: { command: 'my-agent', args: [], env: {} },
    agents: {},
    servers: {},
    memoryFloorMb: 1024,
    ...extra,
  };
}

/** A probe that finds every agent started, signed in and taking every transport. */
export const readyProbe: MachineOptions['probe'] = (harness, cmd) => Promise.resolve({ harness, command: cmd.command, found: true, started: true, transports: { http: true, sse: true }, authMethods: [], signIn: 'signed-in', signInBy: 'agent' });

/** Tool-server checks for tests: every server reachable with one tool, unless `check` says otherwise; the clock is the test's. */
export function testTools(check: CheckServer = () => Promise.resolve({ state: 'reachable', tools: 1 }), now: () => number = () => 0): ToolChecks {
  return new ToolChecks({ check, now, cwd: '/tmp', env: {} });
}

/** A machine for tests: an in-memory store, the probe given (every agent ready by default), programs found unless named missing; a big one with plenty of memory free unless `size` and `available` say otherwise (ADR-0061). */
export function testMachine(cfg: EngineConfig, o: { env?: Record<string, string>; probe?: MachineOptions['probe']; missing?: readonly string[]; tools?: ToolChecks; signInFetch?: SignInFetch; size?: MachineOptions['size']; available?: MachineOptions['available'] } = {}): Machine {
  return new Machine({
    agent: cfg.agent,
    agents: cfg.agents,
    env: o.env ?? {},
    store: new SetupStore(':memory:', false),
    servers: serverFacts(cfg.servers),
    defs: cfg.servers,
    tools: o.tools ?? testTools(),
    probe: o.probe ?? readyProbe,
    programFound: (command) => Promise.resolve(!(o.missing ?? []).includes(command)),
    cwd: join(cfg.dataDir, 'readiness'),
    now: () => '2026-12-06T10:00:00.000Z',
    size: o.size ?? (() => ({ cores: 64, memoryMb: 256 * 1024 })),
    available: o.available ?? (() => 128 * 1024),
    memoryFloorMb: cfg.memoryFloorMb,
    // ADR-0057: a sign-in reaches no real provider from a test
    fetchFn: o.signInFetch ?? (() => Promise.reject(new Error('no network in tests'))),
  });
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

export async function engine(o: { env?: Record<string, string>; runner?: TurnRunner; dataDir?: string; clone?: { dir: string; base: string }; cfg?: Partial<EngineConfig>; ready?: Probe; clock?: TestClock; probe?: MachineOptions['probe']; missing?: readonly string[]; tools?: ToolChecks; build?: Build; pending?: () => string | undefined; signInFetch?: SignInFetch; size?: MachineOptions['size']; available?: MachineOptions['available'] } = {}): Promise<TestEngine> {
  const c = o.clone ?? clone();
  const cfg = config(o.dataDir ?? tmp('fb-data-'), { demo: c.dir }, o.cfg);
  const clock = o.clock ?? new TestClock();
  let secrets: CallSecrets | undefined;
  const timers: TestEngine['timers'] = [];
  const running = await startEngine(cfg, {
    runner: (calls) => {
      secrets = calls;
      return o.runner ?? writingRunner();
    },
    runnerReady: () => Promise.resolve(o.ready ?? { name: 'runner', ok: true }),
    machine: testMachine(cfg, { ...(o.env ? { env: o.env } : {}), ...(o.probe ? { probe: o.probe } : {}), ...(o.missing ? { missing: o.missing } : {}), ...(o.tools ? { tools: o.tools } : {}), ...(o.signInFetch ? { signInFetch: o.signInFetch } : {}), ...(o.size ? { size: o.size } : {}), ...(o.available ? { available: o.available } : {}) }),
    token: TOKEN,
    tools: { platform: process.platform, bash: cfg.bash, python: null },
    clock,
    every: (ms, f) => {
      const t = { ms, f, stopped: false };
      timers.push(t);
      return () => {
        t.stopped = true;
      };
    },
    posix: process.platform !== 'win32',
    report: (what, error) => reported.push({ what, error }),
    info: (what) => infos.push(what),
    ...(o.build !== undefined ? { build: () => o.build ?? {} } : {}),
    ...(o.pending !== undefined ? { pending: o.pending } : {}),
  });
  const headers = { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT, 'content-type': 'application/json' };
  const call = async (path: string, init: RequestInit): Promise<{ status: number; body: unknown }> => {
    const r = await fetch(`${running.url}${path}`, init);
    return { status: r.status, body: (await r.json()) };
  };
  return {
    ...running,
    cfg,
    clock,
    clone: c,
    timers,
    fire: (ms) => {
      for (const t of timers) if (t.ms === ms && !t.stopped) t.f();
    },
    get secrets() {
      return secrets;
    },
    send: (cmd, h = {}) => call('/v1/commands', { method: 'POST', headers: { ...headers, ...h }, body: JSON.stringify(cmd) }),
    get: (path, h = {}) => call(path, { headers: { ...headers, ...h } }),
    del: (path) => call(path, { method: 'DELETE', headers }),
    post: (path, body) => call(path, { method: 'POST', headers, body: JSON.stringify(body) }),
    put: (path, body) => call(path, { method: 'PUT', headers, body: JSON.stringify(body) }),
  };
}

/** Wait until the run has settled (R8: on the engine's own signal, never a timer). */
export async function settled(e: RunningEngine, runId: string): Promise<void> {
  const run = e.host.get(runId);
  if (run === undefined) throw new Error(`run ${runId} is not open here`);
  await run.settled();
}

/** Where a run started now has its own folder (ADR-0049, layout 3): an opaque name, never `runs/<run>`. */
export const placeOf = (dataDir: string, runId: string): string => runFolder(dataDir, runId, RUN_LAYOUT);

/**
 * Workers that never answer until they are told to stop, then let go at once, as a worker must
 * (FLOW-135): every write in a test that uses them is one the test made, and a host's close waits for them.
 */
export const untilStopped = (): Workers => ({
  perform: (_e, ctx) =>
    new Promise<never>((_, stop) => {
      ctx.signal.addEventListener('abort', () => {
        stop(new Error('Stopped.'));
      });
    }),
});
