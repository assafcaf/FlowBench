/**
 * Every screen on containers: the shipped compose.yaml, built from this checkout, and a real browser
 * that walks the web app the way a person does, on http://127.0.0.1:<web port>. It fails on any
 * sign that a screen still needs the developer's server (a dev-server message, a refused or failed
 * request, an error in the console or the page), so whatever works with `npm run app` must work
 * here too.
 *
 * 1. A repository and the mock ACP agent's behaviour (FB_MOCK_SCRIPT) in a fresh repositories
 *    folder; the engine and the Assistant run the mock agent (no model, no cost). It offers two
 *    models, and answers Find's question with a pick.
 * 2. `docker compose up --build --wait` (FB_SCREENS_NO_BUILD=1: the images are already built).
 * 3. Through the Gateway: the mini project, and one run of it to its end, so the run screens have one.
 * 4. In Chromium, each screen in turn: projects, the project's home, the editor and its Assistant
 *    (a message and its answer), the Library, an agent, Compile, Dress, project settings, versions,
 *    one version, runs and the Run dialog (it lists the repository through the Gateway), the run,
 *    its review, Assistant settings (the agent checked, a model saved for the person, read back
 *    from the service), and Find (the Assistant's pick). A screenshot of each goes to
 *    FB_SCREENS_SHOTS (default tests/docker/screens/).
 * 5. Down, removing the volumes (FB_SCREENS_KEEP=1 leaves it up).
 *
 * Run: npx tsx tests/docker/screens.ts (Docker with compose v2, and Playwright: NODE_PATH=$(npm root -g)).
 * Every wait is bounded and waits on what the page shows, never on a guessed time.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSkipped, ok, type EngineEvent } from '@flowbench/contracts';
import { AssistantClient, GatewayClient } from '@flowbench/gateway-client';
import { openOf } from '@flowbench/testkit';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const PROJECT = `fbscreens${String(process.pid)}`;
const GATEWAY_PORT = process.env['FB_SCREENS_GATEWAY_PORT'] ?? '17440';
const WEB_PORT = process.env['FB_SCREENS_WEB_PORT'] ?? '15190';
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const SHOTS = process.env['FB_SCREENS_SHOTS'] ?? join(ROOT, 'tests', 'docker', 'screens');
/** The longest the setup run may take. */
const RUN_LIMIT_MS = 180_000;
/** The longest one screen may take to show what it is checked for (Vite compiles a page's modules on first load). */
const SCREEN_MS = 120_000;
/** The longest the published ports may take to answer after compose says the services are healthy. */
const PUBLISH_LIMIT_MS = 60_000;

/**
 * Words that mean a screen still assumes the developer's server, or failed. None may show on any
 * screen while every service is up.
 */
export const FORBIDDEN = [/npm run dev/i, /dev server/i, /local server/i, /local app/i, /only answers this machine/i, /does not answer/i, /not reachable/i, /something went wrong/i];

function step(what: string): void {
  process.stdout.write(`\n── ${what}\n`);
}
function check(cond: boolean, what: string): void {
  if (!cond) throw new Error(`Screens test failed: ${what}`);
  process.stdout.write(`   ✓ ${what}\n`);
}

/* ───────── Playwright, as the other browser tests reach it (NODE_PATH) ───────── */

interface Locator {
  first(): Locator;
  click(): Promise<void>;
  fill(v: string): Promise<void>;
  selectOption(v: string): Promise<unknown>;
  waitFor(o: { state?: 'visible' | 'attached'; timeout?: number }): Promise<void>;
  textContent(): Promise<string | null>;
  count(): Promise<number>;
  getAttribute(name: string): Promise<string | null>;
}
interface Page {
  goto(url: string, o?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  locator(sel: string, o?: { hasText?: string | RegExp }): Locator;
  getByRole(role: string, o?: { name?: string | RegExp; exact?: boolean }): Locator;
  on(ev: 'console', f: (m: { type(): string; text(): string; location(): { url?: string } }) => void): void;
  on(ev: 'pageerror', f: (e: Error) => void): void;
  on(ev: 'response', f: (r: { status(): number; url(): string; request(): { method(): string } }) => void): void;
  on(ev: 'requestfailed', f: (r: { url(): string; failure(): { errorText: string } | null }) => void): void;
  keyboard: { press(k: string): Promise<void> };
  innerText(sel: string): Promise<string>;
  screenshot(o: { path: string; fullPage?: boolean }): Promise<unknown>;
  waitForFunction(f: string, arg?: unknown, o?: { timeout?: number }): Promise<unknown>;
  evaluate<T>(f: string): Promise<T>;
}
interface Browser {
  newPage(o: { viewport: { width: number; height: number }; deviceScaleFactor?: number }): Promise<Page>;
  close(): Promise<void>;
}
interface PW {
  chromium: { launch(o?: { executablePath?: string }): Promise<Browser> };
}

function playwright(): PW {
  try {
    return createRequire(import.meta.url)('playwright') as PW;
  } catch {
    throw new Error('Playwright is not installed: npm i -g playwright && npx playwright install chromium, then NODE_PATH=$(npm root -g).');
  }
}

/* ───────── 1. the repositories folder and the mock agent ───────── */

const reposDir = mkdtempSync(join(tmpdir(), 'fb-screens-'));
const repo = join(reposDir, 'notes');
mkdirSync(repo);
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=screens', '-c', 'user.email=screens@flowbench.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), '# Notes\n');
git('add', '.');
git('commit', '-qm', 'first');
const base = git('rev-parse', 'HEAD');
mkdirSync(join(reposDir, '.mock'));
/** Find's question is answered with a pick of the one workflow (`<project>/<workflow>`); everything else writes its outputs. */
const PICK_WHY = 'It writes the note you asked for.';
writeFileSync(
  join(reposDir, '.mock', 'script.json'),
  JSON.stringify({
    models: ['mock-standard', 'mock-fast'],
    rules: [{ match: 'Pick the workflows that best fit a use case', turns: [{ say: JSON.stringify({ picks: [{ key: 'mini/main', why: PICK_WHY }] }) }] }],
    default: [{ say: 'Done.', write: 'outputs', usage: { inputTokens: 1200, outputTokens: 300 } }],
  }),
);
// no chmod: the containers become the folder's owner (ADR-0054); only a test run as root needs one
if (process.getuid?.() === 0) execFileSync('chmod', ['-R', 'a+rwX', reposDir]);

const agent = JSON.stringify({ command: 'node', args: ['/app/packages/testkit/src/acp/mock-agent.mjs'], env: { FB_MOCK_SCRIPT: '/repos/.mock/script.json' } });
const env: NodeJS.ProcessEnv = {
  ...process.env,
  COMPOSE_PROJECT_NAME: PROJECT,
  FLOWBENCH_REPOS_DIR: reposDir,
  FLOWBENCH_ENGINE_REPOS: JSON.stringify({ notes: '/repos/notes' }),
  FLOWBENCH_ENGINE_AGENT: agent,
  FLOWBENCH_ASSISTANT_AGENT: agent,
  FLOWBENCH_GATEWAY_PUBLISH: GATEWAY_PORT,
  FLOWBENCH_WEB_PUBLISH: WEB_PORT,
  FLOWBENCH_PERSON: 'screens',
};
const compose = (...args: string[]): string => execFileSync('docker', ['compose', '-f', join(ROOT, 'compose.yaml'), ...args], { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });

async function answers(url: string): Promise<void> {
  const until = Date.now() + PUBLISH_LIMIT_MS;
  for (;;) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return;
    } catch {
      /* not forwarded yet */
    }
    if (Date.now() > until) throw new Error(`${url} did not answer within ${String(PUBLISH_LIMIT_MS / 1000)} s of the services being healthy.`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function signedIn(): Promise<{ c: GatewayClient; a: AssistantClient }> {
  const url = `http://127.0.0.1:${GATEWAY_PORT}`;
  await answers(`${url}/readyz`);
  const token = compose('exec', '-T', 'gateway', 'cat', '/data/web-token/web.token').trim();
  const s = await new GatewayClient({ url, client: 'cli' }).signIn(token);
  if (!s.ok) throw new Error(`Sign-in refused: ${s.error.message}`);
  const session = s.value.session;
  return { c: new GatewayClient({ url, client: 'cli', session: () => session }), a: new AssistantClient({ url, client: 'cli', session: () => session }) };
}

/** 3: the mini project, and one run of it to its end. */
async function seed(c: GatewayClient): Promise<string> {
  const doc: unknown = JSON.parse(readFileSync(join(ROOT, 'examples/dogfood/mini.workflow.json'), 'utf8'));
  const made = await c.projectCreate(`create-${PROJECT}`, { project: 'mini', name: 'Mini', doc, note: 'screens' });
  check(made.ok, `the mini project is made${made.ok ? '' : `: ${made.error.message}`}`);
  const started = await c.start(`start-${PROJECT}`, { project: 'mini', version: 1, place: { repo: 'notes', base, branch: 'flowbench/run-screens' }, inputs: { request: 'A note about screens.' }, params: {} });
  if (!started.ok) throw new Error(`The run did not start: ${started.error.message}`);
  const runId = started.value.runId;
  const answered = new Set<string>();
  const events: EngineEvent[] = [];
  const stream = c.stream(runId, 0, AbortSignal.timeout(RUN_LIMIT_MS));
  while (openOf(events).ended === undefined) {
    const next = await stream.next();
    if (next.done === true) throw new Error(`The run's stream ended before the run did; last events: ${events.slice(-5).map((e) => e.type).join(', ')}`);
    if (!isSkipped(next.value)) events.push(next.value);
    for (const q of openOf(events).items)
      if (!answered.has(q.item)) {
        answered.add(q.item);
        await c.command(runId, `answer-${q.item}`, 'answer', { item: q.item, answer: q.answers.includes('approve') ? 'approve' : (q.answers[0] ?? 'Yes.') });
      }
  }
  await stream.return(ok(null));
  check(openOf(events).ended === 'success', `run ${runId} ended in success`);
  return runId;
}

/* ───────── 4. the screens ───────── */

/** What went wrong in the page since the last screen: console errors, page errors, refused or failed requests. */
class Watch {
  problems: string[] = [];
  constructor(p: Page) {
    p.on('console', (m) => {
      if (m.type() === 'error') this.problems.push(`console: ${m.text().slice(0, 300)}`);
    });
    p.on('pageerror', (e) => this.problems.push(`page error: ${e.message.slice(0, 300)}`));
    p.on('response', (r) => {
      // every call the page makes to its own origin must succeed while every service is up
      if (r.url().startsWith(WEB) && r.status() >= 400) this.problems.push(`${r.request().method()} ${r.url().slice(WEB.length)} answered ${String(r.status())}`);
    });
    p.on('requestfailed', (r) => {
      const why = r.failure()?.errorText ?? 'failed';
      // a stream the page closes when it moves on is not a failure
      if (r.url().startsWith(WEB) && why !== 'net::ERR_ABORTED') this.problems.push(`${r.url().slice(WEB.length)} failed: ${why}`);
    });
  }
  take(): string[] {
    return this.problems.splice(0);
  }
}

interface Screen {
  name: string;
  hash: string;
  /** What shows once the screen is ready (a CSS selector, with text when given). */
  ready: { sel: string; text?: string | RegExp };
  /** What the test then does on it, checking as it goes. */
  act?: (p: Page) => Promise<void>;
}

async function visit(p: Page, w: Watch, s: Screen): Promise<void> {
  await p.goto(`${WEB}/${s.hash}`, { waitUntil: 'domcontentloaded', timeout: SCREEN_MS });
  await p.locator(s.ready.sel, s.ready.text !== undefined ? { hasText: s.ready.text } : {}).first().waitFor({ state: 'visible', timeout: SCREEN_MS });
  if (s.act) await s.act(p);
  const text = await p.innerText('body');
  const said = FORBIDDEN.filter((re) => re.test(text)).map((re) => re.source);
  await p.screenshot({ path: join(SHOTS, `${s.name}.png`) });
  const problems = w.take();
  check(said.length === 0 && problems.length === 0, `${s.name} (${s.hash}) works${said.length || problems.length ? `: ${[...said.map((x) => `says /${x}/`), ...problems].join('; ')}` : ''}`);
}

/** Waits until the page's body says `text`. */
const shows = (p: Page, text: string): Promise<unknown> => p.waitForFunction('(t) => document.body.innerText.includes(t)', text, { timeout: SCREEN_MS });

async function screens(a: AssistantClient, runId: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const browser = await playwright().chromium.launch();
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const w = new Watch(p);
    const at = (rest: string) => `#/p/mini${rest}`;
    const list: Screen[] = [
      { name: '01-projects', hash: '#/projects', ready: { sel: 'main', text: 'Mini' } },
      { name: '02-home', hash: at(''), ready: { sel: 'main', text: 'Mini' } },
      {
        name: '03-editor-assistant',
        hash: at('/workflow/main'),
        ready: { sel: '.fb-ctog' },
        act: async (q) => {
          await q.locator('.fb-ctog').first().click();
          await q.getByRole('textbox', { name: 'Message' }).first().fill('What does this workflow do?');
          await q.getByRole('button', { name: 'Send' }).first().click();
          await shows(q, 'Done.');
          check(true, 'the editor\'s Assistant answers through the Assistant service');
          await q.locator('.fb-ctog').first().click();
        },
      },
      { name: '04-library', hash: at('/library'), ready: { sel: 'main' } },
      { name: '05-compile', hash: at('/compile'), ready: { sel: 'main' } },
      { name: '06-dress', hash: at('/dress'), ready: { sel: 'main' } },
      { name: '07-project-settings', hash: at('/settings'), ready: { sel: 'main' } },
      { name: '08-versions', hash: at('/versions'), ready: { sel: 'main', text: /v1/ } },
      { name: '09-version', hash: at('/versions/1'), ready: { sel: 'main' } },
      {
        name: '10-runs-and-run-dialog',
        hash: at('/runs'),
        ready: { sel: 'button.fb-btn.is-primary', text: /^Run$/ },
        act: async (q) => {
          await q.getByRole('button', { name: 'Run', exact: true }).first().click();
          await q.locator('[data-folder="/repos/notes"]').first().waitFor({ state: 'visible', timeout: SCREEN_MS });
          check(true, 'the Run dialog lists the repository through the Gateway');
          await shows(q, 'Clone a repository…');
          check(true, 'the Run dialog offers to add a repository in the repositories folder on containers (ADR-0044)');
          await q.locator('[data-folder="/repos/notes"]').first().click();
          await shows(q, 'v1 compiles');
          check(true, 'the plan compiles for the harness the engine\'s agent reads, as the engine says through the Gateway');
          await q.keyboard.press('Escape');
          await q.getByRole('button', { name: 'Inbox', exact: true }).first().click();
          await shows(q, 'Nothing needs you.');
          check(true, 'the Inbox answers through the Gateway');
          await q.keyboard.press('Escape');
        },
      },
      { name: '11-run', hash: at(`/runs/${encodeURIComponent(runId)}`), ready: { sel: 'main', text: /Done|Success|ended|finished/i } },
      { name: '12-run-review', hash: at(`/runs/${encodeURIComponent(runId)}/review`), ready: { sel: 'main' } },
      {
        name: '13-assistant-settings',
        hash: '#/settings',
        ready: { sel: '.fb-agent .x-state', text: 'Works' },
        act: async (q) => {
          await shows(q, 'flowbench-mock-agent');
          await q.getByRole('combobox', { name: 'Model' }).first().selectOption('mock-fast');
          await q.getByRole('button', { name: 'Save' }).first().click();
          await shows(q, 'Saved.');
          const kept = await a.settings();
          check(kept.ok && kept.value.model === 'mock-fast', 'the model is kept by the Assistant service for the person');
        },
      },
      {
        name: '14-find',
        hash: at(''),
        ready: { sel: 'main', text: 'Mini' },
        act: async (q) => {
          await q.keyboard.press('Control+k');
          await q.getByRole('combobox', { name: 'Describe what you want to do' }).first().fill('write a note');
          await q.locator('.fb-find .x-ask').first().click();
          await shows(q, PICK_WHY);
          check(true, 'Find\'s "Ask the assistant" picks through the Assistant service');
        },
      },
    ];
    for (const s of list) await visit(p, w, s);
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  try {
    step(`2. docker compose up${process.env['FB_SCREENS_NO_BUILD'] === '1' ? '' : ' --build'} --wait`);
    compose('up', '-d', ...(process.env['FB_SCREENS_NO_BUILD'] === '1' ? [] : ['--build']), '--wait', '--wait-timeout', '300');
    check(true, 'every service is healthy');
    step('3. a project and one run, through the Gateway');
    const { c, a } = await signedIn();
    const runId = await seed(c);
    await answers(WEB);
    step('4. every screen, in a browser');
    await screens(a, runId);
  } catch (e) {
    process.stderr.write(`\n${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    try {
      process.stderr.write(compose('logs', '--no-color', '--tail', '200'));
    } catch {
      /* the logs are a help, not the result */
    }
    process.exitCode = 1;
  } finally {
    if (process.env['FB_SCREENS_KEEP'] === '1') process.stdout.write(`\nLeft up as compose project ${PROJECT} (FB_SCREENS_KEEP=1); web ${WEB}; repos in ${reposDir}.\n`);
    else {
      step('5. down, removing the volumes');
      compose('down', '-v');
    }
  }
}

await main();
if (process.exitCode === undefined) process.stdout.write('\nEvery screen works on containers.\n');
