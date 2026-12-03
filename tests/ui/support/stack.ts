/**
 * The app under test, started fresh for each test file with its own data and repositories.
 *
 * Two stacks, one interface, so every scenario runs on both:
 *  - `legacy`: today's app, the web dev server with the studio runs server inside it.
 *  - `services`: the app on the new services (engine, gateway, registry, web), started by
 *    `@flowbench/stack`'s `startApp` once the cut-over lands it.
 * FB_UI_STACK picks one (legacy | services); unset, the suite takes services when the package
 * exists and legacy otherwise, and says which in the test names.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockAgentCommand, type AgentCommand, type AgentKind } from './agent.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export type StackKind = 'legacy' | 'services';

export interface StackOptions {
  /** The repositories the app may run in (absolute folders). */
  repos: readonly string[];
  /** A folder this stack owns: every service's data goes under it. */
  dataDir: string;
  agent: AgentKind;
  /** For the mock agent: its behaviour file. */
  mockScript?: string;
}

export interface Stack {
  kind: StackKind;
  /** The web app's address, ending in `/`. */
  url: string;
  /** What the app's processes printed, for a failure message. */
  output(): string;
  close(): Promise<void>;
}

/** The stack FB_UI_STACK names, or the newest one this checkout has. */
export function stackKind(env: Readonly<Record<string, string | undefined>> = process.env): StackKind {
  const v = env['FB_UI_STACK'];
  if (v === 'legacy' || v === 'services') return v;
  if (v !== undefined && v !== '') throw new Error(`FB_UI_STACK must be legacy or services, not ${v}.`);
  return existsSync(join(ROOT, 'packages/stack/package.json')) ? 'services' : 'legacy';
}

export async function startStack(kind: StackKind, o: StackOptions): Promise<Stack> {
  switch (kind) {
    case 'legacy':
      return startLegacy(o);
    case 'services':
      return startServices(o);
  }
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
/** How long a stack may take to say it is up; past it the start is a named failure. */
const START_LIMIT_MS = 90_000;
/** The output kept for a failure message. */
const OUTPUT_LIMIT = 200_000;

/** The env of a child: ours, minus what would point it at a person's own setup, plus `extra`. */
function childEnv(o: StackOptions, extra: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  // a mock run must never find a person's Claude sign-in, settings or chats
  if (o.agent === 'mock') {
    const home = join(o.dataDir, 'home');
    mkdirSync(home, { recursive: true });
    env['HOME'] = home;
    env['USERPROFILE'] = home;
  }
  return env;
}

function agentJson(o: StackOptions): Record<string, string> {
  if (o.agent === 'real') return {};
  if (o.mockScript === undefined) throw new Error('A mock-agent stack needs its behaviour file (mockScript).');
  const cmd: AgentCommand = mockAgentCommand();
  return { FB_MOCK_SCRIPT: o.mockScript, FLOWBENCH_AGENT_ACP: JSON.stringify(cmd) };
}

/** The legacy studio keeps its state in the checkout itself (`<repo>/.flowbench/`: catalog, config, runs). */
const LEGACY_STATE = join(ROOT, '.flowbench');
const LEGACY_MARK = join(LEGACY_STATE, '.ui-tests');

/**
 * The legacy stack writes its catalog, config and run index into the checkout it runs from, shared
 * by every copy of the app started there. A person's own catalog must never be touched, so the suite
 * runs only in a checkout whose `.flowbench/` is absent or was made by this suite (its mark file).
 */
function claimLegacyState(): void {
  if (existsSync(LEGACY_STATE) && !existsSync(LEGACY_MARK))
    throw new Error(`${LEGACY_STATE} holds a person's own FlowBench data (catalog, runs). The legacy UI suite writes there, so run it in a checkout kept for tests, or on FB_UI_STACK=services.`);
  mkdirSync(LEGACY_STATE, { recursive: true });
  writeFileSync(LEGACY_MARK, 'Made by tests/ui (the UI end-to-end suite); safe to delete.\n');
}

/** Today's app: `vite` dev in apps/web on a free port, with the studio's runs server. */
async function startLegacy(o: StackOptions): Promise<Stack> {
  claimLegacyState();
  const env = childEnv(o, { ...agentJson(o), FLOWBENCH_READ_DIRS: o.repos.join(delimiter), BROWSER: 'none' });
  const child = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', '0', '--host', '127.0.0.1', '--bypass-lock'], {
    cwd: join(ROOT, 'apps/web'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  const out = collect(child);
  const url = await waitForLine(child, out, /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/);
  return { kind: 'legacy', url, output: out.text, close: () => stop(child) };
}

interface StartedApp {
  urls: { web: string };
  close(): Promise<void>;
}

function isStartedApp(v: unknown): v is StartedApp {
  if (typeof v !== 'object' || v === null || !('urls' in v) || !('close' in v) || typeof v.close !== 'function') return false;
  const u: unknown = v.urls;
  return typeof u === 'object' && u !== null && 'web' in u && typeof u.web === 'string';
}

/** The new services through `@flowbench/stack` `startApp(env)` (the cut-over's composition root). */
async function startServices(o: StackOptions): Promise<Stack> {
  const entry = join(ROOT, 'packages/stack/src/index.ts');
  if (!existsSync(entry)) throw new Error('FB_UI_STACK=services, but packages/stack does not exist yet (the web cut-over adds it).');
  const mod: unknown = await import(entry);
  if (typeof mod !== 'object' || mod === null || !('startApp' in mod) || typeof mod.startApp !== 'function') throw new Error('@flowbench/stack exports no startApp.');
  const start: unknown = mod.startApp;
  if (typeof start !== 'function') throw new Error('@flowbench/stack startApp is not a function.');
  const repos: Record<string, string> = {};
  for (const r of o.repos) repos[r.split(/[\\/]/).pop() ?? r] = r;
  const data = (s: string) => {
    const d = join(o.dataDir, s);
    mkdirSync(d, { recursive: true });
    return d;
  };
  const agent: AgentCommand | undefined = o.agent === 'mock' ? mockAgentCommand() : undefined;
  const env: Record<string, string> = {
    FLOWBENCH_ENGINE_DATA_DIR: data('engine'),
    FLOWBENCH_GATEWAY_DATA_DIR: data('gateway'),
    FLOWBENCH_REGISTRY_DATA_DIR: data('registry'),
    FLOWBENCH_LIBRARY_DATA_DIR: data('library'),
    FLOWBENCH_ENGINE_REPOS: JSON.stringify(repos),
    FLOWBENCH_WEB_PORT: '0',
    ...(agent ? { FLOWBENCH_ENGINE_AGENT: JSON.stringify({ ...agent, env: { FB_MOCK_SCRIPT: o.mockScript ?? '' } }) } : {}),
  };
  const app: unknown = await (start as (env: Record<string, string>) => Promise<unknown>)(env);
  if (!isStartedApp(app)) throw new Error('@flowbench/stack startApp answered without urls.web and close().');
  const url = app.urls.web.endsWith('/') ? app.urls.web : `${app.urls.web}/`;
  return { kind: 'services', url, output: () => '', close: () => app.close() };
}

function collect(child: ChildProcess): { text: () => string; on: (fn: () => void) => void } {
  let text = '';
  const listeners: (() => void)[] = [];
  const add = (d: unknown) => {
    text = (text + String(d)).replace(ANSI, '').slice(-OUTPUT_LIMIT);
    for (const l of listeners) l();
  };
  child.stdout?.on('data', add);
  child.stderr?.on('data', add);
  return { text: () => text, on: (fn) => listeners.push(fn) };
}

/** Resolves with the first group of `re` once the child prints it; rejects when it exits first or the limit passes. */
function waitForLine(child: ChildProcess, out: ReturnType<typeof collect>, re: RegExp): Promise<string> {
  return new Promise((ok, fail) => {
    let settled = false;
    const done = (f: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      f();
    };
    const limit = setTimeout(() => {
      done(() => {
        void stop(child);
        fail(new Error(`The app did not say it was up within ${START_LIMIT_MS / 1000} s:\n${out.text()}`));
      });
    }, START_LIMIT_MS);
    out.on(() => {
      const m = re.exec(out.text());
      const url = m?.[1];
      if (url !== undefined) {
        done(() => {
          ok(url);
        });
      }
    });
    child.once('exit', (code, signal) => {
      done(() => {
        fail(new Error(`The app exited before it was up (${signal ?? String(code)}):\n${out.text()}`));
      });
    });
    child.once('error', (e) => {
      done(() => {
        fail(e);
      });
    });
  });
}

/** Stops the child and everything it started (its process group), and waits for it to exit. */
function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((ok) => {
    child.once('exit', () => {
      ok();
    });
    const pid = child.pid;
    if (pid !== undefined && process.platform !== 'win32') {
      try {
        process.kill(-pid, 'SIGTERM');
        return;
      } catch {
        // the group is gone already: stop the child alone
        child.kill('SIGTERM');
        return;
      }
    }
    child.kill('SIGTERM');
  });
}
