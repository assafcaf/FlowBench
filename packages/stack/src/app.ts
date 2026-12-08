/**
 * FlowBench on one machine, in one call (docs/cutover-spec.md §1): the Registry, the engine and the
 * Gateway in this process, and the web app's dev server beside them, its door signed in as one
 * person. For a person trying FlowBench, and for the UI tests (tests/ui), which drive it like a
 * person. Wiring only: every rule it relies on is proven where it lives.
 *
 * What it makes itself, in the data folders it is given: the engine's and the Assistant's service
 * tokens (shared with the Gateway), the launch key the Gateway signs the Run dialog's grants with
 * (ADR-0033), and one person's access token for the web door (APP2). The
 * Assistant (docs/assistant-spec.md) runs the engine's agent, with the profiles below unless
 * `FLOWBENCH_ASSISTANT_PROFILES` names others. Nothing is kept in a
 * browser; closing it stops the web server, then the Gateway, the engine and the Registry (APP3).
 */
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { acpRunner, findProgram } from '@flowbench/agent-acp';
import { acpCheck, acpTurns, assistantConfig, checkFolder, startAssistant } from '@flowbench/assistant';
import { checkRuntime } from '@flowbench/contracts';
import { findPython } from '@flowbench/engine-node';
import { engineConfig, machineOf, startEngine, type RunningEngine } from '@flowbench/engine-server';
import { DEFAULT_HOST as DEFAULT_GATEWAY_HOST, gatewayConfig, issueToken, startGateway, type RunningGateway } from '@flowbench/gateway';
import { urlOf } from '@flowbench/service-node';
import type { Definitions } from '@flowbench/registry';
import { openFront, recordBuilds, restoreNames, upgradeDrafts, type Env } from './front.js';
import { secret, secretFile } from './keys.js';
import { editorInstructions, editorProfile, editorServers } from './editor.js';
import { runTalkProfile, runTalkServers } from './run-talk.js';
import { readRepos } from './start.js';

export { registryCatalog } from './front.js';
export type { Env } from './front.js';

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
export const REQUIRED = ['FLOWBENCH_ENGINE_DATA_DIR', 'FLOWBENCH_GATEWAY_DATA_DIR', 'FLOWBENCH_REGISTRY_DATA_DIR', 'FLOWBENCH_LIBRARY_DATA_DIR', 'FLOWBENCH_ENGINE_AGENT'] as const;
/** This repository: packages/stack/src → its root. */
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
/**
 * The kinds of conversation the web app opens when the configuration names none (configuration,
 * never code: `FLOWBENCH_ASSISTANT_PROFILES` replaces it whole). Ask on a run is about the run, and
 * sets its pace in the person's words through the run tools (`profiles/run-ask.md`, ADR-0060). A
 * run's review is told to read only and to leave the workflow's design to the person
 * (`profiles/run-review.md`); it is the Assistant's own agent, never one of the run's. Find's
 * "Ask the assistant" is one tool-less turn over the workflows it sends (`profiles/find.md`). The
 * `editor` profile (editor.ts) is added beside them, with the workflow tools on the project's draft.
 */
export const DEFAULT_PROFILES = {
  'run-ask': runTalkProfile(ROOT),
  'run-review': { description: 'A look back at a run, with the person', needsRef: true, instructions: join(ROOT, 'packages', 'stack', 'profiles', 'run-review.md') },
  find: { description: 'Picks the workflows that fit a use case, from the ones Find sends', needsRef: false, instructions: join(ROOT, 'packages', 'stack', 'profiles', 'find.md') },
} as const;
/** How long the web dev server may take to answer; `FLOWBENCH_WEB_WAIT_MS` changes it. */
const WEB_WAIT_MS = 120_000;

/** WEB24: the web server's last lines kept for a failed start's message: how many, and each one's length. */
export const WEB_TAIL = { lines: 20, chars: 500 } as const;

/**
 * A TCP port held open from the start (the Gateway's, chosen before the Assistant starts, which
 * is told the Gateway's address): the Gateway takes this very server over (`listenOn`), so no
 * other server on this machine can take its port in between.
 */
const holdPort = (host: string): Promise<{ server: Server; port: number; url: string }> =>
  new Promise((ok, no) => {
    const s = createServer();
    s.once('error', no);
    s.listen(0, host, () => {
      s.off('error', no);
      const url = urlOf(s.address());
      ok({ server: s, port: Number(new URL(url).port), url });
    });
  });

const closeServer = (s: Server): Promise<void> =>
  new Promise((r) => {
    s.close(() => {
      r();
    });
  });

/** A URL for a host and port as the Gateway names its own (`urlOf`): an IPv6 address in brackets. */
const urlFor = (host: string, port: number): string => `http://${host.includes(':') ? `[${host}]` : host}:${String(port)}`;

/** The web server's last lines (WEB24), both streams in the order they came; every line is read, so a full pipe never stalls it. */
function lastLines(): { add: (line: string) => void; text: () => string } {
  const kept: string[] = [];
  return {
    add(line) {
      kept.push(line.length > WEB_TAIL.chars ? `${line.slice(0, WEB_TAIL.chars)}…` : line);
      if (kept.length > WEB_TAIL.lines) kept.shift();
    },
    text: () => (kept.length === 0 ? ' It wrote nothing.' : ` Its last lines:\n${kept.join('\n')}`),
  };
}

/** Every line of a stream, CRLF or LF; a line is kept up to just past the WEB24 bound while it is read, so one that never ends cannot fill memory. */
function eachLine(stream: ChildProcessWithoutNullStreams['stdout'], each: (line: string) => void): void {
  let part = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const lines = `${part}${chunk}`.split(/\r?\n/);
    // the last piece is a line not ended yet
    part = lines.splice(-1).join('').slice(0, WEB_TAIL.chars + 1);
    for (const line of lines) each(line);
  });
  stream.on('end', () => {
    if (part !== '') each(part);
  });
}

/** The URL in a P16 `listening` line, or undefined for any other line. */
function listeningUrl(line: string): string | undefined {
  if (!line.startsWith('{')) return undefined;
  try {
    const o: unknown = JSON.parse(line);
    if (typeof o !== 'object' || o === null || !('what' in o) || !('url' in o)) return undefined;
    return o.what === 'listening' && typeof o.url === 'string' ? o.url : undefined;
  } catch {
    return undefined; // a line of the server's own that only looks like JSON
  }
}

/**
 * APP5: the web server's start ends on the first of: its `listening` line, then one GET `/` that
 * answers ok (its URL is the answer); its exit or a failed spawn, named with its last lines; or
 * `waitMs`, which only bounds a hang. An exit after that is reported.
 */
function webStarted(web: ChildProcessWithoutNullStreams, dir: string, waitMs: number, report: (what: string, error?: unknown) => void): { url: Promise<string>; stopping: () => void } {
  const tail = lastLines();
  let phase: 'starting' | 'up' | 'stopping' = 'starting';
  const url = new Promise<string>((ok, no) => {
    const asked = new AbortController();
    const end = (e: Error | undefined, at = ''): void => {
      if (phase !== 'starting') return;
      clearTimeout(timer);
      asked.abort();
      if (e === undefined) {
        phase = 'up';
        ok(at);
      } else {
        phase = 'stopping';
        no(e);
      }
    };
    const timer = setTimeout(() => {
      end(new Error(`The web app did not answer within ${String(waitMs)} ms (FLOWBENCH_WEB_WAIT_MS).${tail.text()}`));
    }, waitMs);
    const answer = (at: string): void => {
      fetch(at, { signal: asked.signal }).then(
        (r) => {
          end(r.ok ? undefined : new Error(`The web app answered ${String(r.status)} at ${at}.${tail.text()}`), at);
        },
        (e: unknown) => {
          end(new Error(`The web app did not answer at ${at}: ${e instanceof Error ? e.message : String(e)}.${tail.text()}`));
        },
      );
    };
    eachLine(web.stdout, (line) => {
      tail.add(line);
      const at = listeningUrl(line);
      if (at !== undefined && phase === 'starting') answer(at);
    });
    eachLine(web.stderr, tail.add);
    web.on('error', (e) => {
      if (phase === 'starting') end(new Error(`The web app's server could not start in ${dir}: ${e.message}`));
      else report("web: the dev server's process failed", e);
    });
    // 'close', not 'exit': the server's last lines are read by then
    web.on('close', (code, signal) => {
      const how = code !== null ? `exit code ${String(code)}` : `signal ${String(signal)}`;
      if (phase === 'starting') end(new Error(`The web app's server ended (${how}) before it answered.${tail.text()}`));
      else if (phase === 'up') report(`web: the dev server ended (${how}).${tail.text()}`);
    });
  });
  return {
    url,
    stopping: () => {
      phase = 'stopping';
    },
  };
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
  const front = openFront(env, { ...(deps.definitions ? { definitions: deps.definitions } : {}), report, now });
  await restoreNames(front, report, report);
  await upgradeDrafts(front, report, report);
  await recordBuilds(front, report, report);
  const registry = front.registry;
  const library = front.library;
  const closers: Array<() => Promise<void>> = [
    () => {
      front.close();
      return Promise.resolve();
    },
  ];
  const closeAll = (): Promise<void> => closeInOrder(closers, report);
  try {
    const ec = engineConfig({ ...env, FLOWBENCH_ENGINE_PORT: env['FLOWBENCH_ENGINE_PORT'] ?? '0', FLOWBENCH_ENGINE_TOKEN_FILE: engineTokenFile }, process.pid, randomBytes(4).toString('hex'), process.platform);
    if (!ec.ok) throw new Error(ec.error.message);
    const cfg = ec.value;
    // ADR-0046: what this machine runs, seeded from the environment; the runner reads it every turn
    const machine = machineOf(cfg, process.env, process.platform);
    closers.push(() => {
      machine.close();
      return Promise.resolve();
    });
    const make = (secretsOf: (call: string) => ReadonlyMap<string, string>) =>
      acpRunner({ setup: machine, servers: cfg.servers, secretsOf, env: process.env, toolCheck: (spec) => machine.checkTool(spec), installed: async (a) => (await findProgram(a.command, process.env, process.platform)) !== undefined });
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
      machine,
      token: engineToken,
      tools: { platform: process.platform, bash: cfg.bash, python: cfg.python ?? findPython() },
      clock: { ms: () => Date.now(), iso: now },
      every,
      posix: process.platform !== 'win32',
      report,
    });
    closers.push(() => engine.close());

    // the Assistant: its own service token (shared with the Gateway) and data, the engine's agent.
    // The editor's tools reach the draft through the Gateway, which starts after it: its port is held from here on.
    const gatewayHost = env['FLOWBENCH_GATEWAY_HOST'] === undefined || env['FLOWBENCH_GATEWAY_HOST'] === '0.0.0.0' ? '127.0.0.1' : env['FLOWBENCH_GATEWAY_HOST'];
    const held = env['FLOWBENCH_GATEWAY_PORT'] === undefined || env['FLOWBENCH_GATEWAY_PORT'] === '0' ? await holdPort(env['FLOWBENCH_GATEWAY_HOST'] ?? DEFAULT_GATEWAY_HOST) : undefined;
    // until the Gateway takes it over, the held port is this start's to free
    let heldOwn = held !== undefined;
    closers.push(() => (held !== undefined && heldOwn ? closeServer(held.server) : Promise.resolve()));
    const gatewayPort = held?.port ?? Number(env['FLOWBENCH_GATEWAY_PORT']);
    // the address the Gateway will have, which the web app's door is told before the Gateway starts
    const gatewayUrl = held?.url ?? urlFor(env['FLOWBENCH_GATEWAY_HOST'] ?? DEFAULT_GATEWAY_HOST, gatewayPort);
    const assistantTokenFile = join(gatewayDir, 'assistant.token');
    const assistantToken = await secretFile(assistantTokenFile, secret);
    const assistantDir = env['FLOWBENCH_ASSISTANT_DATA_DIR'] ?? join(gatewayDir, 'assistant');
    await mkdir(assistantDir, { recursive: true });
    const readDirs = env['FLOWBENCH_READ_DIRS'] !== undefined ? env['FLOWBENCH_READ_DIRS'].split(delimiter).filter((d) => d !== '') : Object.values(repos);
    const editor = { root: ROOT, gatewayUrl: `http://${gatewayHost}:${String(gatewayPort)}`, readDirs };
    const editorFile = join(assistantDir, 'editor.md');
    await writeFile(editorFile, await editorInstructions(ROOT, readDirs));
    const ac = assistantConfig({
      ...env,
      FLOWBENCH_ASSISTANT_DATA_DIR: assistantDir,
      FLOWBENCH_ASSISTANT_PORT: env['FLOWBENCH_ASSISTANT_PORT'] ?? '0',
      FLOWBENCH_ASSISTANT_TOKEN_FILE: assistantTokenFile,
      FLOWBENCH_ASSISTANT_AGENT: env['FLOWBENCH_ASSISTANT_AGENT'] ?? env['FLOWBENCH_ENGINE_AGENT'],
      FLOWBENCH_ASSISTANT_SERVERS: env['FLOWBENCH_ASSISTANT_SERVERS'] ?? JSON.stringify({ ...editorServers(editor), ...runTalkServers(editor) }),
      FLOWBENCH_ASSISTANT_PROFILES: env['FLOWBENCH_ASSISTANT_PROFILES'] ?? JSON.stringify({ ...DEFAULT_PROFILES, editor: editorProfile(editor, editorFile) }),
    });
    if (!ac.ok) throw new Error(ac.error.message);
    const acfg = ac.value;
    const assistant = await startAssistant(acfg, {
      token: assistantToken,
      runner: acpTurns({ agent: acfg.agent, env: process.env }),
      check: acpCheck({ agent: acfg.agent, env: process.env, cwd: checkFolder(acfg.dataDir) }),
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

    // ADR-0033: the Gateway passes the Run dialog to the web app's server, which it signs grants for with the launch key.
    // The web server starts first: the Gateway is told its address (the launcher), which it learns only once it listens.
    const launcherKeyFile = join(gatewayDir, 'launcher.key');
    const launcherKey = await secretFile(launcherKeyFile, secret);
    // APP2: the person's token is issued once the Gateway runs; the door reads its file on each sign-in, never at start
    const webTokenFile = join(gatewayDir, 'web.token');
    await rm(webTokenFile, { force: true });
    const asked = Number(env['FLOWBENCH_WEB_PORT'] ?? '5173');
    const webDir = deps.webDir ?? join(ROOT, 'apps', 'web');
    // vite's own script under this Node: no shell, no .cmd shim (Windows refuses to spawn those)
    const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    // with-parent.mjs: the dev server ends with this process, however it ends (a crash leaves no orphan)
    const withParent = pathToFileURL(join(ROOT, 'packages', 'stack', 'src', 'with-parent.mjs')).href;
    // APP5: on port 0 the server binds a port itself and names it in its `listening` line; a port asked for is that port or nothing
    const web = spawn(process.execPath, ['--import', withParent, vite, '--port', String(asked), ...(asked === 0 ? [] : ['--strictPort']), '--host', '127.0.0.1'], {
      cwd: webDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ...env,
        FLOWBENCH_GATEWAY_URL: gatewayUrl,
        FLOWBENCH_WEB_TOKEN_FILE: webTokenFile,
        FLOWBENCH_WEB_LAUNCHER_KEY_FILE: launcherKeyFile,
        FLOWBENCH_VITE_CACHE_DIR: join(gatewayDir, 'vite-cache'),
        FLOWBENCH_ENGINE_REPOS: JSON.stringify(repos),
        FLOWBENCH_READ_DIRS: Object.values(repos).join(delimiter),
      },
    });
    const started = webStarted(web, webDir, Number(env['FLOWBENCH_WEB_WAIT_MS'] ?? WEB_WAIT_MS), report);
    closers.push(() => {
      started.stopping();
      return stopChild(web);
    });
    const url = await started.url;

    const gc = gatewayConfig({
      ...env,
      FLOWBENCH_GATEWAY_LAUNCHER_URL: `${url}/__flowbench/claude`,
      FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE: launcherKeyFile,
      FLOWBENCH_GATEWAY_PORT: String(gatewayPort),
      FLOWBENCH_GATEWAY_ENGINE_URL: engine.url,
      FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE: engineTokenFile,
      FLOWBENCH_GATEWAY_ASSISTANT_URL: assistant.url,
      FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE: assistantTokenFile,
    });
    if (!gc.ok) throw new Error(gc.error.message);
    const gateway: RunningGateway = await startGateway(gc.value, {
      engineToken,
      registry: registry.registry,
      library: library.library,
      compiler: front.compiler,
      assistantToken,
      launcherKey,
      now: () => Date.now(),
      secret,
      uuid: randomUUID,
      every,
      report,
      ...(held !== undefined ? { listenOn: held.server } : {}),
    });
    heldOwn = false;
    closers.push(() => gateway.close());

    // APP2: one person's access token for the web door, issued afresh each start
    const issued = issueToken(gateway.store, person, secret, Date.now());
    if (!issued.ok) throw new Error(issued.error.message);
    await writeFile(webTokenFile, `${issued.value}\n`, { mode: 0o600 });

    return { urls: { web: url, gateway: gateway.url, engine: engine.url, assistant: assistant.url }, person, close: closeAll };
  } catch (e) {
    await closeAll();
    throw e;
  }
}
