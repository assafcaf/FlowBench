/**
 * The app under test (engine, gateway, registry, library, web through `@flowbench/stack`'s
 * `startApp`), started fresh for each test file with its own data and repositories.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { CONTRACT_HEADER, ENGINE_API_CONTRACT } from '@flowbench/contracts';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockAgentCommand, type AgentCommand, type AgentKind } from './agent.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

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
  /** The web app's address, ending in `/`. */
  url: string;
  close(): Promise<void>;
}

interface StartedApp {
  urls: { web: string; engine?: string };
  close(): Promise<void>;
}

function isStartedApp(v: unknown): v is StartedApp {
  if (typeof v !== 'object' || v === null || !('urls' in v) || !('close' in v) || typeof v.close !== 'function') return false;
  const u: unknown = v.urls;
  return typeof u === 'object' && u !== null && 'web' in u && typeof u.web === 'string';
}

/** The app through `@flowbench/stack` `startApp(env)`, its composition root. */
export async function startStack(o: StackOptions): Promise<Stack> {
  const entry = join(ROOT, 'packages/stack/src/index.ts');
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
  // ADR-0061: the machine's steps at once is worked out from the runner's cores (2 on a small CI
  // runner); these tests are about what a workflow asks for, so the machine is set to take it all
  if (app.urls.engine !== undefined) {
    const token = readFileSync(join(data('gateway'), 'engine.token'), 'utf8').trim();
    const r = await fetch(`${app.urls.engine}/v1/setup/capacity`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, [CONTRACT_HEADER]: ENGINE_API_CONTRACT }, body: JSON.stringify({ slots: 64 }) });
    if (!r.ok) throw new Error(`The engine refused its steps at once: ${String(r.status)} ${await r.text()}`);
  }
  const url = app.urls.web.endsWith('/') ? app.urls.web : `${app.urls.web}/`;
  return { url, close: () => app.close() };
}
