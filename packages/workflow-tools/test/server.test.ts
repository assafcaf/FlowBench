import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { SERVER_NAME, buildServer, instructions, startTools, type Machine } from '../src/index.js';
import { DOC, FAKE_TOOLS, FakeDrafts, grantFile } from './support.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()));
});

async function connect(server: { connect: (t: InMemoryTransport) => Promise<void> } | undefined, start?: (t: InMemoryTransport) => Promise<void>): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  if (server !== undefined) await server.connect(serverSide);
  if (start !== undefined) await start(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  closers.push(() => client.close());
  return client;
}

const textOf = (r: Awaited<ReturnType<Client['callTool']>>): unknown => {
  const content = Array.isArray(r.content) ? r.content : [];
  const first: unknown = content[0];
  return typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string' ? JSON.parse(first.text) : undefined;
};

describe('the MCP server', () => {
  it('lists every draft tool with its read-only hint, and answers a call with the loop\'s answer (WT1)', async () => {
    const drafts = new FakeDrafts();
    const client = await connect(buildServer({ tools: FAKE_TOOLS, drafts, project: 'demo', readOnly: false, newKey: () => 'k' }));
    const listed = await client.listTools();
    expect(listed.tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
      ['describe', true],
      ['rename', false],
      ['touch', false],
      ['half', false],
      ['help', true],
    ]);
    expect(client.getInstructions()).toBe(instructions(false));
    const r = await client.callTool({ name: 'rename', arguments: { file: 'workflow.json', name: 'second' } });
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toEqual({ ok: true, did: 'renamed', revision: 2 });
    const refused = await client.callTool({ name: 'half', arguments: { file: 'workflow.json' } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toEqual({ ok: false, error: 'This edit was refused.' });
  });

  it('says in its instructions when it is read-only (WT6)', () => {
    expect(instructions(true)).toContain('edit tools refuse');
    expect(instructions(false)).toContain('run describe again');
  });
});

describe('starting the tools (WT14)', () => {
  const machine = (env: Record<string, string>, argv: string[] = []): Machine => ({ env, argv, nodeVersion: '24.11.0', platform: process.platform });

  it('refuses an old Node, a bad argument or a bad configuration before it connects anything', async () => {
    const env = { FLOWBENCH_TOOLS_GATEWAY_URL: 'http://127.0.0.1:1', FLOWBENCH_TOOLS_GRANT_FILE: '/g' };
    const [, serverSide] = InMemoryTransport.createLinkedPair();
    const old = await startTools(FAKE_TOOLS, { ...machine(env, ['--project', 'demo']), nodeVersion: '20.0.0' }, serverSide);
    expect(old.ok ? '' : old.error.code).toBe('incompatible');
    const arg = await startTools(FAKE_TOOLS, machine(env, ['stray']), serverSide);
    expect(arg.ok ? '' : arg.error.message).toContain('Argument 1');
    const cfg = await startTools(FAKE_TOOLS, machine(env), serverSide);
    expect(cfg.ok ? '' : cfg.error.message).toContain('FLOWBENCH_TOOLS_PROJECT');
  });

  it('serves the tools over the Gateway as the person, read-only when told (WT14, WT6)', async () => {
    const seen: string[] = [];
    const gw: Server = createServer((req, res) => {
      seen.push(`${req.method ?? ''} ${req.url ?? ''} ${req.headers.authorization ?? ''}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ revision: 3, doc: DOC }));
    });
    await new Promise<void>((resolve) => gw.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => gw.close(() => { resolve(); })));
    const addr = gw.address();
    if (addr === null || typeof addr === 'string') throw new Error('no port');
    const env = { FLOWBENCH_TOOLS_GATEWAY_URL: `http://127.0.0.1:${String(addr.port)}`, FLOWBENCH_TOOLS_GRANT_FILE: grantFile('fbg_g') };
    let started: Awaited<ReturnType<typeof startTools>> | undefined;
    const client = await connect(undefined, async (t) => {
      started = await startTools(FAKE_TOOLS, machine(env, ['--project=demo', '--read-only']), t);
    });
    if (started === undefined || !started.ok) throw new Error('not started');
    closers.push(started.value.close);
    expect(started.value).toMatchObject({ project: 'demo', readOnly: true });
    expect(textOf(await client.callTool({ name: 'describe', arguments: { file: 'workflow.json' } }))).toEqual({ ok: true, doc: DOC });
    const edit = await client.callTool({ name: 'rename', arguments: { file: 'workflow.json', name: 'x' } });
    expect(edit.isError).toBe(true);
    expect(seen).toEqual(['GET /v1/projects/demo/draft Bearer fbg_g']);
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
  });
});
