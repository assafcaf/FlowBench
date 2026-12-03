/**
 * FlowBench on one machine, in one call (docs/cutover-spec.md §1): the Registry, the engine and the
 * Gateway in this process, and the web app's dev server beside them, its door signed in as one
 * person. For a person trying FlowBench, and for the UI tests (tests/ui), which drive it like a
 * person. Wiring only: every rule it relies on is proven where it lives.
 *
 * What it makes itself, in the data folders it is given: the engine's and the Assistant's service
 * tokens (shared with the Gateway) and one person's access token for the web door (APP2). The
 * Assistant (docs/assistant-spec.md) runs the engine's agent, with the profiles below unless
 * `FLOWBENCH_ASSISTANT_PROFILES` names others. Nothing is kept in a
 * browser; closing it stops the web server, then the Gateway, the engine and the Registry (APP3).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acpRunner, findProgram } from '@flowbench/agent-acp';
import { acpTurns, assistantConfig, startAssistant } from '@flowbench/assistant';
import { definitionsOf, openCompiler } from '@flowbench/compiler';
import { checkRuntime, type RequestEnvelope } from '@flowbench/contracts';
import { judgeEntity, rankCatalog } from '@flowbench/core';
import { findPython } from '@flowbench/engine-node';
import { engineConfig, startEngine, type RunningEngine } from '@flowbench/engine-server';
import { gatewayConfig, issueToken, startGateway, type RunningGateway } from '@flowbench/gateway';
import { KIT } from '@flowbench/kit';
import { openLibrary, type Catalog } from '@flowbench/library';
import { openRegistry, type Definitions } from '@flowbench/registry';
import { editorInstructions, editorProfile, editorServers } from './editor.js';
import { readRepos } from './start.js';

export type Env = Readonly<Record<string, string | undefined>>;

export interface AppDeps {
  /** The compiler the Registry judges versions with; default the Compiler on this repository's kit. */
  definitions?: Definitions;
  /** Where the web app's package is; default this repository's apps/web. */
  webDir?: string;
  /** Lines the services log, and failures; default stderr. */
  report?: (what: string, error?: unknown) => void;
}

export interface RunningApp {
  urls: { web: string; gateway: string; engine: string; assistant: string };
  /** The person the web door is signed in as. */
  person: string;
  close(): Promise<void>;
}

/** APP1: the variables startApp reads itself; the rest are the services' own. */
const REQUIRED = ['FLOWBENCH_ENGINE_DATA_DIR', 'FLOWBENCH_GATEWAY_DATA_DIR', 'FLOWBENCH_REGISTRY_DATA_DIR', 'FLOWBENCH_LIBRARY_DATA_DIR', 'FLOWBENCH_ENGINE_AGENT'] as const;
/**
 * The kinds of conversation the web app opens when the configuration names none (configuration,
 * never code: `FLOWBENCH_ASSISTANT_PROFILES` replaces it whole). Ask on a run is about the run; the
 * `editor` profile (editor.ts) is added beside them, with the workflow tools on the project's draft.
 */
export const DEFAULT_PROFILES = {
  'run-ask': { description: 'Questions about a run, beside it', needsRef: true },
  'run-review': { description: 'A review of a run that ended', needsRef: true },
} as const;
/** How long the web dev server may take to answer; `FLOWBENCH_WEB_WAIT_MS` changes it. */
const WEB_WAIT_MS = 120_000;
/** This repository: packages/stack/src → its root. */
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');

const secret = (): string => randomBytes(32).toString('base64url');

/** A secret kept in `file` (0600): read when it is there, else made once. */
async function secretFile(file: string, make: () => string): Promise<string> {
  try {
    return (await readFile(file, 'utf8')).trim();
  } catch {
    const s = make();
    await writeFile(file, `${s}\n`, { mode: 0o600, flag: 'wx' });
    return s;
  }
}

/**
 * A TCP port on 127.0.0.1 held open until `release`, so no other server on this machine takes it
 * meanwhile (the Gateway's, chosen before the Assistant starts and released just before it listens).
 */
const reservePort = (): Promise<{ port: number; release: () => Promise<void> }> =>
  new Promise((ok, no) => {
    const s = createServer();
    s.once('error', no);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = typeof a === 'object' && a !== null ? a.port : 0;
      ok({
        port,
        release: () =>
          new Promise((r) => {
            s.close(() => {
              r();
            });
          }),
      });
    });
  });

/** A free TCP port on 127.0.0.1 (the web server's when FLOWBENCH_WEB_PORT is 0). */
const freePort = (): Promise<number> =>
  new Promise((ok, no) => {
    const s = createServer();
    s.once('error', no);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = typeof a === 'object' && a !== null ? a.port : 0;
      s.close(() => {
        ok(port);
      });
    });
  });

async function answers(url: string, until: number): Promise<void> {
  for (let i = 0; Date.now() < until && i < 10_000; i++) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`The web app did not answer at ${url} in time.`);
}

const stopChild = (c: ChildProcess): Promise<void> =>
  new Promise((r) => {
    if (c.exitCode !== null || c.signalCode !== null) {
      r();
      return;
    }
    c.once('exit', () => {
      r();
    });
    c.kill('SIGTERM');
  });

/** The compiler core's version, named by the Library's Judge and Ranker. */
const CORE_VERSION = '0.1.0';

/** The Registry's catalog as the Library reads it: `catalog.list` on the platform's own account. */
export function registryCatalog(handle: (r: RequestEnvelope) => Promise<{ ok: true; value: unknown } | { ok: false; error: { message: string } }>, now: () => string): Catalog {
  return {
    async page(after, limit) {
      const r = await handle({ id: randomUUID(), type: 'catalog.list', v: 1, at: now(), by: { client: 'library' }, body: { ...(after !== undefined ? { after } : {}), limit } });
      if (!r.ok) throw new Error(`The Registry did not give its catalog: ${r.error.message}`);
      return r.value;
    },
  };
}

/** The default report: one line on stderr. */
export function toStderr(what: string, error?: unknown): void {
  const why = error === undefined ? '' : `: ${error instanceof Error ? error.message : JSON.stringify(error)}`;
  process.stderr.write(`${what}${why}\n`);
}

/** APP3: stops what started, last first; one that fails is reported and the rest still stop. */
export async function closeInOrder(closers: Array<() => Promise<void>>, report: (what: string, error?: unknown) => void): Promise<void> {
  for (const c of closers.splice(0).reverse()) {
    try {
      await c();
    } catch (e) {
      report('stopping', e);
    }
  }
}

/** Starts FlowBench here; refuses, naming the variable, when the environment cannot run it. */
export async function startApp(env: Env, deps: AppDeps = {}): Promise<RunningApp> {
  const report = deps.report ?? toStderr;
  const runtime = checkRuntime(process.versions.node);
  if (!runtime.ok) throw new Error(runtime.error.message);
  for (const name of REQUIRED) if (env[name] === undefined || env[name] === '') throw new Error(`Set ${name}.`);
  const repos = readRepos(env['FLOWBENCH_ENGINE_REPOS']);
  const person = env['FLOWBENCH_PERSON'] ?? 'me';
  const gatewayDir = String(env['FLOWBENCH_GATEWAY_DATA_DIR']);
  await mkdir(gatewayDir, { recursive: true });
  await mkdir(String(env['FLOWBENCH_ENGINE_DATA_DIR']), { recursive: true });
  await mkdir(String(env['FLOWBENCH_REGISTRY_DATA_DIR']), { recursive: true });
  await mkdir(String(env['FLOWBENCH_LIBRARY_DATA_DIR']), { recursive: true });
  // APP2: the engine's service token, which the Gateway presents, kept beside the Gateway's data
  const engineTokenFile = join(gatewayDir, 'engine.token');
  const engineToken = await secretFile(engineTokenFile, secret);

  const now = (): string => new Date().toISOString();
  let definitions = deps.definitions;
  if (definitions === undefined) {
    const compiler = openCompiler({ nodeVersion: process.versions.node, env, kit: KIT, onError: report.bind(undefined, 'compiler'), version: '0.1.0' });
    if (!compiler.ok) throw new Error(compiler.error.message);
    definitions = definitionsOf(compiler.value);
  }
  const opened = openRegistry({ nodeVersion: process.versions.node, env, definitions, now, newId: randomUUID, onError: report.bind(undefined, 'registry'), version: '0.1.0' });
  if (!opened.ok) throw new Error(opened.error.message);
  const registry = opened.value;

  const closers: Array<() => Promise<void>> = [
    () => {
      registry.store.close();
      return Promise.resolve();
    },
  ];
  const closeAll = (): Promise<void> => closeInOrder(closers, report);
  try {
    // the Library beside the Registry (docs/library-spec.md §6): Find reads the Registry's catalog
    const lib = openLibrary({
      nodeVersion: process.versions.node,
      env,
      judge: { judge: `@flowbench/core ${CORE_VERSION}`, check: (k, d) => Promise.resolve(judgeEntity(k, d)) },
      catalog: registryCatalog((r) => registry.registry.handle(r), now),
      ranker: { ranker: `@flowbench/core ${CORE_VERSION}`, rank: (q, c, n) => Promise.resolve(rankCatalog(q, c, n)) },
      now,
      newId: randomUUID,
      onError: report.bind(undefined, 'library'),
      version: '0.1.0',
    });
    if (!lib.ok) throw new Error(lib.error.message);
    const library = lib.value;
    closers.push(() => {
      library.store.close();
      return Promise.resolve();
    });

    const ec = engineConfig({ ...env, FLOWBENCH_ENGINE_PORT: env['FLOWBENCH_ENGINE_PORT'] ?? '0', FLOWBENCH_ENGINE_TOKEN_FILE: engineTokenFile }, process.pid, randomBytes(4).toString('hex'), process.platform);
    if (!ec.ok) throw new Error(ec.error.message);
    const cfg = ec.value;
    const make = (secretsOf: (call: string) => ReadonlyMap<string, string>) =>
      acpRunner({ agent: cfg.agent, servers: cfg.servers, secretsOf, env: process.env, installed: async () => (await findProgram(cfg.agent.command, process.env, process.platform)) !== undefined });
    const every = (ms: number, f: () => void): (() => void) => {
      const t = setInterval(f, ms);
      t.unref();
      return () => {
        clearInterval(t);
      };
    };
    const engine: RunningEngine = await startEngine(cfg, {
      runner: (calls) => make((id) => calls.of(id)).run,
      runnerReady: () => make(() => new Map()).ready(),
      token: engineToken,
      tools: { platform: process.platform, bash: cfg.bash, python: cfg.python ?? findPython() },
      clock: { ms: () => Date.now(), iso: now },
      every,
      posix: process.platform !== 'win32',
      report,
    });
    closers.push(() => engine.close());

    // the Assistant: its own service token (shared with the Gateway) and data, the engine's agent.
    // The editor's tools reach the draft through the Gateway, which starts after it: its port is chosen first.
    const held = env['FLOWBENCH_GATEWAY_PORT'] === undefined || env['FLOWBENCH_GATEWAY_PORT'] === '0' ? await reservePort() : undefined;
    closers.push(() => held?.release() ?? Promise.resolve());
    const gatewayPort = held?.port ?? Number(env['FLOWBENCH_GATEWAY_PORT']);
    const assistantTokenFile = join(gatewayDir, 'assistant.token');
    const assistantToken = await secretFile(assistantTokenFile, secret);
    const assistantDir = env['FLOWBENCH_ASSISTANT_DATA_DIR'] ?? join(gatewayDir, 'assistant');
    await mkdir(assistantDir, { recursive: true });
    const readDirs = env['FLOWBENCH_READ_DIRS'] !== undefined ? env['FLOWBENCH_READ_DIRS'].split(delimiter).filter((d) => d !== '') : Object.values(repos);
    const gatewayHost = env['FLOWBENCH_GATEWAY_HOST'] === undefined || env['FLOWBENCH_GATEWAY_HOST'] === '0.0.0.0' ? '127.0.0.1' : env['FLOWBENCH_GATEWAY_HOST'];
    const editor = { root: ROOT, gatewayUrl: `http://${gatewayHost}:${String(gatewayPort)}`, readDirs };
    const editorFile = join(assistantDir, 'editor.md');
    await writeFile(editorFile, await editorInstructions(ROOT, readDirs));
    const ac = assistantConfig({
      ...env,
      FLOWBENCH_ASSISTANT_DATA_DIR: assistantDir,
      FLOWBENCH_ASSISTANT_PORT: env['FLOWBENCH_ASSISTANT_PORT'] ?? '0',
      FLOWBENCH_ASSISTANT_TOKEN_FILE: assistantTokenFile,
      FLOWBENCH_ASSISTANT_AGENT: env['FLOWBENCH_ASSISTANT_AGENT'] ?? env['FLOWBENCH_ENGINE_AGENT'],
      FLOWBENCH_ASSISTANT_SERVERS: env['FLOWBENCH_ASSISTANT_SERVERS'] ?? JSON.stringify(editorServers(editor)),
      FLOWBENCH_ASSISTANT_PROFILES: env['FLOWBENCH_ASSISTANT_PROFILES'] ?? JSON.stringify({ ...DEFAULT_PROFILES, editor: editorProfile(editor, editorFile) }),
    });
    if (!ac.ok) throw new Error(ac.error.message);
    const acfg = ac.value;
    const assistant = await startAssistant(acfg, {
      token: assistantToken,
      runner: acpTurns({ agent: acfg.agent, env: process.env }),
      runnerReady: async () =>
        (await findProgram(acfg.agent.command, process.env, process.platform)) !== undefined ? { name: 'runner', ok: true } : { name: 'runner', ok: false, reason: `The agent program "${acfg.agent.command}" is not installed on this machine.` },
      now: () => Date.now(),
      id: randomUUID,
      after: (ms, f) => {
        const t = setTimeout(f, ms);
        t.unref();
        return () => {
          clearTimeout(t);
        };
      },
      report,
    });
    closers.push(() => assistant.close());

    const gc = gatewayConfig({
      ...env,
      FLOWBENCH_GATEWAY_PORT: String(gatewayPort),
      FLOWBENCH_GATEWAY_ENGINE_URL: engine.url,
      FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE: engineTokenFile,
      FLOWBENCH_GATEWAY_ASSISTANT_URL: assistant.url,
      FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE: assistantTokenFile,
    });
    if (!gc.ok) throw new Error(gc.error.message);
    await held?.release();
    const gateway: RunningGateway = await startGateway(gc.value, {
      engineToken,
      registry: registry.registry,
      library: library.library,
      assistantToken,
      now: () => Date.now(),
      secret,
      uuid: randomUUID,
      every,
      report,
    });
    closers.push(() => gateway.close());

    // APP2: one person's access token for the web door, issued afresh each start
    const webTokenFile = join(gatewayDir, 'web.token');
    const issued = issueToken(gateway.store, person, secret, Date.now());
    if (!issued.ok) throw new Error(issued.error.message);
    const webToken = issued.value;
    await writeFile(webTokenFile, `${webToken}\n`, { mode: 0o600 });

    const asked = Number(env['FLOWBENCH_WEB_PORT'] ?? '5173');
    const port = asked === 0 ? await freePort() : asked;
    const webDir = deps.webDir ?? join(ROOT, 'apps', 'web');
    // vite's own script under this Node: no shell, no .cmd shim (Windows refuses to spawn those)
    const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    const web = spawn(process.execPath, [vite, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
      cwd: webDir,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        ...env,
        FLOWBENCH_GATEWAY_URL: gateway.url,
        FLOWBENCH_WEB_TOKEN_FILE: webTokenFile,
        FLOWBENCH_VITE_CACHE_DIR: join(gatewayDir, 'vite-cache'),
        FLOWBENCH_ENGINE_REPOS: JSON.stringify(repos),
        FLOWBENCH_READ_DIRS: Object.values(repos).join(delimiter),
      },
    });
    web.on('error', (e) => {
      report('web: the dev server could not start', e);
    });
    closers.push(() => stopChild(web));
    const url = `http://127.0.0.1:${String(port)}`;
    await answers(url, Date.now() + (Number(env['FLOWBENCH_WEB_WAIT_MS'] ?? WEB_WAIT_MS)));

    return { urls: { web: url, gateway: gateway.url, engine: engine.url, assistant: assistant.url }, person, close: closeAll };
  } catch (e) {
    await closeAll();
    throw e;
  }
}
