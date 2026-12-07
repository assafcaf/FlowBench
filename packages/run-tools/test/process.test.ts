/**
 * The run tools' process (`src/main.ts`) on stdio, against a Gateway that carries one real engine
 * run: listed and called through an MCP client, with the grant read from its file. And the
 * Gateway's answers the client must prove: pages, refusals, a grant that ended or does not reach.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ContractError, ok } from '@flowbench/contracts';
import type { Run } from '@flowbench/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { gatewayRuns, runToolsConfig, withArgs } from '../src/index.js';
import { agent, errors, heldRun, planOf } from './support.js';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const PKG = fileURLToPath(new URL('..', import.meta.url));

const servers: Server[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => { r(); }));
  }
  expect(errors.splice(0)).toEqual([]);
});

/** Only what a child process needs: no FLOWBENCH_* of this machine. */
const baseEnv = (): Record<string, string> => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !e[0].startsWith('FLOWBENCH_')));

type Handler = (req: IncomingMessage, body: unknown, res: ServerResponse) => void;

async function gateway(handle: Handler): Promise<string> {
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      handle(req, raw === '' ? undefined : JSON.parse(raw), res);
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const a = s.address();
  if (a === null || typeof a === 'string') throw new Error('no port');
  return `http://127.0.0.1:${String(a.port)}`;
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

/** A Gateway carrying `run` as `run-1`, two events a page; every request seen, with its bearer and client. */
function carrying(run: Run, seen: string[]): Handler {
  return (req, body, res) => {
    const url = new URL(req.url ?? '/', 'http://gw');
    seen.push(`${req.method ?? ''} ${url.pathname} ${req.headers.authorization ?? ''} ${String(req.headers['flowbench-client'])}`);
    if (url.pathname === '/v1/runs/run-1/events') {
      const after = Number(url.searchParams.get('after'));
      const events = run.events.filter((e) => e.seq > after).slice(0, 2);
      json(res, 200, { runId: 'run-1', events, last: run.events.at(-1)?.seq ?? 0 });
      return;
    }
    if (url.pathname === '/v1/runs/run-1/commands' && req.method === 'POST') {
      const c = body as { type: string; body: Record<string, unknown> };
      run.control({ ...c.body, by: 'assaf', via: 'orchestrator' }).then(
        () => { json(res, 200, { runId: 'run-1', seq: run.events.at(-1)?.seq ?? 0 }); },
        (e: unknown) => { json(res, 409, { code: e instanceof ContractError ? e.code : 'conflict', message: e instanceof Error ? e.message : String(e), retryable: false }); },
      );
      return;
    }
    json(res, 404, { code: 'not_found', message: 'No.', retryable: false });
  };
}

const items = planOf([agent('a', { name: 'Slices', items: { list: 'l.md', max: 5, first: false } })], [['a']]);
const grantFile = (text = 'fbg_turn\n'): string => {
  const f = join(mkdtempSync(join(tmpdir(), 'fb-runtools-')), 'grant');
  writeFileSync(f, text, { mode: 0o600 });
  return f;
};

describe('the run tools process', () => {
  it('lists its tools and paces the run as the person, with the grant from its file', async () => {
    const { run, release } = await heldRun(items, ['- a', '- b', '- c']);
    const seen: string[] = [];
    const url = await gateway(carrying(run, seen));
    const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', MAIN, '--run', 'run-1:halt4', '--grant-file', grantFile()], cwd: PKG, env: { ...baseEnv(), FLOWBENCH_TOOLS_GATEWAY_URL: url }, stderr: 'pipe' });
    const client = new Client({ name: 'test', version: '0' });
    clients.push(client);
    await client.connect(transport);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['run_pace', 'set_run_control', 'undo_run_control']);
    const r = await client.callTool({ name: 'set_run_control', arguments: { change: { what: 'cap', at: 2 } } });
    expect(r.isError).toBeFalsy();
    expect(JSON.stringify(r.content)).toContain('at most 2 at once');
    expect(run.state.controls.cap).toBe(2);
    const no = await client.callTool({ name: 'set_run_control', arguments: { change: { what: 'cap', at: 50 } } });
    expect(no.isError).toBe(true);
    expect(seen[0]).toBe('POST /v1/runs/run-1/commands Bearer fbg_turn run-tools');
    expect(seen.filter((s) => s.startsWith('GET /v1/runs/run-1/events')).length).toBeGreaterThan(1);
    release();
    await run.settled();
  });

  it('exits 78 on a bad configuration, naming the variable and never its value', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN, '--run', 'no run!'], { cwd: PKG, env: { ...baseEnv(), FLOWBENCH_TOOLS_GATEWAY_URL: 'http://user:hunter2@gw/path' }, encoding: 'utf8' });
    expect(r.status).toBe(78);
    expect(r.stderr).toContain('FLOWBENCH_TOOLS_GATEWAY_URL');
    expect(r.stderr).toContain('FLOWBENCH_TOOLS_RUN');
    expect(r.stderr).toContain('FLOWBENCH_TOOLS_GRANT_FILE');
    expect(r.stderr).not.toContain('hunter2');
    expect(r.stdout).toBe('');
  });
});

describe('the configuration', () => {
  it('takes flags over variables, and names an unknown argument by its place', () => {
    const env = withArgs({ FLOWBENCH_TOOLS_GATEWAY_URL: 'http://gw:7430' }, ['--run=run-1', '--grant-file', '/g']);
    expect(env.ok && runToolsConfig(env.value)).toEqual({ ok: true, value: { gatewayUrl: 'http://gw:7430', run: 'run-1', grantFile: '/g', timeoutMs: 30_000 } });
    expect(withArgs({}, ['secret-value'])).toMatchObject({ ok: false, error: { message: 'Argument 1 is not a flag of this server. Use --run, --gateway or --grant-file.' } });
    expect(withArgs({}, ['--run'])).toMatchObject({ ok: false, error: { message: 'The flag --run needs a value.' } });
  });
});

describe("the client's answers from the Gateway", () => {
  const runs = (url: string, grant = ok('fbg_turn')) => gatewayRuns({ url, run: 'run-1', grant: () => Promise.resolve(grant), timeoutMs: 5000 });

  it('says a grant that ended, or one that does not reach the run, in words the agent can pass on', async () => {
    const url = await gateway((req, _b, res) => {
      if (req.method === 'GET') json(res, 401, { code: 'refused', message: 'Sign in.', retryable: false, reason: 'session' });
      else json(res, 403, { code: 'refused', message: 'A grant reaches only the project draft.', retryable: false, reason: 'grant-scope' });
    });
    expect(await runs(url).events()).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('has ended') as unknown } });
    expect(await runs(url).control({ change: { what: 'pause', paused: true } }, 'k')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('open a new talk beside the run') as unknown } });
  });

  it('passes a refusal on, and names a Gateway that answers outside its contract or not at all', async () => {
    const answers: Array<[number, unknown]> = [
      [409, { code: 'conflict', message: 'Nothing to change.', retryable: false }],
      [200, 'not json'],
      [500, { no: 'shape' }],
      [200, { runId: 'run-1', events: [{ seq: 'x' }], last: 1 }],
      [200, { events: 'no' }],
      [200, { no: 'seq' }],
    ];
    const url = await gateway((_req, _b, res) => {
      const [status, body] = answers.shift() ?? [404, {}];
      json(res, status, body);
    });
    const r = runs(url);
    expect(await r.control({ change: { what: 'pause', paused: true } }, 'k')).toEqual({ ok: false, error: { code: 'conflict', message: 'Nothing to change.', retryable: false } });
    expect(await r.events()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('not JSON') as unknown } });
    expect(await r.events()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('HTTP 500') as unknown } });
    expect(await r.events()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('a page of events') as unknown } });
    expect(await r.events()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('a page of events') as unknown } });
    expect(await r.control({ change: { what: 'pause', paused: true } }, 'k')).toMatchObject({ ok: false, error: { message: expect.stringContaining('a command') as unknown } });
    expect(await runs('http://127.0.0.1:1').events()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('does not answer') as unknown } });
    expect(await runs(url, { ok: false, error: { code: 'unavailable', message: 'The grant file cannot be used.', retryable: true } }).events()).toMatchObject({ ok: false, error: { message: 'The grant file cannot be used.' } });
  });
});

describe('the server in process', () => {
  it('serves the tools over a transport, answers a refusal as an error, and proves its configuration first', async () => {
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { startRunTools } = await import('../src/index.js');
    const { run, release } = await heldRun(items, ['- a']);
    const url = await gateway(carrying(run, []));
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    const machine = { env: { FLOWBENCH_TOOLS_GATEWAY_URL: url }, argv: ['--run', 'run-1', '--grant-file', grantFile()], nodeVersion: process.versions.node, platform: process.platform };
    const started = await startRunTools(machine, serverSide);
    expect(started).toMatchObject({ ok: true, value: { run: 'run-1' } });
    const client = new Client({ name: 'test', version: '0' });
    clients.push(client);
    await client.connect(clientSide);
    const pace = await client.callTool({ name: 'run_pace', arguments: {} });
    expect(pace.isError).toBeFalsy();
    const refused = await client.callTool({ name: 'undo_run_control', arguments: { seq: 999 } });
    expect(refused.isError).toBe(true);
    if (started.ok) await started.value.close();
    expect(await startRunTools({ ...machine, nodeVersion: '20.0.0' }, InMemoryTransport.createLinkedPair()[0])).toMatchObject({ ok: false });
    expect(await startRunTools({ ...machine, argv: ['stray'] }, InMemoryTransport.createLinkedPair()[0])).toMatchObject({ ok: false });
    expect(await startRunTools({ ...machine, argv: ['--run', 'not a run'] }, InMemoryTransport.createLinkedPair()[0])).toMatchObject({ ok: false, error: { message: expect.stringContaining('FLOWBENCH_TOOLS_RUN') as unknown } });
    release();
    await run.settled();
  });

  it('reads every page of a long log, and stops at a Gateway that never says the end', async () => {
    const { run, release } = await heldRun(items, ['- a', '- b']);
    const r = gatewayRuns({ url: await gateway(carrying(run, [])), run: 'run-1', grant: () => Promise.resolve(ok('g')), timeoutMs: 5000 });
    const all = await r.events();
    expect(all.ok && all.value.length).toBe(run.events.length);
    const endless = await gateway((_req, _b, res) => {
      json(res, 200, { runId: 'run-1', events: [{ ...run.events[0] }], last: 1_000_000 });
    });
    expect(await gatewayRuns({ url: endless, run: 'run-1', grant: () => Promise.resolve(ok('g')), timeoutMs: 5000 }).events()).toMatchObject({ ok: false, error: { message: expect.stringContaining('more than 1000 pages') as unknown } });
    release();
    await run.settled();
  });
});
