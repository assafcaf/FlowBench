import { execFileSync, type ChildProcess } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type Server } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_PROFILES, WEB_TAIL, closeInOrder, registryCatalog, startApp, toStderr } from '../src/app.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-app-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
const SHOP = join(TMP, 'shop');
mkdirSync(SHOP);
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: SHOP, encoding: 'utf8' }).trim();
git('init', '-q');
writeFileSync(join(SHOP, 'README.md'), '# Shop\n');
git('add', '.');
git('commit', '-qm', 'one');
const MOCK = fileURLToPath(new URL('../../testkit/src/acp/mock-agent.mjs', import.meta.url));
const mini = JSON.parse(readFileSync(fileURLToPath(new URL('../../../examples/dogfood/mini.workflow.json', import.meta.url)), 'utf8')) as unknown;
const plan = JSON.parse(readFileSync(fileURLToPath(new URL('../../../examples/dogfood/mini.runplan.json', import.meta.url)), 'utf8')) as unknown;
const build = { source: `sha256:${'1'.repeat(64)}`, files: [{ path: 'harness.json', policy: 'harness-only', executable: false, sha256: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', content: '{}' }] };
const definitions = { compiler: 'test (golden mini plan)', compile: () => Promise.resolve({ runnable: true, plan, harness: `sha256:${'1'.repeat(64)}`, build }) };

// on Windows the engine must be told which bash is Git Bash (the one on PATH may be WSL's)
const bash: Record<string, string> = process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {};
const envOf = (name: string): Record<string, string> => ({
  ...bash,
  FLOWBENCH_ENGINE_DATA_DIR: join(TMP, name, 'engine'),
  FLOWBENCH_GATEWAY_DATA_DIR: join(TMP, name, 'gateway'),
  FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, name, 'registry'),
  FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, name, 'library'),
  FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop: SHOP }),
  FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK], env: {} }),
  FLOWBENCH_WEB_PORT: '0',
  FLOWBENCH_CLAUDE: 'off',
});

describe('FlowBench on one machine (startApp)', { timeout: 120_000 }, () => {
  it('APP1–3: starts the Registry, engine, Assistant, Gateway and web app; the web door is signed in as the person; close stops them all', async () => {
    const lines: string[] = [];
    // every child the stack starts (git, the agent, scripts, the web server), as Node creates it
    const children: ChildProcess[] = [];
    const spawned = (m: unknown): void => {
      children.push((m as { process: ChildProcess }).process);
    };
    subscribe('child_process', spawned);
    const app = await startApp(envOf('one'), { report: (w) => lines.push(w) });
    try {
      expect(app.person).toBe('me');
      const me = await fetch(`${app.urls.web}/__flowbench/gateway/v1/me`, { headers: { 'flowbench-client': 'web' } });
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({ person: 'me' });
      // the Gateway is ready: its store, the engine (with its agent program) and the Registry
      // the engine is ready too: its agent program is installed
      expect(await (await fetch(`${app.urls.engine}/readyz`)).json()).toMatchObject({ ready: true });
      const ready = await fetch(`${app.urls.gateway}/readyz`);
      expect(await ready.json()).toMatchObject({ ready: true });
      // a project made through the door is compiled by the Compiler, and its v1 runs on the engine
      const web = { 'flowbench-client': 'web', 'content-type': 'application/json' };
      const made = await fetch(`${app.urls.web}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: { ...web, 'idempotency-key': 'k-create' }, body: JSON.stringify({ type: 'project.create', v: 1, body: { project: 'mini', name: 'Mini', doc: mini, note: '' } }) });
      expect(made.status).toBe(200);
      const plan1 = await fetch(`${app.urls.web}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: web, body: JSON.stringify({ type: 'version.plan', v: 1, body: { project: 'mini', version: 1 } }) });
      const planned = (await plan1.json()) as { project: string; version: number; harness: string };
      expect([planned.project, planned.version, planned.harness.startsWith('sha256:')]).toEqual(['mini', 1, true]);
      // the Library is there too, and its Find reads the Registry's catalog
      const lib = (type: string, body: unknown, key?: string): Promise<Response> =>
        fetch(`${app.urls.web}/__flowbench/gateway/v1/library`, { method: 'POST', headers: { ...web, ...(key ? { 'idempotency-key': key } : {}) }, body: JSON.stringify({ type, v: 1, body }) });
      expect(await (await lib('entity.list', { kind: 'agent' })).json()).toMatchObject({ items: [] });
      const found = (await (await lib('find.workflows', { query: 'mini' })).json()) as { items: Array<{ project: string }> };
      expect(found.items.map((h) => h.project)).toContain('mini');
      const started = await fetch(`${app.urls.web}/__flowbench/gateway/v1/runs`, { method: 'POST', headers: { ...web, 'idempotency-key': 'k-start' }, body: JSON.stringify({ project: 'mini', version: 1, place: { repo: 'shop', base: git('rev-parse', 'HEAD'), branch: 'flowbench/run-test' }, inputs: { request: 'A note about tea.' }, params: {} }) });
      expect(started.status).toBe(200);
      const { runId } = (await started.json()) as { runId: string };
      // the engine works the run: its first turn reaches the agent program
      let types: string[] = [];
      for (let i = 0; i < 300 && !types.includes('EffectDone'); i++) {
        const page = (await (await fetch(`${app.urls.web}/__flowbench/gateway/v1/runs/${runId}/events?after=0`, { headers: web })).json()) as { events: Array<{ type: string }> };
        types = page.events.map((e) => e.type);
        if (!types.includes('EffectDone')) await new Promise((r) => setImmediate(r));
      }
      expect(types).toContain('RunStarted');
      // the Assistant answers through the door, with the profiles the configuration names, and runs the same agent
      const as = (path: string, init: RequestInit = {}): Promise<Response> => fetch(`${app.urls.web}/__flowbench/gateway/v1/assistant${path}`, { ...init, headers: { ...web, ...(init.headers as Record<string, string> | undefined) } });
      const profiles = await as('/profiles');
      expect(profiles.status).toBe(200);
      const views = ((await profiles.json()) as { profiles: Array<{ name: string; reads?: unknown; modes?: boolean }> }).profiles;
      expect(views.map((p) => p.name).sort()).toEqual(['editor', 'find', 'run-ask', 'run-review']);
      // the editor reads the repositories without asking and asks for elsewhere; its edits follow the turn's mode
      expect(views.find((p) => p.name === 'editor')).toMatchObject({ reads: { folders: [SHOP], asks: true }, modes: true });
      expect(readFileSync(join(TMP, 'one', 'gateway', 'assistant', 'editor.md'), 'utf8')).toContain('# How to author a FlowBench workflow');
      const convo = (await (await as('/conversations', { method: 'POST', headers: { 'idempotency-key': 'k-ask' }, body: JSON.stringify({ profile: 'run-ask', ref: runId }) })).json()) as { id: string };
      expect((await as(`/conversations/${convo.id}/turns`, { method: 'POST', headers: { 'idempotency-key': 'k-turn' }, body: JSON.stringify({ text: 'What is it doing?' }) })).status).toBe(200);
      let ended = false;
      for (let i = 0; i < 3000 && !ended; i++) {
        const page = (await (await as(`/conversations/${convo.id}/events?after=0`)).json()) as { events: Array<{ type: string }> };
        ended = page.events.some((e) => e.type === 'turn.ended');
        if (!ended) await new Promise((r) => setImmediate(r));
      }
      expect(ended).toBe(true);
      // the tokens are files only their owner reads (POSIX modes; Windows has none to check)
      const closed = process.platform === 'win32' ? 0 : 0o077;
      expect(statSync(join(TMP, 'one', 'gateway', 'engine.token')).mode & closed).toBe(0);
      expect(statSync(join(TMP, 'one', 'gateway', 'web.token')).mode & closed).toBe(0);
      expect(statSync(join(TMP, 'one', 'gateway', 'assistant.token')).mode & closed).toBe(0);
    } finally {
      await app.close();
      unsubscribe('child_process', spawned);
    }
    // FLOW-135: when close resolves, every child the stack started has exited, so none holds a
    // folder of the stack (on Windows a live process keeps its working folder, and removing it is EPERM)
    expect(children.length).toBeGreaterThan(0);
    expect(children.filter((c) => c.pid !== undefined && c.exitCode === null && c.signalCode === null).map((c) => c.spawnargs.join(' '))).toEqual([]);
    await expect(fetch(`${app.urls.gateway}/livez`)).rejects.toThrow();
    await expect(fetch(app.urls.web)).rejects.toThrow();
    // a second start keeps the engine's token and works again
    // with the Gateway's host and the folders the editor reads named
    const again = await startApp({ ...envOf('one'), FLOWBENCH_GATEWAY_HOST: '127.0.0.1', FLOWBENCH_READ_DIRS: [SHOP, ''].join(delimiter) }, { definitions, report: () => undefined });
    expect(readFileSync(join(TMP, 'one', 'gateway', 'assistant', 'editor.md'), 'utf8')).toContain(`Files in ${SHOP}, and files`);
    await again.close();
  });

  it('close resolves only once every child the stack started has exited, an agent mid-turn too (FLOW-135, ES3)', async () => {
    // an agent that works until it is told to stop: close finds its turn in flight
    const script = join(TMP, 'hang.json');
    writeFileSync(script, JSON.stringify({ default: [{ hang: true }] }));
    const children: ChildProcess[] = [];
    const spawned = (m: unknown): void => {
      children.push((m as { process: ChildProcess }).process);
    };
    subscribe('child_process', spawned);
    const app = await startApp({ ...envOf('hang'), FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK, script], env: {} }) }, { report: () => undefined });
    try {
      const web = { 'flowbench-client': 'web', 'content-type': 'application/json' };
      const made = await fetch(`${app.urls.web}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: { ...web, 'idempotency-key': 'k-create' }, body: JSON.stringify({ type: 'project.create', v: 1, body: { project: 'mini', name: 'Mini', doc: mini, note: '' } }) });
      expect(made.status).toBe(200);
      const started = await fetch(`${app.urls.web}/__flowbench/gateway/v1/runs`, { method: 'POST', headers: { ...web, 'idempotency-key': 'k-start' }, body: JSON.stringify({ project: 'mini', version: 1, place: { repo: 'shop', base: git('rev-parse', 'HEAD'), branch: 'flowbench/run-hang' }, inputs: { request: 'A note about tea.' }, params: {} }) });
      expect(started.status).toBe(200);
      const { runId } = (await started.json()) as { runId: string };
      // the turn is under way: its agent has opened its session
      let working = false;
      for (let i = 0; i < 3000 && !working; i++) {
        const page = (await (await fetch(`${app.urls.web}/__flowbench/gateway/v1/runs/${runId}/events?after=0`, { headers: web })).json()) as { events: Array<{ type: string; progress?: { kind?: string } }> };
        working = page.events.some((e) => e.type === 'EffectProgress' && e.progress?.kind === 'session');
        if (!working) await new Promise((r) => setImmediate(r));
      }
      expect(working).toBe(true);
    } finally {
      await app.close();
      unsubscribe('child_process', spawned);
    }
    const agents = children.filter((c) => c.spawnargs.includes(MOCK));
    expect(agents.length).toBeGreaterThan(0);
    expect(children.filter((c) => c.pid !== undefined && c.exitCode === null && c.signalCode === null).map((c) => c.spawnargs.join(' '))).toEqual([]);
  });

  it('a run review is told to read only and to leave the workflow to the person; its file is there', () => {
    const text = readFileSync(DEFAULT_PROFILES['run-review'].instructions, 'utf8');
    expect(text).toMatch(/Change nothing/);
    expect(text).toMatch(/do not design changes to it/);
    expect(text).toMatch(/problem of the platform, not of the\s+workflow/);
  });

  it('APP1: refuses an environment it cannot run, naming the variable, and leaves nothing running', async () => {
    const env = envOf('two');
    await expect(startApp({ ...env, FLOWBENCH_ENGINE_AGENT: '' }, { definitions })).rejects.toThrow('Set FLOWBENCH_ENGINE_AGENT.');
    await expect(startApp({ ...env, FLOWBENCH_ENGINE_AGENT: '{' }, { definitions, report: () => undefined })).rejects.toThrow(/FLOWBENCH_ENGINE_AGENT/);
    await expect(startApp({ ...env, FLOWBENCH_GATEWAY_SESSION_MS: '1' }, { definitions, report: () => undefined })).rejects.toThrow(/FLOWBENCH_GATEWAY_SESSION_MS/);
    await expect(startApp({ ...env, FLOWBENCH_REGISTRY_DATA_DIR: 'relative' }, { definitions })).rejects.toThrow(/FLOWBENCH_REGISTRY_DATA_DIR/);
    await expect(startApp({ ...env, FLOWBENCH_LIBRARY_DATA_DIR: 'relative' }, { definitions })).rejects.toThrow(/FLOWBENCH_LIBRARY_DATA_DIR/);
    await expect(startApp({ ...env, FLOWBENCH_ASSISTANT_PROFILES: '{}' }, { definitions, report: () => undefined })).rejects.toThrow(/FLOWBENCH_ASSISTANT_PROFILES/);
    await expect(startApp({ ...env, FLOWBENCH_WEB_WAIT_MS: '500' }, { definitions, webDir: join(TMP, 'no-web'), report: () => undefined })).rejects.toThrow(/could not start in .*no-web/);
  });

  it("the Library's catalog is the Registry's catalog.list; a refusal is an error naming the Registry", async () => {
    const asked: unknown[] = [];
    const c = registryCatalog((r) => {
      asked.push(r.body);
      return Promise.resolve(r.body && (r.body as { after?: string }).after === 'x' ? { ok: false as const, error: { message: 'Down.' } } : { ok: true as const, value: { items: [] } });
    }, () => '2026-12-03T00:00:00.000Z');
    expect(await c.page(undefined, 10)).toEqual({ items: [] });
    await expect(c.page('x', 10)).rejects.toThrow('The Registry did not give its catalog: Down.');
    expect(asked).toEqual([{ limit: 10 }, { after: 'x', limit: 10 }]);
  });

  it('APP3: one service that fails to stop is reported, and the others still stop; reports go to stderr by default', async () => {
    const order: string[] = [];
    const seen: string[] = [];
    await closeInOrder(
      [
        () => {
          order.push('registry');
          return Promise.resolve();
        },
        () => Promise.reject(new Error('stuck')),
        () => {
          order.push('web');
          return Promise.resolve();
        },
      ],
      (w, e) => seen.push(`${w}: ${e instanceof Error ? e.message : ''}`),
    );
    expect(order).toEqual(['web', 'registry']);
    expect(seen).toEqual(['stopping: stuck']);
    const write = process.stderr.write.bind(process.stderr);
    const out: string[] = [];
    process.stderr.write = ((s: string) => out.push(s) > 0);
    try {
      toStderr('a');
      toStderr('b', new Error('c'));
      toStderr('d', { e: 1 });
    } finally {
      process.stderr.write = write;
    }
    expect(out).toEqual(['a\n', 'b: c\n', 'd: {"e":1}\n']);
  });

  it('APP5: on port 0 two stacks started at once each get the port their own web server bound and reported', async () => {
    const [a, b] = await Promise.all([startApp(envOf('five-a'), { definitions, report: () => undefined }), startApp(envOf('five-b'), { definitions, report: () => undefined })]);
    try {
      expect(new URL(a.urls.web).port).not.toBe(new URL(b.urls.web).port);
      for (const app of [a, b]) {
        expect((await fetch(app.urls.web)).ok).toBe(true);
        // the launcher the Gateway was told is the web server that answered, and the door reaches the Gateway it was told
        expect((await fetch(`${app.urls.web}/__flowbench/gateway/v1/me`, { headers: { 'flowbench-client': 'web' } })).status).toBe(200);
      }
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });

  it('APP5: a web server that ends before it answers fails the start at once, naming its exit and its last lines', async () => {
    const dir = webOf('breaks', "console.log('flowbench test: the config breaks here');\nthrow new Error('broken on purpose');\n");
    // a fixed Gateway port is not held: the web server is told the Gateway's address as configured
    await expect(startApp({ ...envOf('five-c'), FLOWBENCH_GATEWAY_PORT: '9' }, { definitions, webDir: dir, report: () => undefined })).rejects.toThrow(/ended \(exit code 1\) before it answered\. Its last lines:\n(.*\n)*flowbench test: the config breaks here/);
  });

  it('APP5: a port asked for that another server holds fails the start with the server\'s own "in use" line (the CI case)', async () => {
    const holder = await hold();
    try {
      const port = portOf(holder);
      await expect(startApp({ ...envOf('five-d'), FLOWBENCH_WEB_PORT: String(port) }, { definitions, report: () => undefined })).rejects.toThrow(new RegExp(`ended \\(exit code 1\\) before it answered\\.[\\s\\S]*Port ${String(port)} is already in use`));
    } finally {
      await new Promise((r) => holder.close(r));
    }
  });

  it('APP5: a server that never reports it listens is bounded by FLOWBENCH_WEB_WAIT_MS; one whose page is not ok fails with its status', async () => {
    const silent = webOf('silent', 'export default {};\n');
    await expect(startApp({ ...envOf('five-e'), FLOWBENCH_WEB_WAIT_MS: '500', FLOWBENCH_GATEWAY_HOST: '::1', FLOWBENCH_GATEWAY_PORT: '9' }, { definitions, webDir: silent, report: () => undefined })).rejects.toThrow(/did not answer within 500 ms/);
    const failing = webOf('failing', fakeServer("res.statusCode = 500; res.end('no');"));
    await expect(startApp(envOf('five-f'), { definitions, webDir: failing, report: () => undefined })).rejects.toThrow(/answered 500 at http:\/\/127\.0\.0\.1:\d+\./);
  });

  it('APP5 (WEB24): a web server that ends after it answered is reported with its last lines, each cut to its bound', async () => {
    const long = 'x'.repeat(WEB_TAIL.chars + 10);
    const dir = webOf('ends', fakeServer(`res.end('ok'); res.on('finish', () => { for (let i = 0; i < ${String(WEB_TAIL.lines + 5)}; i++) console.log('line ' + String(i)); console.log('${long}'); process.stdout.write('last words, not ended', () => process.exit(3)); });`));
    let ended: (what: string) => void = () => undefined;
    const reported = new Promise<string>((r) => {
      ended = r;
    });
    const app = await startApp(envOf('five-g'), { definitions, webDir: dir, report: (w) => { if (w.startsWith('web:')) ended(w); } });
    try {
      const what = await reported;
      expect(what).toMatch(/^web: the dev server ended \(exit code 3\)\. Its last lines:\n/);
      const lines = what.split('\n').slice(1);
      expect(lines).toHaveLength(WEB_TAIL.lines);
      expect(lines.slice(-2)).toEqual([`${'x'.repeat(WEB_TAIL.chars)}…`, 'last words, not ended']);
    } finally {
      await app.close();
    }
  });
});

/** A web app folder whose Vite config is `config` (the real Vite runs it, on the port startApp asks for). */
function webOf(name: string, config: string): string {
  const dir = join(TMP, `web-${name}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'vite.config.mjs'), config);
  return dir;
}

/** A Vite config that reports its URL like apps/web (P16) and answers every request with `answer` (over `req`, `res`). */
const fakeServer = (answer: string): string => `export default {
  plugins: [{
    name: 'fake',
    configureServer(server) {
      // lines that look like a listening line and are not one
      for (const decoy of ['{not json', '{"what":"ready"}', '{"url":"http://127.0.0.1:1"}', '{"what":"listening"}', '{"what":"listening","url":1}']) console.log(decoy);
      server.httpServer.once('listening', () => console.log(JSON.stringify({ what: 'listening', url: 'http://127.0.0.1:' + String(server.httpServer.address().port) })));
      server.middlewares.use((req, res) => { ${answer} });
    },
  }],
};
`;

const hold = (): Promise<Server> =>
  new Promise((ok) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      ok(s);
    });
  });
const portOf = (s: Server): number => {
  const a = s.address();
  return typeof a === 'object' && a !== null ? a.port : -1;
};
