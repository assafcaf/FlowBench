/**
 * The systems under test, found at run time. Every suite here is written against a contract or
 * a spec, never against an implementation, so each one binds to its implementation through this
 * file and is skipped, with the reason, until that implementation exists. When a service lands,
 * add one line to BINDINGS and its suites switch on.
 */
import type { LogStore, MakeRun } from '@flowbench/testkit';
import type { Worker } from './workers/ctx.js';

/**
 * Import a module by name without making TypeScript or Vite require it to exist, and check it offers
 * what the suites call (`needs`: export name → 'function' or 'object'). A module that is missing is
 * undefined (its suites skip, saying why); a module that exists but lacks a named export fails here,
 * loudly, rather than as an obscure error deep inside a test. The signatures behind those names are
 * what the suites themselves prove; the type below is the suites' reading of the contract (R4).
 */
async function optional<T extends object>(spec: string, needs: Needs<T>): Promise<T | undefined> {
  let m: unknown;
  try {
    m = await import(/* @vite-ignore */ spec);
  } catch (e) {
    if (process.env['FB_SUT_STRICT'] !== undefined) throw e;
    return undefined;
  }
  if (!offers<T>(m, needs)) throw new Error(`${spec} loaded, but it does not offer ${JSON.stringify(needs)}`);
  return m;
}

/** The module has every named export, each of the kind named. Exports a suite treats as optional are left out of `needs`. */
type Needs<T> = { [K in keyof T & string]?: 'function' | 'object' };
function offers<T extends object>(m: unknown, needs: Needs<T>): m is T {
  if (typeof m !== 'object' || m === null) return false;
  return Object.entries(needs).every(([k, kind]) => typeof Reflect.get(m, k) === kind);
}

/* ─────────── what each implementation must offer (structural) ─────────── */

export interface EngineModule {
  Run: new (runId: string, o: { log: unknown; workers: unknown; now: () => string; onError: (runId: string, error: unknown) => void; maxActions?: number }) => {
    open(): Promise<void>;
    start(cmd: Record<string, unknown>): Promise<void>;
    answer(cmd: { item: string; answer: string; comment?: string; by?: string }): Promise<void>;
    resumeHalt(cmd: { halt: string; action: 'retry' | 'continue'; note?: string }): Promise<void>;
    stop(): Promise<void>;
    resume(): Promise<void>;
    message?(cmd: { inst: string; text: string; by?: string }): Promise<void>;
    close(): void;
    pump(): Promise<void>;
    settled(): Promise<void>;
    readonly state: { insts: Map<string, { status: string; attempt?: number; halt?: { id: string } }>; seq: number; ended?: { result: string; notice: string } };
    readonly events: readonly unknown[];
  };
  fold(events: Iterable<unknown>): { insts: Map<string, { status: string }>; seq: number; ended?: unknown };
  instId(scope: string, step: string, n?: number): string;
  parseInst(id: string): { scope: string; step: string; n?: number };
  childScope(inst: string, n?: number): string;
  openerOf(scope: string): string | undefined;
}

export interface ContractsModule {
  welcome(hello: { service: string; contract: string; client: string; capabilities: string[] }, speaks: string, caps?: string[]): { ok: boolean; contract?: string; error?: { code: string; message: string; retryable: boolean }; supported?: string[] };
  parseVersion(v: string): { service: string; major: number; minor: number } | undefined;
  check(schema: unknown, body: unknown): { ok: boolean; value?: unknown; error?: { code: string; message: string; details?: Record<string, unknown> } };
  ContractError: new (code: string, message: string, details?: Record<string, unknown>) => Error & { code: string; toJSON(): { code: string; message: string; retryable: boolean } };
  ERROR_CODES: readonly string[];
  ENGINE_CONTRACT: string;
  EngineCommands: { answer: unknown; retry: unknown; [command: string]: unknown };
  Hello: { safeParse(v: unknown): { success: boolean } };
}

/** A worker as the engine's runtime takes it: one kind of effect, answered once. */
export type WorkerFactory = (o: { root: string; agent?: { command: string; args: string[]; env?: Record<string, string> } }) => Promise<Worker> | Worker;

/** One service behind the envelope (see envelope/conformance.ts). */
export interface ServiceClient {
  hello(h: { service: string; contract: string; client: string; capabilities?: string[] }): Promise<{ ok: boolean; contract?: string; supported?: string[]; error?: { code: string } }>;
  call(req: { type: string; body: unknown; idempotencyKey?: string; by?: { client: string; person?: string } }): Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string; retryable: boolean } }>;
  /**
   * The stream's events after `since`. With `wait`, it answers only when there is at least one (a
   * long poll: the gateway's live stream seen as a request), so a reader waits on the service's own
   * signal, never on a timer (R8). Assumption T5 in docs/assumptions.md.
   */
  events(stream: string, since: number, o?: { wait?: boolean }): Promise<unknown[]>;
  close(): Promise<void>;
}

/**
 * A LogStore backend (services doc, "one storage interface, two backends"). `open(dir)` opens the
 * store whose data lives under `dir`; opening the same `dir` again is a restart or a second copy.
 * A backend whose data outlives the process is `persistent`.
 */
export interface LogStoreBackend {
  name: string;
  persistent: boolean;
  open(dir: string): Promise<LogStore & { close?(): Promise<void> }>;
}

/**
 * One service started as a process would be on a server (services doc, "Ready to deploy"):
 * its configuration comes only from `env`, its data only under `dataDir`. A binding maps the
 * service's own start-up and health routes onto this shape, so the tests never guess a URL.
 */
export interface ServiceHandle {
  /** The service's contract name, as it answers hello (`registry`, `engine`, …). */
  name: string;
  /** Liveness: the process is up. */
  live(): Promise<boolean>;
  /** Readiness: it can serve (its database is reachable). */
  ready(): Promise<boolean>;
  /** A client through the envelope (in process or over HTTP; the contract is the same). */
  client(by?: { client: string; person?: string }): Promise<ServiceClient>;
  /** Structured log lines it wrote (JSON objects), for the observability checks. */
  logs(): Array<Record<string, unknown>>;
  stop(): Promise<void>;
}
export type StartService = (o: { env: Record<string, string>; dataDir: string }) => Promise<ServiceHandle>;

/**
 * The whole app as a person meets it: the gateway in front of every service, the engine in its own
 * process, every agent launched as `agent` (the mock ACP agent in tests), data under `dataDir`.
 */
export interface AppHandle {
  /** A client of the gateway, as the web app, the CLI or MCP is. */
  client(by: { client: string; person?: string }): Promise<ServiceClient>;
  /** Stop the engine process alone (a crash or an update) and start it again; the gateway stays. */
  restartEngine(): Promise<void>;
  /** Stop the gateway and web server alone (5175 restarting) and start them again; the engine stays. */
  restartGateway(): Promise<void>;
  stop(): Promise<void>;
}
export type StartApp = (o: {
  dataDir: string;
  env: Record<string, string>;
  /** The one repository runs work in, linked through Repos as a person would link it. */
  repo: string;
  agent: { command: string; args: string[]; env?: Record<string, string> };
}) => Promise<AppHandle>;

/** The services of the services doc, each with the command and query it must offer by its table. */
export const SERVICES = ['gateway', 'registry', 'engine', 'repos', 'inbox', 'assistant', 'insights'] as const;
export type ServiceName = (typeof SERVICES)[number];

/* ─────────── bindings: one line per implementation ─────────── */

/**
 * The workers module. By default the engine's own workers (`@flowbench/engine-node`, through
 * bindings/engine-node.ts); FB_SUT_WORKERS=<path or package> points the worker suites at another
 * implementation that exports agentWorker, scriptWorker and workspaceWorker.
 */
const WORKERS = process.env['FB_SUT_WORKERS'];

const BINDINGS = {
  engine: () => optional<EngineModule>('@flowbench/engine', { Run: 'function', fold: 'function', instId: 'function', parseInst: 'function', childScope: 'function', openerOf: 'function' }),
  contracts: () => optional<ContractsModule>('@flowbench/contracts', { welcome: 'function', parseVersion: 'function', check: 'function', ContractError: 'function', ERROR_CODES: 'object', EngineCommands: 'object', Hello: 'object' }),
  /** Real LogStore backends: SQLite (local), Postgres (server; FB_PG_URL). */
  logStores: async (): Promise<LogStoreBackend[]> => {
    const m = await optional<{ sqliteLogStore?: (o: { file: string }) => Promise<LogStore & { close?(): Promise<void> }> | (LogStore & { close?(): Promise<void> }); postgresLogStore?: (o: { url: string; schema: string }) => Promise<LogStore & { close?(): Promise<void> }> }>('@flowbench/engine/stores', {});
    const out: LogStoreBackend[] = [(await import('./bindings/engine-node.js')).engineNodeSqlite];
    if (m?.sqliteLogStore) {
      const f = m.sqliteLogStore;
      out.push({ name: 'SQLite', persistent: true, open: async (dir) => f({ file: `${dir}/engine.sqlite` }) });
    }
    if (m?.postgresLogStore && process.env['FB_PG_URL']) {
      const f = m.postgresLogStore;
      // one schema per test folder, so tests never share data
      out.push({ name: 'Postgres', persistent: true, open: async (dir) => f({ url: needed(process.env['FB_PG_URL'], 'FB_PG_URL'), schema: `t_${dir.replace(/[^a-z0-9]/gi, '').slice(-24).toLowerCase()}` }) });
    }
    return out;
  },
  /** Agent worker over ACP (engine build step 3). */
  agentWorker: async () => (WORKERS === undefined ? undefined : (await optional<{ agentWorker?: WorkerFactory }>(WORKERS, {}))?.agentWorker),
  scriptWorker: async () => (WORKERS === undefined ? (await import('./bindings/engine-node.js')).engineNodeWorkers : (await optional<{ scriptWorker?: WorkerFactory }>(WORKERS, {}))?.scriptWorker),
  workspaceWorker: async () => (WORKERS === undefined ? (await import('./bindings/engine-node.js')).engineNodeWorkers : (await optional<{ workspaceWorker?: WorkerFactory }>(WORKERS, {}))?.workspaceWorker),
  /** A started service, reached through the envelope: gateway, registry, repos, inbox, assistant, insights (build steps 4-6). */
  service: async (name: string) => (await optional<{ connect?: (o: { root: string }) => Promise<ServiceClient> }>(`@flowbench/${name}`, {}))?.connect,
  /** A service started on its own, as on a server. Each package exports `start` (see StartService). */
  start: async (name: ServiceName) => (await optional<{ start?: StartService }>(name === 'engine' ? '@flowbench/engine/service' : `@flowbench/${name}`, {}))?.start,
  /** The whole app (engine process + gateway), for end-to-end tests. */
  app: async () => (await optional<{ startApp?: StartApp }>('@flowbench/gateway', {}))?.startApp,
};

export const engine = await BINDINGS.engine();
export const logStores = await BINDINGS.logStores();
export const contracts = await BINDINGS.contracts();
export const agentWorker = await BINDINGS.agentWorker();
export const scriptWorker = await BINDINGS.scriptWorker();
export const workspaceWorker = await BINDINGS.workspaceWorker();
export const service = BINDINGS.service;
export const startApp = await BINDINGS.app();
export const starters: Partial<Record<ServiceName, StartService>> = Object.fromEntries((await Promise.all(SERVICES.map(async (n) => [n, await BINDINGS.start(n)] as const))).filter(([, f]) => f !== undefined));

/**
 * Errors an engine reported outside a command (a log write that failed, a worker that broke its
 * contract). No error is ever dropped (R6): every test ends with none here unless it took them
 * out itself to check them (setup.ts).
 */
export const engineErrors: Array<{ runId: string; error: unknown }> = [];

/** The engine's Run, as the fake world drives it. */
export const makeRun: MakeRun | undefined = engine
  ? (runId, d) => new engine.Run(runId, { log: d.log, workers: d.workers, now: d.now, onError: d.onError ?? ((id, error) => void engineErrors.push({ runId: id, error })) })
  : undefined;

/** Why a suite is skipped, for the report. */
export const missing = (what: string): string => `not built yet: ${what} (bind it in tests/services/sut.ts)`;

/** A bound implementation, or a failure that names what is missing. Called inside a test, never at collection. */
export function needed<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`${what} is not bound (see sut.ts)`);
  return v;
}

/** The engine's Run, reached lazily: a suite skipped for a missing engine still collects. */
export const runOf: MakeRun = (runId, d) => needed(makeRun, '@flowbench/engine')(runId, d);
