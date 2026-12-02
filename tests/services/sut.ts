/**
 * The systems under test, found at run time. Every suite here is written against a contract or
 * a spec, never against an implementation, so each one binds to its implementation through this
 * file and is skipped, with the reason, until that implementation exists. When a service lands,
 * add one line to BINDINGS and its suites switch on.
 */
import type { MakeRun, Workers } from '@flowbench/testkit';

/** Import a module by name without making TypeScript or Vite require it to exist. */
async function optional<T>(spec: string): Promise<T | undefined> {
  try {
    return (await import(/* @vite-ignore */ spec)) as T;
  } catch (e) {
    if (process.env.FB_SUT_STRICT) throw e;
    return undefined;
  }
}

/* ─────────── what each implementation must offer (structural) ─────────── */

export interface EngineModule {
  Run: new (runId: string, o: { log: unknown; workers: unknown; now?: () => string; maxSteps?: number }) => {
    open(): Promise<void>;
    start(cmd: Record<string, unknown>): Promise<void>;
    answer(cmd: { item: string; answer: string; comment?: string; by?: string }): Promise<void>;
    retry(cmd: { inst: string; note?: string }): Promise<void>;
    stop(): Promise<void>;
    resume(): Promise<void>;
    message?(cmd: { inst: string; text: string; by?: string }): Promise<void>;
    close(): void;
    readonly state: { insts: Map<string, { status: string; attempt?: number }>; seq: number; ended?: { result: string; notice: string } };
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
  EngineCommands: Record<string, unknown>;
  Hello: { safeParse(v: unknown): { success: boolean } };
}

/** A worker as the engine's runtime takes it: one kind of effect, answered once. */
export type WorkerFactory = (o: { root: string; agent?: { command: string; args: string[]; env?: Record<string, string> } }) => Promise<Workers> | Workers;

/** One service behind the envelope (see envelope/conformance.ts). */
export interface ServiceClient {
  hello(h: { service: string; contract: string; client: string; capabilities?: string[] }): Promise<{ ok: boolean; contract?: string; supported?: string[]; error?: { code: string } }>;
  call(req: { type: string; body: unknown; idempotencyKey?: string; by?: { client: string; person?: string } }): Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string; retryable: boolean } }>;
  events(stream: string, since: number): Promise<Array<{ seq: number; type: string; stream: string }>>;
  close(): Promise<void>;
}

/* ─────────── bindings: one line per implementation ─────────── */

const BINDINGS = {
  engine: () => optional<EngineModule>('@flowbench/engine'),
  contracts: () => optional<ContractsModule>('@flowbench/contracts'),
  /** Agent worker over ACP (engine build step 3). */
  agentWorker: async () => (await optional<{ agentWorker?: WorkerFactory }>('@flowbench/engine/workers'))?.agentWorker,
  scriptWorker: async () => (await optional<{ scriptWorker?: WorkerFactory }>('@flowbench/engine/workers'))?.scriptWorker,
  workspaceWorker: async () => (await optional<{ workspaceWorker?: WorkerFactory }>('@flowbench/engine/workers'))?.workspaceWorker,
  /** A started service, reached through the envelope: gateway, registry, repos, inbox, assistant, insights (build steps 4-6). */
  service: async (name: string) => (await optional<{ connect?: (o: { root: string }) => Promise<ServiceClient> }>(`@flowbench/${name}`))?.connect,
  /** The whole app (engine process + gateway), for end-to-end tests. */
  app: async () => (await optional<{ startApp?: (o: { root: string; agent: { command: string; args: string[]; env?: Record<string, string> } }) => Promise<{ url: string; stop(): Promise<void> }> }>('@flowbench/gateway'))?.startApp,
};

export const engine = await BINDINGS.engine();
export const contracts = await BINDINGS.contracts();
export const agentWorker = await BINDINGS.agentWorker();
export const scriptWorker = await BINDINGS.scriptWorker();
export const workspaceWorker = await BINDINGS.workspaceWorker();
export const service = BINDINGS.service;
export const startApp = await BINDINGS.app();

/** The engine's Run, as the fake world drives it. */
export const makeRun: MakeRun | undefined = engine ? (runId, d) => new engine.Run(runId, { log: d.log, workers: d.workers, now: d.now }) as never : undefined;

/** Why a suite is skipped, for the report. */
export const missing = (what: string) => `not built yet: ${what} (bind it in tests/services/sut.ts)`;
