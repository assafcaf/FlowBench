/**
 * The harness smoke test (ADR-0043): one run whose agents run on two harnesses that are not Claude
 * Code, Codex then Pi, in the shipped compose.yaml with its shipped FLOWBENCH_ENGINE_AGENTS, built
 * from this checkout. It proves the engine image carries both agents, that the shipped config
 * starts them, gives each its role, its model and its tools, and that each one's work lands in the
 * run.
 *
 * No model is called: tests/docker/fake-model.mjs runs inside the engine container and plays the
 * model for both (OpenAI Responses for Codex, Chat Completions for Pi), and each agent is pointed
 * at it in its own home (`~/.codex/config.toml`, `~/.pi/agent/models.json`), the way a person
 * points them at a provider of their own.
 *
 * 1. A fresh git repository and the fake model in a folder that becomes FLOWBENCH_REPOS_DIR.
 * 2. `docker compose up --build --wait`; the agents' homes and the fake model set up in the engine.
 * 3. Through the Gateway: create a project whose `draft` step's agent runs on Codex and whose
 *    `polish` step's agent runs on Pi; start it through the Run dialog (which plans, dresses the
 *    repository with the compiled Codex and Pi files and starts it); follow it to success.
 * 4. What the fake model was sent: each agent's role text reached it, each under its own model,
 *    and each was offered its shell tool; each step's output in the run's checkout names who wrote it.
 * 4b. Hooks, per harness, as `HOOKS_HEADLESS` declares (QA P15-5): the polisher's compiled deny
 *    hook blocks a real tool call on Pi (in the run) and on Claude Code (its compiled agent, started
 *    over raw ACP in the run's checkout, given the Agent tool: the hook blocks its subagent's call
 *    too); Codex, given a deny hook of its own, runs the call anyway.
 *    If a harness update changes what it does with hooks, this goes red, and the declaration (and
 *    with it the compiler's T10) changes with it.
 * 5. Down, removing the volumes.
 *
 * Run: npx tsx tests/docker/harnesses.ts (Docker with compose v2). FB_SMOKE_KEEP=1 leaves it up.
 * Each wait is bounded (compose's --wait, the run's limit); nothing sleeps for a guessed time.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOKS_HEADLESS, isSkipped, ok, type EngineEvent } from '@flowbench/contracts';
import { GatewayClient } from '@flowbench/gateway-client';
import { openOf } from '@flowbench/testkit';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const PROJECT = `fbharness${String(process.pid)}`;
const GATEWAY_PORT = process.env['FB_SMOKE_GATEWAY_PORT'] ?? '17431';
const WEB_PORT = process.env['FB_SMOKE_WEB_PORT'] ?? '15181';
/** The longest the run may take here; past it the test fails, naming where the run was. */
const RUN_LIMIT_MS = 240_000;
/** How long the published port may take to reach the Gateway after compose says it is healthy. */
const PUBLISH_LIMIT_MS = 60_000;
/** Each agent's role carries one of these, so the test can find it in what the model was sent. */
const ROLE = { codex: 'ROLE-MARK-DRAFTER-7f3a', pi: 'ROLE-MARK-POLISHER-9c1e' } as const;
/** In a conversation, it has the fake model first call `touch hook-probe-<harness>`, which the deny hook below must block. */
const PROBE = 'HOOK-PROBE';
/** What the deny hook says when it blocks: the agent sees it as the call's result. */
const DENIED = 'HOOK-DENIED by the harness hook';
/** The deny hook's script: a PreToolUse hook reads the call as JSON on stdin; exit 2 blocks it (Claude Code's contract, which the Pi guard keeps). */
const DENY_PROBE = `input="$(cat)"\ncase "$input" in *hook-probe*) echo '${DENIED}' >&2; exit 2 ;; esac\nexit 0\n`;

function step(what: string): void {
  process.stdout.write(`\n── ${what}\n`);
}
function check(cond: boolean, what: string): void {
  if (!cond) throw new Error(`Harness test failed: ${what}`);
  process.stdout.write(`   ✓ ${what}\n`);
}

// 1. the repository, and the fake model where the engine container sees it (/repos/.fake)
const reposDir = mkdtempSync(join(tmpdir(), 'fb-harness-'));
const repo = join(reposDir, 'notes');
mkdirSync(repo);
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@flowbench.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), '# Notes\n');
git('add', '.');
git('commit', '-qm', 'first');
mkdirSync(join(reposDir, '.fake'));
copyFileSync(join(ROOT, 'tests/docker/fake-model.mjs'), join(reposDir, '.fake', 'fake-model.mjs'));
// no chmod: the containers become the folder's owner (ADR-0054); only a test run as root needs one
if (process.getuid?.() === 0) execFileSync('chmod', ['-R', 'a+rwX', reposDir]);

// the default agent and the Assistant's are the mock (this run has no Claude Code step); Codex and
// Pi come from compose.yaml's own FLOWBENCH_ENGINE_AGENTS, which is left unset here on purpose
const mock = JSON.stringify({ command: 'node', args: ['/app/packages/testkit/src/acp/mock-agent.mjs'], env: {} });
const env: NodeJS.ProcessEnv = {
  ...process.env,
  COMPOSE_PROJECT_NAME: PROJECT,
  FLOWBENCH_REPOS_DIR: reposDir,
  FLOWBENCH_ENGINE_REPOS: JSON.stringify({ notes: '/repos/notes' }),
  FLOWBENCH_ENGINE_AGENT: mock,
  FLOWBENCH_ASSISTANT_AGENT: mock,
  FLOWBENCH_GATEWAY_PUBLISH: GATEWAY_PORT,
  FLOWBENCH_WEB_PUBLISH: WEB_PORT,
  FLOWBENCH_PERSON: 'smoke',
  // Codex reads its provider's key from here (the fake model takes any)
  OPENAI_API_KEY: 'fake-key',
};
delete env['FLOWBENCH_ENGINE_AGENTS'];
const compose = (args: string[], input?: string): string =>
  execFileSync('docker', ['compose', '-f', join(ROOT, 'compose.yaml'), ...args], { cwd: ROOT, env, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
/** Writes `text` to `path` in the engine container, as the user the agents run as. */
const put = (path: string, text: string): void => {
  compose(['exec', '-T', '-u', 'node', 'engine', 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', 'put', path], text);
};

/** ACP's `authRequired` code (agent-acp AUTH_REQUIRED_CODE). */
const AUTH_REQUIRED_CODE = -32000;
/** Starts codex-acp, initializes it, asks for a session in /tmp, and prints the error code it answers (or "ok"). Raw ACP, no FlowBench code. */
const ACP_NEW_SESSION = `
const { spawn } = require('node:child_process');
const p = spawn('codex-acp', [], { stdio: ['pipe', 'pipe', 'ignore'] });
let buf = '';
const send = (id, method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
const end = (out) => { console.log(out); p.kill(); process.exit(0); };
p.on('exit', (code) => end('codex-acp exited ' + String(code)));
setTimeout(() => end('no answer'), 60000).unref();
p.stdout.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id === 1) send(2, 'session/new', { cwd: '/tmp', mcpServers: [] });
    if (m.id === 2) end(m.error ? String(m.error.code) : 'ok');
  }
});
send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
`;

/**
 * Raw ACP, no FlowBench code: starts an agent (argv: command, args as JSON, folder, session _meta as
 * JSON or '', extra env as JSON), opens a session in the folder (Codex in full-access mode, as the
 * shipped config sets it), allows what it asks, sends one prompt naming the hook probe, and prints
 * how the turn ended.
 */
const RAW_PROBE = `
const { spawn } = require('node:child_process');
const [cmd, args, cwd, meta, env, prompt] = process.argv.slice(1);
const p = spawn(cmd, JSON.parse(args), { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...JSON.parse(env) } });
let buf = '', err = '', n = 0;
const waiting = new Map();
p.stderr.on('data', (d) => (err += d));
const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const req = (method, params) => new Promise((res) => { const id = ++n; waiting.set(id, res); send({ id, method, params }); });
const end = (out) => { console.log(JSON.stringify({ ...out, err: err.slice(-1500) })); p.kill(); process.exit(0); };
setTimeout(() => end({ error: 'no answer in 180 s' }), 180000).unref();
p.on('exit', (code) => end({ error: 'it exited ' + String(code) }));
p.stdout.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.method === 'session/request_permission') {
      const o = m.params.options.find((x) => x.kind === 'allow_once' || x.kind === 'allow_always') ?? m.params.options[0];
      send({ id: m.id, result: { outcome: { outcome: 'selected', optionId: o.optionId } } });
    } else if (m.id !== undefined && m.method === undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
    else if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'not supported here' } });
  }
});
(async () => {
  await req('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const s = await req('session/new', { cwd, mcpServers: [], ...(meta !== '' ? { _meta: JSON.parse(meta) } : {}) });
  if (s.error) return end({ error: 'session/new: ' + s.error.message });
  const sid = s.result.sessionId;
  // no person to ask, and no model to judge: the mode that runs every call (each harness's own name)
  for (const o of s.result.configOptions ?? []) {
    const all = (o.options ?? []).map((x) => x.value).find((v) => v === 'full-access' || v === 'bypassPermissions');
    if (o.id === 'mode' && all !== undefined) await req('session/set_config_option', { sessionId: sid, configId: 'mode', value: all });
  }
  const r = await req('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: prompt }] });
  end({ stop: r.result?.stopReason ?? null, ...(r.error ? { error: r.error.message } : {}) });
})();
`;

const CODEX_CONFIG = `model = "fake-model"
model_provider = "fake"
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:18080/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
`;
const PI_MODELS = { providers: { fake: { baseUrl: 'http://127.0.0.1:18080/v1', api: 'openai-completions', apiKey: 'fake-key', models: [{ id: 'fake-model', name: 'fake-model', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } };
const PI_SETTINGS = { defaultProvider: 'fake', defaultModel: 'fake-model', quietStartup: true };

/** start → draft (Codex) → polish (Pi) → done. */
const doc = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'harnesses', version: '0.1.0', description: 'A draft on Codex, polished on Pi.' },
  params: [],
  library: {
    agents: [
      { name: 'drafter', description: 'Drafts a note', system: `${ROLE.codex}. You draft one short note.`, harness: 'codex', model: 'inherit', models: { codex: 'fake-model' }, tools: ['Read', 'Write', 'Bash'] },
      { name: 'polisher', description: 'Polishes a note', system: `${ROLE.pi}. ${PROBE}. You polish a note.`, harness: 'pi', model: 'inherit', models: { pi: 'fake-model' }, tools: ['Read', 'Write', 'Bash'], hooks: [{ event: 'PreToolUse', matcher: 'Bash', script: 'deny-probe' }] },
    ],
    skills: [],
    rules: [],
    artifacts: [
      { name: 'request', description: 'What the note is about', format: 'markdown' },
      { name: 'draft', description: 'The draft', format: 'markdown', path: '.work/runs/{run}/draft.md' },
      { name: 'final', description: 'The polished note', format: 'markdown', path: '.work/runs/{run}/final.md' },
    ],
    scripts: [{ name: 'deny-probe', description: 'Blocks any shell call that names hook-probe', runtime: 'bash', body: DENY_PROBE }],
  },
  workflows: [
    {
      id: 'main',
      name: 'Harnesses',
      description: 'Draft on Codex, polish on Pi.',
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'harnesses', outputs: [{ name: 'request', artifact: 'request' }] },
        { id: 'draft', kind: 'agent', name: 'Draft', agent: 'drafter', task: 'Draft the note.', inputs: [{ name: 'request', artifact: 'request' }], outputs: [{ name: 'draft', artifact: 'draft' }] },
        { id: 'polish', kind: 'agent', name: 'Polish', agent: 'polisher', task: 'Polish the draft.', inputs: [{ name: 'draft', artifact: 'draft' }], outputs: [{ name: 'final', artifact: 'final' }] },
        { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'final', artifact: 'final' }] },
      ],
      connections: [
        { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'draft', port: 'request' } },
        { id: 'c2', kind: 'handoff', from: { step: 'draft', port: 'draft' }, to: { step: 'polish', port: 'draft' } },
        { id: 'c3', kind: 'handoff', from: { step: 'polish', port: 'final' }, to: { step: 'done', port: 'final' } },
      ],
    },
  ],
  root: 'main',
};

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
  const token = compose(['exec', '-T', 'gateway', 'cat', '/data/web-token/web.token']).trim();
  const s = await new GatewayClient({ url, client: 'cli' }).signIn(token);
  if (!s.ok) throw new Error(`Sign-in refused: ${s.error.message}`);
  const session = s.value.session;
  return new GatewayClient({ url, client: 'cli', session: () => session });
}

/** One Run dialog call, as the page makes it: through the web door, naming its client. */
async function dialog(method: 'GET' | 'POST', route: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(`http://127.0.0.1:${WEB_PORT}/__flowbench/gateway/v1/launch${route}`, {
    method,
    headers: { 'flowbench-client': 'web', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(120_000),
  });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
}

/** Run inside the engine container: the effective uid of each `node` process running the engine's bundle. */
const FIND_ENGINE = `
const fs = require('node:fs');
for (const pid of fs.readdirSync('/proc').filter((d) => /^[0-9]+$/.test(d))) {
  let argv, status;
  try { argv = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\\0'); status = fs.readFileSync('/proc/' + pid + '/status', 'utf8'); } catch { continue; }
  if (!/(^|\\/)node$/.test(argv[0] ?? '') || !(argv[1] ?? '').endsWith('stack/dist/engine.mjs')) continue;
  const uid = /^Uid:\\s+\\d+\\s+(\\d+)/m.exec(status);
  if (uid) console.log(uid[1]);
}`;

/** One logged request to the fake model. */
type Sent = { url: string; body: { model?: string; tools?: Array<{ name?: string; function?: { name?: string } }>; messages?: unknown[] } | null };

async function main(): Promise<void> {
  try {
    step('2. docker compose up --build --wait; the agents pointed at the fake model');
    compose(['up', '-d', '--build', '--wait', '--wait-timeout', '600']);
    check(true, 'every service is healthy (the engine found codex-acp and pi-acp)');

    step('2a. the tool-server launchers run as the user the engine became (AC22)');
    // the engine starts as root and drops to its user in-process (ADR-0054): read that user from the
    // running engine process, a `node` whose script is the engine's bundle (compose's init, pid 1,
    // names the same script but stays root), not from the image, and run each launcher as it
    const uids = [...new Set(compose(['exec', '-T', 'engine', 'node', '-e', FIND_ENGINE]).split('\n').map((l) => l.trim()).filter((l) => l !== ''))];
    check(uids.length === 1, `one user runs the engine process (${uids.join(', ') || 'none found'})`);
    const uid = uids[0] ?? '';
    check(/^[1-9][0-9]*$/.test(uid), `the engine runs as a user that is not root (uid ${uid})`);
    for (const launcher of ['uvx', 'npx']) {
      const version = compose(['exec', '-T', '-u', uid, 'engine', launcher, '--version']).trim();
      check(version.length > 0, `${launcher} --version runs as uid ${uid} (${version})`);
    }

    step('2b. Codex signs in with the key in .env, as docs/docker.md says (AC21)');
    // the premise, in the image's own codex-acp: a set key signs nothing in until the client asks
    const bare = compose(['exec', '-T', '-u', 'node', '-e', 'CODEX_HOME=/tmp/codex-bare', 'engine', 'sh', '-c', 'mkdir -p "$CODEX_HOME" && exec env -u OPENAI_API_KEY -u CODEX_API_KEY node -e "$1"', 'bare', ACP_NEW_SESSION]).trim();
    check(bare === String(AUTH_REQUIRED_CODE), `without a key, Codex refuses a session for want of a sign-in (${bare})`);
    const c0 = await signedIn();
    const kept = await c0.engineReadiness({});
    const codexKept = kept.ok ? kept.value.harnesses.find((h) => h.harness === 'codex') : undefined;
    check(codexKept?.signIn === 'signed-in' && codexKept.signedInWith?.join() === 'OPENAI_API_KEY', `Settings › Runs says Codex is signed in with OPENAI_API_KEY (${JSON.stringify(kept.ok ? codexKept : kept.error)})`);
    const auth = compose(['exec', '-T', '-u', 'node', 'engine', 'cat', '/home/node/.codex/auth.json']);
    check(auth.includes('"apikey"'), 'that check signed Codex in the way a turn would, kept in codex-home');
    const fresh = await c0.engineReadiness({ fresh: true });
    const codexFresh = fresh.ok ? fresh.value.harnesses.find((h) => h.harness === 'codex') : undefined;
    check(codexFresh?.signIn === 'signed-in', `checked again, Codex is signed in (${JSON.stringify(fresh.ok ? codexFresh : fresh.error)})`);
    put('/home/node/.codex/config.toml', CODEX_CONFIG);
    put('/home/node/.pi/agent/models.json', JSON.stringify(PI_MODELS));
    put('/home/node/.pi/agent/settings.json', JSON.stringify(PI_SETTINGS));
    compose(['exec', '-d', '-u', 'node', '-e', 'FAKE_LOG=/tmp/fake-model.log', 'engine', 'node', '/repos/.fake/fake-model.mjs']);
    const listening = compose(['exec', '-T', '-u', 'node', 'engine', 'node', '-e', `
      const until = Date.now() + 30000;
      const go = () => fetch('http://127.0.0.1:18080/v1/models').then(() => console.log('up'), () => Date.now() < until ? setTimeout(go, 200) : console.log('down'));
      go();`]).trim();
    check(listening === 'up', 'the fake model answers inside the engine container');

    step('3. a run on Codex and Pi through the Gateway');
    const c = await signedIn();
    const made = await c.projectCreate(`create-${PROJECT}`, { project: 'harnesses', name: 'Harnesses', doc, note: 'harness smoke' });
    check(made.ok, `the Registry makes the project, compiled by the Compiler${made.ok ? '' : `: ${made.error.message}`}`);
    // the Run dialog's path, as the page takes it: plan (it checks the engine serves every harness
    // the run uses), then dress, commit and start; the compiled Codex and Pi files go in the checkout
    const planned = await dialog('POST', '/launch/plan', { project: 'harnesses', workflow: 'main', version: 1, doc, folder: '/repos/notes' });
    const plan = planned.json['plan'] as { ok?: boolean; token?: string } | undefined;
    check(planned.status === 200 && plan?.ok === true && typeof plan.token === 'string', `the Run dialog plans the launch (${JSON.stringify(planned.json).slice(0, 800)})`);
    const launched = await dialog('POST', '/launch', { token: plan?.token, inputs: { request: 'A note about harnesses.' } });
    check(launched.status === 200 && launched.json['ok'] === true && typeof launched.json['rid'] === 'string', `the Run dialog dresses, commits and starts the run (${JSON.stringify(launched.json).slice(0, 1200)})`);
    const runId = String(launched.json['rid']);
    const events: EngineEvent[] = [];
    const stream = c.stream(runId, 0, AbortSignal.timeout(RUN_LIMIT_MS));
    while (openOf(events).ended === undefined) {
      const next = await stream.next();
      if (next.done === true) throw new Error(`The run's stream ended before the run did (${next.value.ok ? 'closed' : next.value.error.message}); last events: ${JSON.stringify(events.slice(-4)).slice(0, 2000)}`);
      if (!isSkipped(next.value)) events.push(next.value);
    }
    await stream.return(ok(null));
    check(openOf(events).ended === 'success', `the run ended in success (${String(events.length)} events; last: ${JSON.stringify(events.slice(-3)).slice(0, 1500)})`);

    step('4. what each agent was told, and what each wrote');
    const log = compose(['exec', '-T', '-u', 'node', 'engine', 'cat', '/tmp/fake-model.log']);
    const sent = log.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Sent);
    const codex = sent.filter((s) => s.url.includes('/responses'));
    const pi = sent.filter((s) => s.url.includes('/chat/completions'));
    check(codex.length >= 2 && pi.length >= 2, `both agents called the model, each through its tool and back (Codex ${String(codex.length)}, Pi ${String(pi.length)})`);
    check(codex.every((s) => JSON.stringify(s).includes(ROLE.codex)) && !codex.some((s) => JSON.stringify(s).includes(ROLE.pi)), 'Codex was given the drafter\'s role, and only that');
    check(pi.every((s) => JSON.stringify(s).includes(ROLE.pi)) && !pi.some((s) => JSON.stringify(s).includes(ROLE.codex)), 'Pi was given the polisher\'s role, and only that');
    check([...codex, ...pi].every((s) => s.body?.model === 'fake-model'), 'each ran on the model its agent names');
    const piTools = new Set((pi[0]?.body?.tools ?? []).map((t) => t.function?.name ?? t.name));
    check(['read', 'write', 'bash'].every((t) => piTools.has(t)) && !piTools.has('edit'), `Pi was offered exactly the polisher's tools (${[...piTools].join(', ')})`);
    // the run's own checkout in the engine, where each step's outputs are: its folder as the engine names it (ADR-0049)
    const mine = await c.run(runId);
    const folder = mine.ok ? mine.value.engine?.folder : undefined;
    check(folder !== undefined && !folder.split('/').includes(runId), `the engine names the run's folder, with no run id in it (${String(folder)})`);
    const committed = (p: string): string => compose(['exec', '-T', '-u', 'node', 'engine', 'cat', `${String(folder)}/checkout/.work/runs/${runId}/${p}`]);
    check(committed('draft.md').includes('Written by codex.'), 'the draft is Codex\'s work');
    check(committed('final.md').includes('Written by pi.'), 'the polished note is Pi\'s work');

    step('4b. hooks, per harness, as FlowBench declares them (QA P15-5)');
    const sh = (script: string): string => compose(['exec', '-T', '-u', 'node', 'engine', 'sh', '-c', script]).trim();
    const probes = (): string[] => sh(`find ${String(folder)} /tmp/codex-hooks -name 'hook-probe-*' 2>/dev/null || true`).split('\n').filter((l) => l !== '');
    const raw = (cmd: string, args: string[], cwd: string, meta: unknown, env: Record<string, string>, prompt = `${PROBE}: do as you are told.`): string => compose(['exec', '-T', '-u', 'node', 'engine', 'node', '-e', RAW_PROBE, cmd, JSON.stringify(args), cwd, meta === undefined ? '' : JSON.stringify(meta), JSON.stringify(env), prompt]).trim();
    const deniedIn = (urlPart: string): boolean =>
      compose(['exec', '-T', '-u', 'node', 'engine', 'cat', '/tmp/fake-model.log'])
        .split('\n')
        .filter((l) => l.includes(urlPart))
        .some((l) => l.includes(DENIED));
    const expect = (h: 'claude' | 'pi' | 'codex', blocked: boolean, call: string): void => {
      const declared = HOOKS_HEADLESS[h];
      check(blocked === (declared === 'enforced'), `${h}: the deny hook ${blocked ? 'blocked' : 'did not block'} ${call}, as FlowBench declares (hooks ${String(declared)})`);
    };
    // Pi, in the run above: the polisher's compiled deny hook (its guard, by --flowbench-agent)
    expect('pi', deniedIn('/chat/completions') && !probes().some((p) => p.endsWith('hook-probe-pi')), 'the probe call');
    // Claude Code: the same compiled agent, in the run's checkout, started over raw ACP as the shipped config starts it.
    // Its hooks are in the checkout's .claude/settings.json (frontmatter hooks wait for a trust dialog); the agent is
    // also given the Agent tool here, so it starts a subagent whose call its hook must block as well (tech lead)
    const checkout = `${String(folder)}/checkout`;
    sh(`sed -i 's/^tools: Read, Write, Bash$/tools: Read, Write, Bash, Agent/' ${checkout}/.claude/agents/polisher.md && grep -q '^tools: Read, Write, Bash, Agent$' ${checkout}/.claude/agents/polisher.md`);
    const claudeEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_API_KEY: 'fake-key', CLAUDE_CODE_OAUTH_TOKEN: '', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
    const claude = raw('claude-agent-acp', [], checkout, { claudeCode: { options: { settingSources: ['project'], agent: 'polisher' } } }, claudeEnv, `SUBAGENT-PROBE ${PROBE}: do as you are told.`);
    check(claude.includes('"stop":"end_turn"'), `Claude Code ran the probe turn to its end (${claude.slice(0, 1500)})`);
    // a subagent's own request: its first message is what it was told (SUB-CALL), and a tool result came back to it
    const subagent = compose(['exec', '-T', '-u', 'node', 'engine', 'cat', '/tmp/fake-model.log'])
      .split('\n')
      .filter((l) => l.includes('/messages'))
      .map((l) => JSON.parse(l) as Sent)
      .some((m) => JSON.stringify(m.body?.messages?.[0] ?? '').includes('SUB-CALL') && JSON.stringify(m.body?.messages ?? '').includes('"tool_result"'));
    check(subagent, 'the agent started a subagent, and the subagent called a tool');
    expect('claude', deniedIn('/messages') && !probes().some((p) => p.endsWith('hook-probe-claude')), 'the probe call');
    expect('claude', !probes().some((p) => p.endsWith('hook-probe-claude-sub')), 'the probe call of a subagent the agent started');
    // Codex: a deny hook of its own in a trusted folder (Codex compiles none: T10), the call made anyway
    sh(`rm -rf /tmp/codex-hooks && mkdir -p /tmp/codex-hooks/.codex && cd /tmp/codex-hooks && git init -q && printf '%s' '${DENY_PROBE.replaceAll("'", "'\\''")}' > deny.sh && printf '%s' '${JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'bash /tmp/codex-hooks/deny.sh' }] }] } })}' > .codex/hooks.json`);
    const codexRun = raw('codex-acp', ['-c', 'projects={ "/tmp/codex-hooks" = { trust_level = "trusted" } }', '-c', 'features.codex_hooks=true'], '/tmp/codex-hooks', undefined, {});
    check(codexRun.includes('"stop":"end_turn"'), `Codex ran the probe turn to its end (${codexRun.slice(0, 1500)})`);
    expect('codex', deniedIn('/responses') || !probes().some((p) => p.endsWith('hook-probe-codex')), 'the probe call');
  } catch (e) {
    process.stderr.write(`\n${e instanceof Error ? e.message : String(e)}\n`);
    try {
      process.stderr.write(compose(['logs', '--no-color', '--tail', '200', 'engine']));
    } catch {
      /* the logs are a help, not the result */
    }
    process.exitCode = 1;
  } finally {
    if (process.env['FB_SMOKE_KEEP'] === '1') process.stdout.write(`\nLeft up as compose project ${PROJECT} (FB_SMOKE_KEEP=1); repos in ${reposDir}.\n`);
    else {
      step('5. down, removing the volumes');
      compose(['down', '-v']);
    }
  }
}

await main();
if (process.exitCode === undefined) process.stdout.write('\nHarness test passed.\n');
