/**
 * The compose smoke test (ADR-0032): the shipped compose.yaml, built from this checkout, runs one
 * real run end to end through the Gateway, the way a person's tools reach it from this machine.
 *
 * 1. A fresh git repository and the mock ACP agent's behaviour file go in a folder that becomes
 *    FLOWBENCH_REPOS_DIR; the engine and the Assistant run the mock agent (no model, no cost).
 * 2. `docker compose up --build --wait`: every service healthy, each running as the repositories
 *    folder's owner (no chmod), none's environment readable by that user (ADR-0040, ADR-0054), and
 *    no process but compose's init left as root (the images run built JavaScript).
 * 3. Through the published Gateway: sign in with the web token the Gateway issued, create the mini
 *    project (the Compiler compiles it inside the Gateway), start v1 on the repository, follow
 *    the events (answering the gate) until the run ends; it must end in success.
 * 4. The web app's door answers as the person (web container → Gateway container), and the Run
 *    dialog works through it (ADR-0033): the page's requests reach the web container from Docker's
 *    network, so the studio answers them only as the Gateway passes them on, with a launch grant.
 *    It lists the repository, plans, dresses, commits and preflights it, and starts a run that ends
 *    in success; the studio's own route still refuses the page.
 * 5. Down and up again, keeping the volumes: the run, its events and the project are all still
 *    there (each service's data lives in its own volume).
 * 6. Down, removing the volumes.
 *
 * Run: npx tsx tests/docker/smoke.ts (Docker with compose v2). FB_SMOKE_KEEP=1 leaves it up.
 * Each wait is bounded (compose's --wait, the run's limit); nothing sleeps for a guessed time.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSkipped, ok, type EngineEvent } from '@flowbench/contracts';
import { GatewayClient } from '@flowbench/gateway-client';
import { openOf } from '@flowbench/testkit';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const PROJECT = `fbsmoke${String(process.pid)}`;
const GATEWAY_PORT = process.env['FB_SMOKE_GATEWAY_PORT'] ?? '17430';
const WEB_PORT = process.env['FB_SMOKE_WEB_PORT'] ?? '15180';
/** The longest a run may take here; past it the test fails, naming where the run was. */
const RUN_LIMIT_MS = 180_000;

function step(what: string): void {
  process.stdout.write(`\n── ${what}\n`);
}
function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Smoke test failed: ${what}`);
  process.stdout.write(`   ✓ ${what}\n`);
}

// 1. the repository the run works in, and the mock agent's script, in the repos folder
const reposDir = mkdtempSync(join(tmpdir(), 'fb-smoke-'));
const repo = join(reposDir, 'notes');
mkdirSync(repo);
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@flowbench.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), '# Notes\n');
git('add', '.');
git('commit', '-qm', 'first');
const base = git('rev-parse', 'HEAD');
mkdirSync(join(reposDir, '.mock'));
writeFileSync(join(reposDir, '.mock', 'script.json'), JSON.stringify({ default: [{ say: 'Wrote the note.', write: 'outputs', usage: { inputTokens: 1200, outputTokens: 300 } }] }));
// no chmod: the containers become the folder's owner (ADR-0054), whatever uid it is (a CI runner
// is 1001). Only a test run as root needs one: a root-owned folder means the image's user, never root.
const OWNER = `${String(process.getuid?.() ?? 1000)}:${String(process.getgid?.() ?? 1000)}`;
if (OWNER.startsWith('0:')) execFileSync('chmod', ['-R', 'a+rwX', reposDir]);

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
  FLOWBENCH_PERSON: 'smoke',
};
const compose = (...args: string[]): string => execFileSync('docker', ['compose', '-f', join(ROOT, 'compose.yaml'), ...args], { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });

/** As the service's user: tries to read the service process's environment (the agents' view). */
const ENVIRON_CHECK = `for p in /proc/[0-9]*; do pid=\${p#/proc/}; [ "$pid" = "$$" ] && continue; [ "$(stat -c %U $p 2>/dev/null)" = node ] || continue; tr '\\0' ' ' < $p/cmdline | grep -q '^node packages/stack/dist/' || continue; if cat $p/environ > /dev/null 2>&1; then echo "readable pid $pid"; else echo "not readable pid $pid"; fi; break; done`;

/** Every process but PID 1 (compose's init) that is not the image's user: "pid command" lines. */
const ROOT_PROCS = `for p in /proc/[0-9]*; do pid=\${p#/proc/}; [ "$pid" = 1 ] && continue; u=$(stat -c %U $p 2>/dev/null) || continue; [ "$u" = node ] && continue; echo "$pid $(tr '\\0' ' ' < $p/cmdline 2>/dev/null)"; done`;

/** How long the published port may take to reach the Gateway after compose says it is healthy. */
const PUBLISH_LIMIT_MS = 60_000;

/**
 * The Gateway's /readyz through the published port. Compose's --wait proves the container healthy
 * from inside; the host's port forward can lag behind it, so this waits for it, bounded.
 */
async function reachable(url: string): Promise<void> {
  const until = Date.now() + PUBLISH_LIMIT_MS;
  for (;;) {
    try {
      const r = await fetch(`${url}/readyz`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return;
    } catch {
      /* not forwarded yet */
    }
    if (Date.now() > until) throw new Error(`The Gateway did not answer on ${url} within ${String(PUBLISH_LIMIT_MS / 1000)} s of being healthy.`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function signedIn(): Promise<GatewayClient> {
  const url = `http://127.0.0.1:${GATEWAY_PORT}`;
  await reachable(url);
  const token = compose('exec', '-T', 'gateway', 'cat', '/data/web-token/web.token').trim();
  const s = await new GatewayClient({ url, client: 'cli' }).signIn(token);
  if (!s.ok) throw new Error(`Sign-in refused: ${s.error.message}`);
  const session = s.value.session;
  return new GatewayClient({ url, client: 'cli', session: () => session });
}

async function allEvents(c: GatewayClient, runId: string): Promise<EngineEvent[]> {
  const out: EngineEvent[] = [];
  for (let seq = 0; ; ) {
    const page = await c.events(runId, seq, 1000);
    if (!page.ok) throw new Error(`Events refused: ${page.error.message}`);
    for (const e of page.value.events) if (!isSkipped(e)) out.push(e);
    seq = page.value.events.at(-1)?.seq ?? seq;
    if (page.value.events.length === 0 || seq >= page.value.last) return out;
  }
}

const WEB = (): string => `http://127.0.0.1:${WEB_PORT}`;

/** One Run dialog call, as the page makes it: through the web door, naming its client. */
async function dialog(method: 'GET' | 'POST', route: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(`${WEB()}/__flowbench/gateway/v1/launch${route}`, {
    method,
    headers: { 'flowbench-client': 'web', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(120_000),
  });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
}

/** 4: the Run dialog end to end through the Gateway; the started run's id. */
async function runDialog(doc: unknown): Promise<string> {
  const direct = await fetch(`${WEB()}/__flowbench/claude/runs/folders`);
  check(direct.status === 403, 'the studio\'s own route still refuses a request from off its machine');
  const folders = await dialog('GET', '/folders?project=mini');
  const list = (folders.json['folders'] ?? []) as Array<{ path?: string }>;
  check(folders.status === 200 && list.some((f) => f.path === '/repos/notes'), `the Run dialog lists the repository through the Gateway (${String(folders.status)} ${JSON.stringify(folders.json).slice(0, 300)})`);
  check(folders.json['canAdd'] === undefined, 'it offers no adding of folders from off the machine');
  check(folders.json['into'] === reposDir, `it offers adding repositories in the repositories folder (ADR-0044), shown as the host's folder, not /repos (${JSON.stringify(folders.json['into'])})`);
  check(list.some((f) => f.path === '/repos/notes' && (f as { shown?: string }).shown === join(reposDir, 'notes')), 'each repository is shown by its host path');
  const made = await dialog('POST', '/folders/create', { name: 'fresh' });
  check(made.status === 200 && made.json['ok'] === true, `a new repository is made in the repositories folder through the Gateway (${JSON.stringify(made.json).slice(0, 300)})`);
  const again = ((await dialog('GET', '/folders?project=mini')).json['folders'] ?? []) as Array<{ path?: string; git?: { repo?: boolean } }>;
  check(again.some((f) => f.path === '/repos/fresh' && f.git?.repo === true), 'the new repository is listed at once, with no restart');
  const adding = await fetch(`${WEB()}/__flowbench/claude/runs/folders/adding`);
  check(adding.status === 200 && ((await adding.json()) as { canAdd?: boolean }).canAdd === undefined, 'asked directly, the studio says nothing can be added from here');
  const planned = await dialog('POST', '/launch/plan', { project: 'mini', workflow: 'main', version: 1, doc, folder: '/repos/notes' });
  const plan = planned.json['plan'] as { ok?: boolean; token?: string; settings?: unknown[] } | undefined;
  check(planned.status === 200 && plan?.ok === true && typeof plan.token === 'string', `the Run dialog plans the launch (${JSON.stringify(planned.json).slice(0, 600)})`);
  const launched = await dialog('POST', '/launch', { token: plan?.token, inputs: { request: 'Another note, from the Run dialog.' } });
  check(launched.status === 200 && launched.json['ok'] === true && typeof launched.json['rid'] === 'string', `the Run dialog dresses, commits, preflights and starts the run (${JSON.stringify(launched.json).slice(0, 1200)})`);
  return String(launched.json['rid']);
}

/** Follows a run to its end, answering every question; it must end in success. */
async function until(c: GatewayClient, runId: string): Promise<void> {
  const answered = new Set<string>();
  const events: EngineEvent[] = [];
  const stream = c.stream(runId, 0, AbortSignal.timeout(RUN_LIMIT_MS));
  while (openOf(events).ended === undefined) {
    const next = await stream.next();
    if (next.done === true) throw new Error(`The stream of ${runId} ended before the run did (${next.value.ok ? 'closed' : next.value.error.message}); last events: ${events.slice(-5).map((e) => e.type).join(', ')}`);
    if (!isSkipped(next.value)) events.push(next.value);
    for (const q of openOf(events).items)
      if (!answered.has(q.item)) {
        answered.add(q.item);
        await c.command(runId, `answer-${runId}-${q.item}`, 'answer', { item: q.item, answer: q.answers.includes('approve') ? 'approve' : (q.answers[0] ?? 'Yes.') });
      }
  }
  await stream.return(ok(null));
  if (openOf(events).ended !== 'success') throw new Error(`Smoke test failed: run ${runId} ended ${String(openOf(events).ended)}; last events: ${events.slice(-5).map((e) => e.type).join(', ')}`);
}

async function main(): Promise<void> {
  try {
    step('2. docker compose up --build --wait');
    compose('up', '-d', '--build', '--wait', '--wait-timeout', '300');
    check(true, 'every service is healthy');
    // the user is the folder's owner (root runs as the image's user), and each service changed
    // user itself: its environment (tokens) is not readable by what it starts as that user
    const want = OWNER.startsWith('0:') ? undefined : OWNER;
    for (const svc of ['engine', 'assistant', 'gateway', 'web']) {
      const ids = compose('exec', '-T', svc, 'sh', '-c', 'echo "$(id -u node):$(id -g node)"').trim();
      check(want === undefined || ids === want, `${svc} runs as the repositories folder's owner (${ids})`);
      const seen = compose('exec', '-T', '-u', 'node', svc, 'sh', '-c', ENVIRON_CHECK).trim();
      check(/^not readable pid \d+$/.test(seen), `${svc}'s environment is not readable by its own user (${seen})`);
      // the images run built JavaScript: nothing (no tsx, esbuild or Vite) stays root after the drop
      const root = compose('exec', '-T', '-u', 'node', svc, 'sh', '-c', ROOT_PROCS).trim();
      check(root === '', `every process in ${svc} but its init runs as its user${root ? ` (root: ${root})` : ''}`);
    }

    step('3. one run end to end through the Gateway');
    const c = await signedIn();
    const me = await c.me();
    check(me.ok && me.value.person === 'smoke', 'the Gateway knows the person its web token names');
    const doc: unknown = JSON.parse(readFileSync(join(ROOT, 'examples/dogfood/mini.workflow.json'), 'utf8'));
    const made = await c.projectCreate(`create-${PROJECT}`, { project: 'mini', name: 'Mini', doc, note: 'smoke' });
    check(made.ok, `the Registry makes the project, compiled by the Compiler${made.ok ? '' : `: ${made.error.message}`}`);
    const started = await c.start(`start-${PROJECT}`, { project: 'mini', version: 1, place: { repo: 'notes', base, branch: 'flowbench/run-smoke' }, inputs: { request: 'A note about containers.' }, params: {} });
    if (!started.ok) throw new Error(`The run did not start: ${started.error.message}`);
    const runId = started.value.runId;
    check(true, `the engine container started run ${runId}`);
    // the run's stream (SSE through the Gateway), answering each question, until the run ends
    const answered = new Set<string>();
    const events: EngineEvent[] = [];
    const signal = AbortSignal.timeout(RUN_LIMIT_MS);
    const stream = c.stream(runId, 0, signal);
    while (openOf(events).ended === undefined) {
      const next = await stream.next();
      if (next.done === true) throw new Error(`The run's stream ended before the run did (${next.value.ok ? 'closed' : next.value.error.message}); last events: ${events.slice(-5).map((e) => e.type).join(', ')}`);
      if (!isSkipped(next.value)) events.push(next.value);
      for (const q of openOf(events).items)
        if (!answered.has(q.item)) {
          answered.add(q.item);
          const a = await c.command(runId, `answer-${q.item}`, 'answer', { item: q.item, answer: q.answers.includes('approve') ? 'approve' : (q.answers[0] ?? 'Yes.') });
          check(a.ok, `answered the ${q.kind} ${q.item}`);
        }
    }
    await stream.return(ok(null));
    check(openOf(events).ended === 'success', `the run ended in success (${String(events.length)} events)`);
    check(events.some((e) => e.type === 'EffectDone'), 'the agent turn ran in the engine container (mock ACP agent)');

    step('4. the web app reaches the Gateway as the person');
    const web = await fetch(`http://127.0.0.1:${WEB_PORT}/__flowbench/gateway/v1/me`, { headers: { 'flowbench-client': 'web' } });
    check(web.status === 200 && ((await web.json()) as { person?: string }).person === 'smoke', 'the web door answers as the person');
    const runId2 = await runDialog(doc);
    await until(c, runId2);
    check(true, `the run the Run dialog started (${runId2}) ended in success`);

    step('5. down and up again: every service keeps its data in its own volume');
    compose('down');
    compose('up', '-d', '--wait', '--wait-timeout', '300');
    const again = await signedIn();
    const kept = await allEvents(again, runId);
    check(kept.length === events.length && openOf(kept).ended === 'success', 'the engine kept the run and its events');
    const project = await again.projectGet('mini');
    check(project.ok, 'the Registry kept the project');
  } catch (e) {
    process.stderr.write(`\n${e instanceof Error ? e.message : String(e)}\n`);
    try {
      process.stderr.write(compose('logs', '--no-color', '--tail', '200'));
    } catch {
      /* the logs are a help, not the result */
    }
    process.exitCode = 1;
  } finally {
    if (process.env['FB_SMOKE_KEEP'] === '1') process.stdout.write(`\nLeft up as compose project ${PROJECT} (FB_SMOKE_KEEP=1); repos in ${reposDir}.\n`);
    else {
      step('6. down, removing the volumes');
      compose('down', '-v');
    }
  }
}

await main();
if (process.exitCode === undefined) process.stdout.write('\nSmoke test passed.\n');
