/**
 * One test file = one app, one browser, its own repositories and its own mock-agent script. The
 * files run in parallel (vitest workers), each on its own port and data, so no scenario waits on
 * another.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { agentKind, MockAgent, type AgentKind, type MockScript } from './agent.js';
import { App } from './app.js';
import { loadPlaywright } from './pw.js';
import type { Browser } from './pw.js';
import { makeRepo, scratch } from './repo.js';
import { ROOT, startStack, type Stack } from './stack.js';

export const PW = loadPlaywright();
export const AGENT: AgentKind = agentKind();
export const SHOTS = join(ROOT, 'tests/ui/screenshots');
export const WORKFLOWS = join(ROOT, 'tests/scenarios/workflows');
export const UI_WORKFLOWS = join(ROOT, 'tests/ui/workflows');

/** Why a file skips, or undefined when it runs: no Playwright, or a mock-only scenario on a real agent. */
export function skipReason(o: { real: boolean }): string | undefined {
  if (!PW.ok) return PW.why;
  if (AGENT === 'real' && !o.real) return 'this scenario scripts the agent, so it runs only on the mock agent';
  return undefined;
}

export interface Suite {
  stack: Stack;
  browser: Browser;
  mock: MockAgent;
  /** Repository name → absolute folder. */
  repos: Record<string, string>;
  /** A person in a fresh browser profile on this stack. */
  person(width?: number): Promise<App>;
}

/** Starts a stack for this file before its tests and stops it after them. */
export function useSuite(name: string, o: { repos: Readonly<Record<string, Readonly<Record<string, string>>>>; mock?: MockScript }): Suite {
  const s: Partial<Suite> & { apps: App[] } = { apps: [] };
  beforeAll(async () => {
    if (!PW.ok) return;
    const dir = scratch(name);
    const repoDir = join(dir, 'repos');
    mkdirSync(repoDir, { recursive: true });
    const repos: Record<string, string> = {};
    for (const [r, files] of Object.entries(o.repos)) repos[r] = makeRepo(repoDir, r, files);
    const mock = new MockAgent(dir, o.mock ?? {});
    const stack = await startStack({ repos: Object.values(repos), dataDir: join(dir, 'data'), agent: AGENT, mockScript: mock.scriptPath });
    const browser = await PW.pw.chromium.launch();
    const shots = join(SHOTS, name);
    mkdirSync(shots, { recursive: true });
    Object.assign(s, {
      stack,
      browser,
      mock,
      repos,
      person: async (width?: number) => {
        const app = await App.open(browser, stack.url, shots, width);
        s.apps.push(app);
        return app;
      },
    });
  }, 180_000);
  afterAll(async () => {
    for (const a of s.apps) await a.close().catch(() => undefined);
    await s.browser?.close();
    await s.stack?.close();
  }, 60_000);
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new Error(`The suite has no ${what}: its stack did not start.`);
    return v;
  };
  return {
    get stack() {
      return need(s.stack, 'stack');
    },
    get browser() {
      return need(s.browser, 'browser');
    },
    get mock() {
      return need(s.mock, 'mock agent');
    },
    get repos() {
      return need(s.repos, 'repositories');
    },
    person: (width?: number) => need(s.person, 'browser')(width),
  };
}

/**
 * Answers the browser logs as errors although they are the app working as designed. Not defects:
 * nothing here is ever removed for a fix.
 */
export const BY_DESIGN: readonly { re: RegExp; why: string }[] = [
  {
    re: /^POST \/__flowbench\/gateway\/v1\/registry → 422: .*"code":"refused".*is taken/,
    why: 'two tabs boot on an empty Registry at once and both make the example as p1: ids are never reused, so the Registry refuses one and that tab opens the project the other made (bootRegistry)',
  },
  {
    re: /^POST \/__flowbench\/gateway\/v1\/registry → 422: .*"code":"refused".*already exists\. Pick another name/,
    why: 'two people open the example (a name nobody typed) at once and both pick the same free name: names are unique (G17), so the Registry refuses one and the web takes the free name it suggests (createProject freeName)',
  },
];

/** The errors the page logged that no by-design answer explains. */
export function unexpected(errors: readonly string[]): string[] {
  return errors.filter((e) => !BY_DESIGN.some((k) => k.re.test(e)));
}
