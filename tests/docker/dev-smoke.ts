/**
 * The dev-mode smoke test (docs/docker.md, compose.dev.yaml): an edit on this machine reaches the
 * running containers with no rebuild.
 *
 * 1. `docker compose -f compose.yaml -f compose.dev.yaml watch`, on the mock agent; the Gateway answers.
 * 2. A comment is appended to a Gateway source file: `watch` copies it into the containers, and
 *    docker/dev-run.mjs restarts the Gateway (it says `listening` once more) and it answers again.
 * 3. The web app's container has the edited file too (Vite serves what is there), and the next
 *    request through its Gateway door loads its server-side code again (ADR-0055).
 * 4. A comment is appended to packages/contracts, twice: the engine, the Gateway and the Assistant
 *    each start again both times (QA P14-1: compose watch replaces a synced file).
 * 5. The files are put back; everything stops and its volumes are removed.
 *
 * Run: npx tsx tests/docker/dev-smoke.ts. Each wait is bounded and names what it waited for.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const PROJECT = `fbdev${String(process.pid)}`;
const GATEWAY_PORT = process.env['FB_SMOKE_GATEWAY_PORT'] ?? '17431';
const WEB_PORT = process.env['FB_SMOKE_WEB_PORT'] ?? '15181';
/** Building the images and starting: the first wait. */
const START_LIMIT_MS = 900_000;
/** From an edit to the restarted service answering. */
const RELOAD_LIMIT_MS = 120_000;
const EDITED = join(ROOT, 'packages/gateway/src/index.ts');
/** A shared package every service imports (QA P14-1): a change to it restarts each of them, every time. */
const SHARED = join(ROOT, 'packages/contracts/src/engine.ts');

function step(what: string): void {
  process.stdout.write(`\n── ${what}\n`);
}
function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Dev smoke test failed: ${what}`);
  process.stdout.write(`   ✓ ${what}\n`);
}

const reposDir = mkdtempSync(join(tmpdir(), 'fb-dev-'));
mkdirSync(join(reposDir, '.mock'));
writeFileSync(join(reposDir, '.mock', 'script.json'), JSON.stringify({ default: [{ say: 'ok' }] }));
// no chmod: the containers become the folder's owner (ADR-0054); only a test run as root needs one
if (process.getuid?.() === 0) execFileSync('chmod', ['-R', 'a+rwX', reposDir]);
const agent = JSON.stringify({ command: 'node', args: ['/app/packages/testkit/src/acp/mock-agent.mjs'], env: { FB_MOCK_SCRIPT: '/repos/.mock/script.json' } });
const env: NodeJS.ProcessEnv = {
  ...process.env,
  COMPOSE_PROJECT_NAME: PROJECT,
  FLOWBENCH_REPOS_DIR: reposDir,
  FLOWBENCH_ENGINE_AGENT: agent,
  FLOWBENCH_ASSISTANT_AGENT: agent,
  FLOWBENCH_GATEWAY_PUBLISH: GATEWAY_PORT,
  FLOWBENCH_WEB_PUBLISH: WEB_PORT,
};
const FILES = ['-f', join(ROOT, 'compose.yaml'), '-f', join(ROOT, 'compose.dev.yaml')];
const compose = (...args: string[]): string => execFileSync('docker', ['compose', ...FILES, ...args], { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

/** Waits until `ok()` holds, checking twice a second, at most `limitMs`; the error names `what`. */
async function until(what: string, limitMs: number, ok: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + limitMs;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`${what}: not within ${String(limitMs / 1000)} s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}
const answers = async (): Promise<boolean> => {
  try {
    return (await fetch(`http://127.0.0.1:${GATEWAY_PORT}/readyz`, { signal: AbortSignal.timeout(5000) })).ok;
  } catch {
    return false;
  }
};
const listenedBy = (service: string): number => compose('logs', '--no-color', service).split('\n').filter((l) => l.includes('"what":"listening"')).length;
const listened = (): number => listenedBy('gateway');

const original = readFileSync(EDITED, 'utf8');
const sharedOriginal = readFileSync(SHARED, 'utf8');
const watch = spawn('docker', ['compose', ...FILES, 'watch'], { cwd: ROOT, env, stdio: ['ignore', 'inherit', 'inherit'] });
let failed = false;
try {
  step('1. docker compose watch (dev mode)');
  await until('the Gateway answers in dev mode', START_LIMIT_MS, answers);
  check(true, 'every service started; the Gateway answers');
  await until('compose watch is watching', 60_000, () => Promise.resolve(compose('ps', '--format', '{{.Service}}').includes('web')));
  // the web app starts last: an edit made before its server has loaded its door (and so is watching
  // the sources) is not one it can see, so the edit waits for the door to answer
  await until('the web app\'s Gateway door answers', START_LIMIT_MS, async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${WEB_PORT}/__flowbench/gateway/v1/me`, { signal: AbortSignal.timeout(5000) });
      return (r.headers.get('content-type') ?? '').includes('json');
    } catch {
      return false;
    }
  });
  check(true, 'the web app answers through its Gateway door');

  step('2. an edit restarts the Gateway, with no rebuild');
  const before = listened();
  const stamp = `dev-smoke ${String(Date.now())}`;
  writeFileSync(EDITED, `${original}// ${stamp}\n`);
  await until('the Gateway restarted after the edit', RELOAD_LIMIT_MS, () => Promise.resolve(listened() > before));
  check(true, `the Gateway restarted (${String(before)} → ${String(listened())} starts)`);
  await until('the Gateway answers after its restart', RELOAD_LIMIT_MS, answers);
  check(true, 'the Gateway answers again');

  step('3. the web app has the edit too, and its server code is loaded again (ADR-0055)');
  check(compose('exec', '-T', 'web', 'cat', '/app/packages/gateway/src/index.ts').includes(stamp), 'the edited file is in the web container');
  const reloaded = (): number => compose('logs', '--no-color', 'web').split('\n').filter((l) => l.includes('server code changed; loaded it again')).length;
  const loads = reloaded();
  // the next request through the web app's Gateway door finds its server code stale and loads it again
  await until('the web app loaded its server code again', RELOAD_LIMIT_MS, async () => {
    try {
      await fetch(`http://127.0.0.1:${WEB_PORT}/__flowbench/gateway/v1/me`, { signal: AbortSignal.timeout(5000) });
    } catch {
      /* the door may refuse while the Gateway restarts; the log says whether the code was loaded */
    }
    return reloaded() > loads;
  });
  check(true, 'the web app\'s server-side code (Gateway door, Run dialog) runs the edit, with no restart by hand');

  step('4. a change to the contracts restarts every service that imports them, every time (QA P14-1)');
  // twice: compose watch replaces the file it syncs, and a watch on the file itself saw only the first
  for (const round of [1, 2]) {
    const was = { engine: listenedBy('engine'), gateway: listenedBy('gateway'), assistant: listenedBy('assistant') };
    writeFileSync(SHARED, `${sharedOriginal}// dev-smoke contracts ${String(round)} ${String(Date.now())}\n`);
    for (const service of ['engine', 'gateway', 'assistant'] as const) {
      await until(`the ${service} restarted after contracts change ${String(round)}`, RELOAD_LIMIT_MS, () => Promise.resolve(listenedBy(service) > was[service]));
    }
    check(true, `contracts change ${String(round)}: the engine, the Gateway and the Assistant each started again`);
    await until('the Gateway answers after its restart', RELOAD_LIMIT_MS, answers);
  }
} catch (e) {
  failed = true;
  process.stderr.write(`\n${e instanceof Error ? e.message : String(e)}\n`);
  try {
    process.stderr.write(compose('logs', '--no-color', '--tail', '100'));
  } catch {
    /* the logs are a help, not the result */
  }
} finally {
  step('5. put the files back, stop, remove the volumes');
  writeFileSync(EDITED, original);
  writeFileSync(SHARED, sharedOriginal);
  watch.kill('SIGINT');
  compose('down', '-v');
}
if (failed) process.exitCode = 1;
else process.stdout.write('\nDev smoke test passed.\n');
