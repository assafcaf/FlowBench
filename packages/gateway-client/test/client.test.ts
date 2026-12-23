import { GATEWAY_CONTRACT } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { GatewayClient, type Fetch } from '../src/client.js';

interface Seen {
  url: string;
  init: RequestInit;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fake(answer: (s: Seen) => Response | Promise<Response>): { f: Fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    f: async (url, init) => {
      seen.push({ url, init });
      return answer({ url, init });
    },
  };
}

const header = (s: Seen | undefined, name: string): string | undefined => {
  const h = s?.init.headers;
  if (h === undefined || h instanceof Headers || Array.isArray(h)) return undefined;
  return h[name];
};

const bodyOf = (s: Seen | undefined): string => (typeof s?.init.body === 'string' ? s.init.body : '');

const AT = '2026-12-02T10:00:00.000Z';
const summary = { runId: 'run-1', status: 'running', seq: 3, workflow: 'main', project: 'p', startedAt: AT };
const event = (seq: number) => ({ type: 'Stopped', seq, at: AT });

describe('GatewayClient (GC1–GC6)', () => {
  it('GC1: names its contract and client, sends the session and the key, proves the answer', async () => {
    const { f, seen } = fake(() => json(200, { runId: 'run-1', seq: 1 }));
    const c = new GatewayClient({ url: 'http://g', client: 'mcp', session: () => 's1', fetch: f });
    const r = await c.command('run-1', 'k1', 'stop', {});
    expect(r).toEqual({ ok: true, value: { runId: 'run-1', seq: 1 } });
    expect(seen[0]?.url).toBe('http://g/v1/runs/run-1/commands');
    expect(header(seen[0], 'flowbench-contract')).toBe(GATEWAY_CONTRACT);
    expect(header(seen[0], 'flowbench-client')).toBe('mcp');
    expect(header(seen[0], 'authorization')).toBe('Bearer s1');
    expect(header(seen[0], 'idempotency-key')).toBe('k1');
    expect(JSON.parse(bodyOf(seen[0]))).toEqual({ type: 'stop', body: {} });
  });

  it('a run command whose answer never comes is ended at its deadline and said, so nothing waits on it forever (QA P15-3)', async () => {
    // a server that went away mid-request: the request hangs until it is ended
    const hangs = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      })) as unknown as typeof fetch;
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: hangs, commandMs: 20 });
    const r = await c.command('run-1', 'k1', 'retry', {});
    expect(r).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(r.ok ? '' : r.error.message).toMatch(/did not answer within 0\.02 s/);
  });

  it('GC2 (proposed, CONV7): an imported run part goes to /v1/runs/import with its own key', async () => {
    const { f, seen } = fake(() => json(200, { runId: 'imported-x', seq: 2 }));
    const c = new GatewayClient({ url: 'http://g', client: 'cli', fetch: f });
    const part = { runId: 'imported-x', from: 1, events: [{ type: 'ImportedLines' as const, from: 0, lines: [{ at: AT, kind: 'text' as const, text: 'x' }] }], last: true };
    expect(await c.importRun(part)).toEqual({ ok: true, value: { runId: 'imported-x', seq: 2 } });
    expect(seen[0]?.url).toBe('http://g/v1/runs/import');
    expect(header(seen[0], 'idempotency-key')).toBe('import:imported-x:1');
    expect(JSON.parse(bodyOf(seen[0]))).toEqual(part);
  });

  it('GC2 (part 2b): an install goes to /v1/installs and its answer is proven', async () => {
    const answer = { ok: true, branch: 'flowbench/install-p-main-v1', commit: 'a'.repeat(40), made: true, files: [], conflicts: [], blockers: [] };
    const { f, seen } = fake(() => json(200, answer));
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: f });
    expect(await c.install({ project: 'p', version: 1, repo: 'r', at: 'main' })).toEqual({ ok: true, value: answer });
    expect(seen[0]?.url).toBe('http://g/v1/installs');
    expect(JSON.parse(bodyOf(seen[0]))).toEqual({ project: 'p', version: 1, repo: 'r', at: 'main' });
  });

  it('GC1: a door in front holds the session: none is sent', async () => {
    const { f, seen } = fake(() => json(200, { person: 'ana', expiresAt: AT }));
    const c = new GatewayClient({ url: '/door', client: 'web', fetch: f });
    expect((await c.me()).ok).toBe(true);
    expect(header(seen[0], 'authorization')).toBeUndefined();
  });

  it('GC2: every route asks the right path and proves its answer', async () => {
    const mine = { runId: 'run-1', project: 'p', version: 1, createdAt: AT, engine: summary };
    const { f, seen } = fake(({ url }) => {
      if (url.endsWith('/v1/sign-in')) return json(200, { session: 's', person: 'ana', expiresAt: AT });
      if (url.includes('/events')) return json(200, { runId: 'run-1', events: [event(1), event(2)], last: 2 });
      if (url.includes('/v1/runs?') || url.endsWith('/v1/runs')) return json(200, url.endsWith('/v1/runs') && seen.at(-1)?.init.method === 'POST' ? { runId: 'run-1', seq: 1 } : { runs: [mine] });
      if (url.endsWith('/v1/runs/run-1')) return json(200, mine);
      if (url.endsWith('/v1/engine/agent')) return json(200, { target: 'codex' });
      return json(404, { code: 'not_found', message: 'no', retryable: false });
    });
    const c = new GatewayClient({ url: 'http://g', client: 'cli', fetch: f });
    expect(await c.signIn('t')).toEqual({ ok: true, value: { session: 's', person: 'ana', expiresAt: AT } });
    expect((await c.runs('run-0', 10)).ok).toBe(true);
    expect(seen.at(-1)?.url).toBe('http://g/v1/runs?before=run-0&limit=10');
    expect((await c.runs()).ok).toBe(true);
    // gateway/1.14: only the runs kept in another engine store, with their count
    expect((await c.runsElsewhere('run-0', 10)).ok).toBe(true);
    expect(seen.at(-1)?.url).toBe('http://g/v1/runs?only=elsewhere&before=run-0&limit=10');
    expect((await c.runsElsewhere()).ok).toBe(true);
    expect(seen.at(-1)?.url).toBe('http://g/v1/runs?only=elsewhere');
    expect((await c.run('run-1')).ok).toBe(true);
    const ev = await c.events('run-1', 0, 5);
    expect(ev.ok && ev.value.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(seen.at(-1)?.url).toBe('http://g/v1/runs/run-1/events?after=0&limit=5');
    expect((await c.events('run-1')).ok).toBe(true);
    const start = await c.start('k', { project: 'p', version: 1, place: { repo: 'r', base: 'a'.repeat(40), branch: 'b' } });
    expect(start).toEqual({ ok: true, value: { runId: 'run-1', seq: 1 } });
    expect(await c.engineAgent()).toEqual({ ok: true, value: { target: 'codex' } });
    expect(seen.at(-1)?.url).toBe('http://g/v1/engine/agent');
    // a preflight goes to its own route, and the Gateway's refusal comes back as it is
    expect(await c.preflight({ project: 'p', version: 1, repo: 'r', at: 'a'.repeat(40) })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(seen.at(-1)).toMatchObject({ url: 'http://g/v1/runs/preflight', init: { method: 'POST' } });
  });

  it('ADR-0057: starts and forgets a tool server\'s sign-in at the engine routes, proving each answer', async () => {
    const { f, seen } = fake(({ url }) => (url.endsWith('/start') ? json(200, { authorizationUrl: 'https://auth.example/authorize?state=s' }) : json(200, {})));
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: f });
    const def = { transport: 'http' as const, url: 'https://mcp.example/mcp', headers: {} };
    expect(await c.signInStart('tracker', def, 'http://127.0.0.1:5180/v1/engine/oauth/callback')).toEqual({ ok: true, value: { authorizationUrl: 'https://auth.example/authorize?state=s' } });
    expect(seen.at(-1)).toMatchObject({ url: 'http://g/v1/engine/oauth/start', init: { method: 'POST' } });
    expect(JSON.parse(bodyOf(seen.at(-1)))).toEqual({ server: 'tracker', def, redirectUri: 'http://127.0.0.1:5180/v1/engine/oauth/callback' });
    expect(await c.signInForget('https://mcp.example/mcp')).toEqual({ ok: true, value: {} });
    expect(seen.at(-1)?.url).toBe('http://g/v1/engine/oauth/forget');
  });

  it('GC3: Registry requests go through the door as {type, v, body}, keys on commands only', async () => {
    const project = { project: 'p', name: 'P', revision: 1, latest: 1, basedOn: 1, draftChanged: false, createdAt: AT, updatedAt: AT };
    const { f, seen } = fake(() => json(200, project));
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: f });
    expect((await c.projectGet('p')).ok).toBe(true);
    expect(JSON.parse(bodyOf(seen[0]))).toEqual({ type: 'project.get', v: 1, body: { project: 'p' } });
    expect(header(seen[0], 'idempotency-key')).toBeUndefined();
    expect((await c.projectRename('k2', { project: 'p', expectedRevision: 1, name: 'Q' })).ok).toBe(true);
    expect(header(seen[1], 'idempotency-key')).toBe('k2');
    // every other request type reaches the same door with its own type
    await c.projectList();
    await c.draftGet('p');
    await c.versionList({ project: 'p' });
    await c.versionGet('p', 1);
    await c.catalogList();
    await c.projectCreate('k', { project: 'p', name: 'P', doc: {}, note: 'n' });
    await c.draftSave('k', { project: 'p', expectedRevision: 1, doc: {} });
    await c.versionPublish('k', { project: 'p', expectedRevision: 1, note: 'n' });
    await c.draftReset('k', { project: 'p', expectedRevision: 1, version: 1 });
    await c.projectDelete('k', { project: 'p', expectedRevision: 1 });
    await c.projectImport('k', {});
    await c.resultRecord('k3', { project: 'p', version: 1, task: 't', trials: 2, successes: 1 });
    expect(header(seen.at(-1), 'idempotency-key')).toBe('k3');
    await c.resultWithdraw('k4', { project: 'p', result: 1, reason: 'typo' });
    await c.resultSummary('p', 1, 'model');
    expect(JSON.parse(bodyOf(seen.at(-1)))).toEqual({ type: 'result.summary', v: 1, body: { project: 'p', version: 1, by: 'model' } });
    await c.resultList({ project: 'p', version: 1 });
    expect(header(seen.at(-1), 'idempotency-key')).toBeUndefined();
    expect(seen.map((s) => (JSON.parse(bodyOf(s)) as { type: string }).type)).toEqual([
      'project.get', 'project.rename', 'project.list', 'draft.get', 'version.list', 'version.get', 'catalog.list',
      'project.create', 'draft.save', 'version.publish', 'draft.reset', 'project.delete', 'project.import',
      'result.record', 'result.withdraw', 'result.summary', 'result.list',
    ]);
  });

  it('reads run files and deletes a run (engine-api/1.1)', async () => {
    const answers = [json(200, { kind: 'file', path: 'output/a.log', size: 2, mtime: AT, text: 'hi' }), json(200, { kind: 'folder', path: '', entries: [], next: 'b' }), json(200, { runId: 'run-1', removed: { lines: 3, files: true, branches: [] } })];
    const { f, seen } = fake(() => answers.shift() ?? json(500, {}));
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: f });
    expect(await c.files('run-1', 'output/a.log')).toMatchObject({ ok: true, value: { kind: 'file', text: 'hi' } });
    expect(seen[0]?.url).toBe('http://g/v1/runs/run-1/files?path=output%2Fa.log');
    expect(await c.files('run-1', '', 'a')).toMatchObject({ ok: true, value: { kind: 'folder', next: 'b' } });
    expect(seen[1]?.url).toBe('http://g/v1/runs/run-1/files?path=&after=a');
    expect(await c.deleteRun('run-1', true)).toEqual({ ok: true, value: { runId: 'run-1', removed: { lines: 3, files: true, branches: [] } } });
    expect([seen[2]?.url, seen[2]?.init.method]).toEqual(['http://g/v1/runs/run-1?branches=true', 'DELETE']);
  });

  it("reads an imported run's lines, each proven as a stored import/0 line", async () => {
    const line = { type: 'ImportedLines', from: 0, lines: [{ at: '2026-01-05T10:01:00Z', kind: 'text', text: 'Done.' }], seq: 2, at: AT };
    const answers = [json(200, { runId: 'old-1', events: [line], last: 2 }), json(200, { runId: 'old-1', events: [{ type: 'Nope', seq: 1, at: AT }], last: 1 }), json(404, { code: 'not_found', message: 'No such run.', retryable: false })];
    const { f, seen } = fake(() => answers.shift() ?? json(500, {}));
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: f });
    expect(await c.importedEvents('old-1', 1, 10)).toMatchObject({ ok: true, value: { events: [{ type: 'ImportedLines', seq: 2 }], last: 2 } });
    expect(seen[0]?.url).toBe('http://g/v1/runs/old-1/events?after=1&limit=10');
    const broken = await c.importedEvents('old-1');
    expect(!broken.ok && broken.error.message).toContain('imported run old-1');
    expect(await c.importedEvents('old-1')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it("the Library's Find goes through the door's /v1/library, keyless", async () => {
    const { f, seen } = fake(() => json(200, { items: [], searched: 0, complete: true }));
    const c = new GatewayClient({ url: 'http://g', client: 'mcp', fetch: f });
    expect(await c.findWorkflows({ query: 'ship it', limit: 5 })).toEqual({ ok: true, value: { items: [], searched: 0, complete: true } });
    expect(seen[0]?.url).toBe('http://g/v1/library');
    expect(JSON.parse(bodyOf(seen[0]))).toEqual({ type: 'find.workflows', v: 1, body: { query: 'ship it', limit: 5 } });
    expect(header(seen[0], 'idempotency-key')).toBeUndefined();
  });

  it('GC4: a refusal travels as the Gateway said it; anything else is unavailable, naming the Gateway', async () => {
    const answers: Array<() => Response | Promise<Response>> = [
      () => json(409, { code: 'conflict', message: 'moved on', retryable: false, details: { revision: 2 } }),
      () => json(409, { code: 'conflict', message: 'moved on', retryable: false }),
      () => new Response('oops', { status: 502 }),
      () => new Response('oops', { status: 400 }),
      () => json(500, { nope: true }),
      () => json(400, { nope: true }),
      () => new Response('not json', { status: 200 }),
      () => json(200, { person: 'NOT A PERSON', expiresAt: AT }),
      () => Promise.reject(new Error('ECONNREFUSED')),
      () => Promise.reject(new Error('')),
    ];
    let i = 0;
    const { f } = fake(() => {
      const a = answers[i++];
      if (a === undefined) throw new Error('no more answers');
      return a();
    });
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: f });
    const codes: string[] = [];
    for (let n = 0; n < answers.length; n++) {
      const r = await c.me();
      codes.push(r.ok ? 'ok' : r.error.code);
      if (n === 0 && !r.ok) expect(r.error.details).toEqual({ revision: 2 });
      if (n === 8 && !r.ok) expect(r.error.message).toMatch(/http:\/\/g does not answer \(ECONNREFUSED\)/);
    }
    expect(codes).toEqual(['conflict', 'conflict', 'unavailable', 'invalid', 'unavailable', 'invalid', 'unavailable', 'unavailable', 'unavailable', 'unavailable']);
  });

  it('GC4: an event page holding a line that is not an event is unavailable', async () => {
    const { f } = fake(() => json(200, { runId: 'run-1', events: [{ seq: 1, at: AT }], last: 1 }));
    const r = await new GatewayClient({ url: 'http://g', client: 'web', fetch: f }).events('run-1');
    expect(!r.ok && r.error.message).toMatch(/an event of run-1/);
  });

  it('ADR-0055: a line of a type a newer engine added keeps its place; a known one with a new field is read without it', async () => {
    const { f } = fake(() => json(200, { runId: 'run-1', events: [{ type: 'Stopped', seq: 1, at: AT, fromTheFuture: 1 }, { type: 'Nope', seq: 2, at: AT, x: 1 }], last: 2, more: true }));
    const r = await new GatewayClient({ url: 'http://g', client: 'web', fetch: f }).events('run-1');
    expect(r).toEqual({ ok: true, value: { events: [{ type: 'Stopped', seq: 1, at: AT }, { unknownType: 'Nope', seq: 2, at: AT }], last: 2 } });
  });

  it('ADR-0055: an answer it cannot read from a Gateway of another major is said in plain words, never as a parse error', async () => {
    const named = (contract: string) => fake(() => new Response(JSON.stringify({ harnesses: ['claude-code'] }), { status: 200, headers: { 'content-type': 'application/json', 'flowbench-contract': contract } })).f;
    expect(await new GatewayClient({ url: 'http://g', client: 'web', fetch: named('gateway/2.0') }).engineAgent()).toEqual({
      ok: false,
      error: { code: 'incompatible', message: 'The web app speaks gateway 1, the Gateway speaks 2: restart the web app so both run the same FlowBench version.', retryable: false, details: { wants: GATEWAY_CONTRACT, speaks: ['gateway/2.0'] } },
    });
    // the same major: the Gateway broke its own contract, and that is what is said
    const same = await new GatewayClient({ url: 'http://g', client: 'web', fetch: named(GATEWAY_CONTRACT) }).engineAgent();
    expect(!same.ok && same.error).toMatchObject({ code: 'unavailable', message: expect.stringMatching(/broke gateway\/1\.\d+: its answer to GET \/v1\/engine\/agent breaks/) as string });
  });

  it('ADR-0055: an answer with a field a newer Gateway added is read (the Run dialog\'s engine agent)', async () => {
    const { f } = fake(() => json(200, { target: 'claude-code', harnesses: ['claude-code'], signIn: [{ harness: 'claude-code', state: 'signed-in' }], newer: { anything: true } }));
    const r = await new GatewayClient({ url: 'http://g', client: 'web', fetch: f }).engineAgent();
    expect(r).toEqual({ ok: true, value: { target: 'claude-code', harnesses: ['claude-code'] } });
    const { f: refusing } = fake(() => json(409, { code: 'conflict', message: 'Answered already.', retryable: false, hint: 'new in a later minor' }));
    expect(await new GatewayClient({ url: 'http://g', client: 'web', fetch: refusing }).me()).toEqual({ ok: false, error: { code: 'conflict', message: 'Answered already.', retryable: false } });
  });
});

/** A body that sends `chunks` then ends, or fails after them. */
function body(chunks: string[], fail = false): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const left = [...chunks];
  return new ReadableStream({
    pull(ctl) {
      const c = left.shift();
      if (c !== undefined) ctl.enqueue(enc.encode(c));
      else if (fail) ctl.error(new Error('reset'));
      else ctl.close();
    },
  });
}
const frame = (seq: number) => `id: ${String(seq)}\nevent: engine\ndata: ${JSON.stringify(event(seq))}\n\n`;

describe('GatewayClient.stream (GC5, GC6)', () => {
  it('GC5: resumes after a dropped link from the last event, with no gap and no repeat', async () => {
    const links: string[] = [];
    let call = 0;
    const { f, seen } = fake(() => {
      call++;
      if (call === 1) return new Response(body([frame(3), ': ping\n\n', 'event: other\ndata: x\n\n', frame(4)], true), { status: 200 });
      if (call === 2) return Promise.reject(new Error('down'));
      if (call === 3) return json(503, { code: 'unavailable', message: 'busy', retryable: true });
      return new Response(body([frame(5)]), { status: 200 });
    });
    const c = new GatewayClient({ url: 'http://g', client: 'web', fetch: f });
    const ctl = new AbortController();
    const got: number[] = [];
    const it = c.stream('run-1', 2, ctl.signal, (s) => links.push(s));
    for await (const e of it) {
      got.push(e.seq);
      if (e.seq === 5) ctl.abort();
    }
    expect(got).toEqual([3, 4, 5]);
    expect(seen.map((s) => header(s, 'last-event-id'))).toEqual(['2', '4', '4', '4']);
    expect(links).toEqual(['open', 'lost', 'lost', 'lost', 'open']);
  });

  it('GC6: a refusal, a body that is not a stream of events, or a gap ends the stream with why', async () => {
    const cases: Array<[Response, RegExp]> = [
      [json(404, { code: 'not_found', message: 'no such run', retryable: false }), /no such run/],
      [new Response(null, { status: 200 }), /no body/],
      [new Response(body(['event: engine\ndata: {nope\n\n']), { status: 200 }), /not JSON/],
      [new Response(body(['event: engine\ndata: {"type":"Nope","seq":1,"at":"x"}\n\n']), { status: 200 }), /an event of run-1/],
      [new Response(body([frame(9)]), { status: 200 }), /sent event 9 after 2/],
    ];
    for (const [res, why] of cases) {
      const { f } = fake(() => res);
      const it = new GatewayClient({ url: 'http://g', client: 'web', fetch: f }).stream('run-1', 2, new AbortController().signal);
      const r = await it.next();
      expect(r.done).toBe(true);
      expect(r.done === true && !r.value.ok && r.value.error.message).toMatch(why);
    }
  });

  it('GC6: stopping while connecting or reading ends quietly', async () => {
    const ctl = new AbortController();
    const { f } = fake(() => {
      ctl.abort();
      return Promise.reject(new Error('aborted'));
    });
    const r = await new GatewayClient({ url: 'http://g', client: 'web', fetch: f }).stream('run-1', 0, ctl.signal).next();
    expect(r).toEqual({ done: true, value: { ok: true, value: null } });

    const ctl2 = new AbortController();
    const { f: f2 } = fake(() => {
      const s = new ReadableStream<Uint8Array>({
        start(c) {
          ctl2.abort();
          c.error(new Error('aborted'));
        },
      });
      return new Response(s, { status: 200 });
    });
    expect(await new GatewayClient({ url: 'http://g', client: 'web', fetch: f2 }).stream('run-1', 0, ctl2.signal).next()).toEqual({ done: true, value: { ok: true, value: null } });

    const ctl3 = new AbortController();
    const { f: f3 } = fake(() => {
      ctl3.abort();
      return new Response(body([]), { status: 200 });
    });
    expect(await new GatewayClient({ url: 'http://g', client: 'web', fetch: f3 }).stream('run-1', 0, ctl3.signal).next()).toEqual({ done: true, value: { ok: true, value: null } });
  });

  it('GC7: reads the machine\'s readiness and setup, and writes its agents and secrets (GW18)', async () => {
    const view = { harnesses: [{ harness: 'claude', command: 'agent', args: [], from: 'environment' }], secrets: [{ name: 'JIRA_TOKEN', from: 'setup' }] };
    const ready = { harnesses: [], secrets: [], programs: [], servers: [], checkedAt: AT };
    const { f, seen } = fake((s) => json(200, s.url.endsWith('/readiness') ? ready : view));
    const c = new GatewayClient({ url: 'http://g', client: 'web', session: () => 's1', fetch: f });
    expect(await c.engineReadiness()).toEqual({ ok: true, value: ready });
    expect(await c.engineSetup()).toEqual({ ok: true, value: view });
    await c.putHarness('codex', { command: 'codex-acp', args: [], env: {} });
    await c.removeHarness('codex');
    await c.putSecret('JIRA_TOKEN', 's3cret');
    await c.removeSecret('JIRA_TOKEN');
    expect(seen.map((x) => `${String(x.init.method)} ${x.url}`)).toEqual([
      'POST http://g/v1/engine/readiness',
      'GET http://g/v1/engine/setup',
      'PUT http://g/v1/engine/setup/harnesses/codex',
      'DELETE http://g/v1/engine/setup/harnesses/codex',
      'PUT http://g/v1/engine/setup/secrets/JIRA_TOKEN',
      'DELETE http://g/v1/engine/setup/secrets/JIRA_TOKEN',
    ]);
    expect(bodyOf(seen[0])).toBe('{}');
    expect(bodyOf(seen[4])).toBe('{"value":"s3cret"}');
    // an answer outside the contract is the Gateway's fault, named
    const bad = new GatewayClient({ url: 'http://g', client: 'web', session: () => 's1', fetch: fake(() => json(200, { harnesses: 'x' })).f });
    expect((await bad.engineSetup()).ok).toBe(false);
  });
});
