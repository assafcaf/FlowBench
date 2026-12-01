/**
 * The ACP client against a fake agent (in process): session/new or resume, model selection,
 * text, tool calls, usage, permission questions, and the flowbench tools reached over MCP —
 * by HTTP, and through the stdio bridge for agents that cannot do HTTP.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { agent as agentApp, methods, type ClientApp, type ContentBlock } from '@agentclientprotocol/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import example from '../../../skills/flowbench-author/example.workflow.json' with { type: 'json' };
import { agentOf, BRIDGE, READ_ONLY, claudeMiddleware, configStore, hashOf, mcpServerFor, modelOption, realPath, runTurn, sameKey, savedChats, type StudioEvent } from '../src/index.js';
import { agentEnv, isHandback, reportInInput, runAcpTurn, startAgent } from '../src/acp.js';

const DOC = example as unknown as WorkflowFile;
const TMP = mkdtempSync(join(tmpdir(), 'fb-acp-'));
let server: Server;
let port = 0;
const config = configStore(join(TMP, 'cfg'));
beforeAll(async () => {
  const mw = claudeMiddleware({ readDirs: [], config, chats: savedChats(join(TMP, 'chats')), probe: async () => ({ ok: true, models: null, authMethods: [] }) });
  server = createServer((req, res) => void mw(req, res, () => res.end('next')));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(TMP, { recursive: true, force: true });
});

interface FakeLog {
  newSessions: number;
  resumed: string[];
  setModel: string[];
  prompts: ContentBlock[][];
  mcp: unknown[];
  permission?: unknown;
  reads?: unknown[];
}

/** A fake ACP agent: it reports a model option, calls the flowbench tools over MCP and asks one permission. */
function fakeAgent(log: FakeLog, opts: { http: boolean; resume: boolean; ask?: boolean; reads?: string[] }) {
  return agentApp({ name: 'fake' })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: { mcpCapabilities: { http: opts.http }, promptCapabilities: { image: false }, sessionCapabilities: { ...(opts.resume ? { resume: {} } : {}), systemPrompt: {} } },
      agentInfo: { name: 'fake', version: '9.9.9' },
      authMethods: [],
    }))
    .onRequest(methods.agent.session.new, ({ params }) => {
      log.newSessions++;
      log.mcp.push(params.mcpServers);
      return { sessionId: `s${log.newSessions}`, configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'small', options: [{ value: 'small', name: 'Small' }, { value: 'big', name: 'Big' }] }] };
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      log.resumed.push(params.sessionId);
      return {};
    })
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      log.setModel.push(String((params as { value: unknown }).value));
      return { configOptions: [] };
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      log.prompts.push(params.prompt);
      const sessionId = params.sessionId;
      const say = (text: string) => client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
      await say('Working. ');
      // Call the flowbench tools the way a real agent does: an MCP client on the URL it was given.
      const srv = (log.mcp.at(-1) as Array<{ url?: string; args?: string[] }>)[0]!;
      const url = srv.url ?? srv.args![1]!;
      const mcp = new Client({ name: 'fake', version: '1' });
      await mcp.connect(new StreamableHTTPClientTransport(new URL(url)));
      await mcp.callTool({ name: 'set_harness', arguments: { file: 'workflow.json', description: 'Set by the fake agent' } });
      await mcp.close();
      await client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'r1', title: 'Read notes.md', kind: 'read', status: 'completed' } });
      if (opts.reads) {
        // Reads at once, the way Claude Code fires them in parallel.
        log.reads = await Promise.all(
          opts.reads.map(async (p, i) =>
            (
              await client.request(methods.client.session.requestPermission, {
                sessionId,
                toolCall: { toolCallId: `rd${i}`, title: `Read ${p}`, kind: 'read', locations: [{ path: p }], rawInput: { file_path: p } },
                options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
              })
            ).outcome,
          ),
        );
      }
      if (opts.ask) {
        const r = await client.request(methods.client.session.requestPermission, {
          sessionId,
          toolCall: { toolCallId: 'x1', title: 'Run npm test', kind: 'execute' },
          options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
        });
        log.permission = r.outcome;
      }
      await client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 0.25, currency: 'USD' } } });
      await say('Done.');
      return { stopReason: 'end_turn' as const };
    });
}

const connectTo = (fake: ReturnType<typeof fakeAgent>) => (app: ClientApp) => {
  const c = app.connect(fake);
  return { agent: c.agent, close: () => c.close() };
};

async function turn(fake: ReturnType<typeof fakeAgent>, extra: Partial<Parameters<typeof runTurn>[0]> = {}, answer?: string, model?: string) {
  const events: StudioEvent[] = [];
  await runTurn(
    { message: 'Rename it', doc: DOC, mode: 'edit', ...extra },
    {
      emit: (e) => events.push(e),
      agent: agentOf('claude')!,
      ...(model ? { model } : {}),
      mcpBase: `http://127.0.0.1:${port}/__flowbench/claude/mcp`,
      askPermission: async () => answer,
      connect: connectTo(fake),
      turnId: 't1',
    },
  );
  return events;
}

describe('ACP turn with a fake agent', () => {
  it('streams text, the tools edit the open workflow over MCP (HTTP), usage and done', async () => {
    const log: FakeLog = { newSessions: 0, resumed: [], setModel: [], prompts: [], mcp: [] };
    const events = await turn(fakeAgent(log, { http: true, resume: true }), {}, undefined, 'big');
    expect(events.find((e) => e.type === 'session')).toMatchObject({ id: 's1', agent: 'claude', model: 'big', resumed: false });
    expect(log.setModel).toEqual(['big']);
    expect((log.mcp[0] as Array<{ type: string }>)[0]!.type).toBe('http');
    const doc = events.filter((e) => e.type === 'doc').at(-1) as Extract<StudioEvent, { type: 'doc' }>;
    expect(doc.doc.harness.description).toBe('Set by the fake agent');
    expect(events.filter((e) => e.type === 'tool').map((e) => (e as { name: string }).name)).toEqual(['set_harness', 'Read notes.md']);
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toBe('Working. Done.');
    expect(events.at(-1)).toMatchObject({ type: 'done', ok: true, costUsd: 0.25 });
    // An agent that takes a system prompt gets the instructions there, not in the message.
    expect(JSON.stringify(log.prompts[0])).not.toContain('<instructions>');
  });

  it('locked: an edit asks to open edit mode; "keep" refuses and nothing changes', async () => {
    const log: FakeLog = { newSessions: 0, resumed: [], setModel: [], prompts: [], mcp: [] };
    const events = await turn(fakeAgent(log, { http: true, resume: true }), { mode: 'ask' }, 'keep');
    expect(events.find((e) => e.type === 'permission')).toMatchObject({ id: 't1-edit', kind: 'edit-mode', options: [{ optionId: 'open' }, { optionId: 'keep' }] });
    expect(events.filter((e) => e.type === 'doc')).toEqual([]);
    expect(events.find((e) => e.type === 'tool')).toMatchObject({ name: 'set_harness', ok: false, error: READ_ONLY });
    expect(JSON.stringify(log.prompts[0])).toContain('the workflow is locked');
  });

  it('locked: "Open edit mode and continue" lets the same call go on', async () => {
    const log: FakeLog = { newSessions: 0, resumed: [], setModel: [], prompts: [], mcp: [] };
    const events = await turn(fakeAgent(log, { http: true, resume: true }), { mode: 'ask' }, 'open');
    expect(events.find((e) => e.type === 'permission-done')).toMatchObject({ id: 't1-edit', optionId: 'open' });
    expect(events.find((e) => e.type === 'tool')).toMatchObject({ name: 'set_harness', ok: true });
    expect((events.filter((e) => e.type === 'doc').at(-1) as Extract<StudioEvent, { type: 'doc' }>).doc.harness.description).toBe('Set by the fake agent');
  });

  it('asks the person before other tools and passes the answer on', async () => {
    const log: FakeLog = { newSessions: 0, resumed: [], setModel: [], prompts: [], mcp: [] };
    const events = await turn(fakeAgent(log, { http: true, resume: false, ask: true }), {}, 'no');
    expect(events.find((e) => e.type === 'permission')).toMatchObject({ id: 't1-1', title: 'Run npm test', options: [{ optionId: 'yes' }, { optionId: 'no' }] });
    expect(log.permission).toEqual({ outcome: 'selected', optionId: 'no' });
    const cancelled = await turn(fakeAgent(log, { http: true, resume: false, ask: true }), {}, undefined);
    expect(cancelled.at(-1)).toMatchObject({ type: 'done' });
    expect(log.permission).toEqual({ outcome: 'cancelled' });
  });

  it('resumes only when agent, model, folder and instructions match; else starts fresh', async () => {
    const log: FakeLog = { newSessions: 0, resumed: [], setModel: [], prompts: [], mcp: [] };
    const first = await turn(fakeAgent(log, { http: true, resume: true }));
    const s = first.find((e) => e.type === 'session') as Extract<StudioEvent, { type: 'session' }>;
    const key = { agent: s.agent, cwd: s.cwd, instructions: s.instructions };
    await turn(fakeAgent(log, { http: true, resume: true }), { resume: { sessionId: s.id, key } });
    expect(log.resumed).toEqual(['s1']);
    expect(log.newSessions).toBe(1);
    await turn(fakeAgent(log, { http: true, resume: true }), { resume: { sessionId: s.id, key: { ...key, model: 'big' } } });
    expect(log.newSessions).toBe(2); // model changed: fresh session
    await turn(fakeAgent(log, { http: true, resume: true }), { resume: { sessionId: s.id, key: { ...key, instructions: 'other' } } });
    expect(log.newSessions).toBe(3);
    expect(sameKey(key, { ...key })).toBe(true);
    expect(sameKey(undefined, key)).toBe(false);
    expect(hashOf('a')).not.toBe(hashOf('b'));
  });

  it('an agent without HTTP MCP gets the stdio bridge, and without a system prompt option the instructions come first', async () => {
    const log: FakeLog = { newSessions: 0, resumed: [], setModel: [], prompts: [], mcp: [] };
    const plain = agentApp({ name: 'plain' })
      .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }))
      .onRequest(methods.agent.session.new, ({ params }) => {
        log.mcp.push(params.mcpServers);
        return { sessionId: 'p1' };
      })
      .onRequest(methods.agent.session.prompt, ({ params }) => {
        log.prompts.push(params.prompt);
        return { stopReason: 'end_turn' as const };
      });
    await turn(plain as never, { attachments: [{ kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'AA==' }] });
    const srv = (log.mcp[0] as Array<{ command?: string; args?: string[] }>)[0]!;
    expect(srv.args?.[0]).toBe(BRIDGE);
    const p = JSON.stringify(log.prompts[0]);
    expect(p).toContain('<instructions>');
    expect(p).toContain('does not take images');
    expect(mcpServerFor({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } }, 'http://x')).toMatchObject({ type: 'http', url: 'http://x' });
  });

  it('reads the model list from config options (flat or grouped)', () => {
    expect(modelOption([{ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ group: 'g', name: 'G', options: [{ value: 'a', name: 'A' }] }] } as never])).toEqual({ id: 'm', current: 'a', options: [{ value: 'a', name: 'A' }] });
    expect(modelOption([])).toBeNull();
  });
});

describe('the stdio bridge', () => {
  it('relays MCP from stdio to the HTTP tools', async () => {
    const store = { exists: () => true, read: () => ({ doc: structuredClone(DOC), created: false }), write: () => {} };
    const { bindTools } = await import('../src/index.js');
    const { token, release } = bindTools({ store, emit: () => {}, cwd: TMP, canEdit: false });
    const p = spawn(process.execPath, [BRIDGE, `http://127.0.0.1:${port}/__flowbench/claude/mcp/${token}`], { stdio: ['pipe', 'pipe', 'pipe'] });
    const lines: Array<Record<string, unknown>> = [];
    p.stdout.on('data', (d: Buffer) => lines.push(...d.toString().trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)));
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n');
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    for (let i = 0; i < 100 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    p.kill();
    release();
    expect(lines[0]).toMatchObject({ id: 1, result: { serverInfo: { name: 'flowbench' } } });
    const tools = ((lines[1]!.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
    expect(tools).toContain('set_harness');
    expect(tools).not.toContain('diff');
  });
});

describe('settings and agent routes', () => {
  const call = (method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
      const rq = request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json' } }, (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => resolve({ status: res.statusCode!, json: JSON.parse(t) as Record<string, unknown> }));
      });
      rq.on('error', reject);
      rq.end(body === undefined ? undefined : JSON.stringify(body));
    });

  it('lists agents, saves the choice, tests one', async () => {
    const a = await call('GET', '/__flowbench/claude/agents');
    expect((a.json.agents as Array<{ id: string }>).map((x) => x.id)).toEqual(['claude', 'codex', 'gemini', 'pi']);
    expect(a.json.config).toEqual({ agent: 'claude', models: {} });
    expect((await call('PUT', '/__flowbench/claude/config', { agent: 'gemini', models: { gemini: 'gemini-2.5-pro', claude: 'bad model!' } })).json).toEqual({ ok: true, config: { agent: 'gemini', models: { gemini: 'gemini-2.5-pro' } } });
    expect((await call('GET', '/__flowbench/claude/status')).json).toMatchObject({ agent: 'gemini', agentName: 'Gemini CLI', model: 'gemini-2.5-pro' });
    expect((await call('PUT', '/__flowbench/claude/config', { agent: 'gpt' })).status).toBe(400);
    expect((await call('POST', '/__flowbench/claude/agents/test', { agent: 'claude' })).json).toMatchObject({ ok: true });
    expect((await call('POST', '/__flowbench/claude/agents/test', { agent: 'nope' })).status).toBe(400);
    expect((await call('POST', '/__flowbench/claude/permission', { id: 'gone', optionId: 'yes' })).status).toBe(404);
    expect((await call('POST', '/__flowbench/claude/mcp/unknown-token', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(404);
   }, 60_000); // probing installed agents spawns processes, slow on Windows CI

  it('keeps FLOWBENCH_CLAUDE_MODEL as the default Claude model', () => {
    expect(configStore(join(TMP, 'env'), { FLOWBENCH_CLAUDE_MODEL: 'sonnet' }).load()).toEqual({ agent: 'claude', models: { claude: 'sonnet' } });
  });
});

describe('reads outside the open folders (the panel asks)', () => {
  const base = mkdtempSync(join(tmpdir(), 'fb-reads-'));
  const pad = join(base, 'pad', '.work');
  const other = join(base, 'other');
  mkdirSync(pad, { recursive: true });
  mkdirSync(other, { recursive: true });
  writeFileSync(join(pad, 'flow.html'), '<p>x</p>');
  writeFileSync(join(pad, 'notes.md'), 'x');
  writeFileSync(join(other, 'a.md'), 'x');
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  async function readTurn(reads: string[], answers: string[], message = 'Build it') {
    const log: FakeLog = { newSessions: 0, resumed: [], setModel: [], prompts: [], mcp: [] };
    const allowed: string[] = [];
    const events: StudioEvent[] = [];
    const asked: string[] = [];
    await runTurn(
      { message, doc: DOC, mode: 'edit' },
      {
        emit: (e) => events.push(e),
        agent: agentOf('claude')!,
        mcpBase: `http://127.0.0.1:${port}/__flowbench/claude/mcp`,
        readAccess: { allowed: () => allowed, remember: (d) => allowed.push(d) },
        askPermission: async (id) => {
          asked.push(id);
          return answers.shift();
        },
        connect: connectTo(fakeAgent(log, { http: true, resume: false, reads })),
        turnId: 'r',
      },
    );
    return { log, allowed, events, asked };
  }

  it('asks with the path; "always" remembers the folder, and a second read there waits and goes through', async () => {
    const { log, allowed, events } = await readTurn([join(pad, 'flow.html'), join(pad, 'notes.md')], ['always']);
    const asks = events.filter((e) => e.type === 'permission') as Array<Extract<StudioEvent, { type: 'permission' }>>;
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ kind: 'read', detail: join(pad, 'flow.html'), folder: realPath(pad), options: [{ optionId: 'once' }, { optionId: 'always' }, { optionId: 'deny' }] });
    expect(allowed).toEqual([realPath(pad)]);
    expect(log.reads).toEqual([{ outcome: 'selected', optionId: 'yes' }, { outcome: 'selected', optionId: 'yes' }]);
  });
  it('"this time" opens the folder for the turn only; deny refuses', async () => {
    const once = await readTurn([join(pad, 'flow.html'), join(other, 'a.md')], ['once', 'deny']);
    expect(once.allowed).toEqual([]);
    expect(once.log.reads).toEqual([{ outcome: 'selected', optionId: 'yes' }, { outcome: 'selected', optionId: 'no' }]);
  });
  it('a file the person names in the message, or an attached file, opens without asking', async () => {
    const named = await readTurn([join(pad, 'flow.html')], [], `please build ${pathToFileURL(join(pad, 'flow.html')).href}`);
    expect(named.asked).toEqual([]);
    expect(named.log.reads).toEqual([{ outcome: 'selected', optionId: 'yes' }]);
    const saved = join(tmpdir(), 'flowbench-attachments', 'x', 'spec.pdf');
    const att = await readTurn([saved], []);
    expect(att.asked).toEqual([]);
  });
});

describe('reportInInput', () => {
  it("finds the REPORT line an agent hands back in a tool's input, last one wins", () => {
    expect(reportInInput({ message: 'Here is my question.\n\nREPORT spec ASK Which venues first?' })).toBe('REPORT spec ASK Which venues first?');
    expect(reportInInput({ message: '`REPORT spec DONE`', other: 1 })).toBe('REPORT spec DONE');
    expect(reportInInput({ command: 'ls' })).toBeUndefined();
    expect(reportInInput(undefined)).toBeUndefined();
    // only the handback's message: a REPORT line in a file it writes or a command it runs is text
    expect(reportInInput({ content: 'Example: REPORT spec DONE', file_path: 'notes.md' })).toBeUndefined();
    expect(reportInInput({ command: 'echo "REPORT spec ASK x?"' })).toBeUndefined();
  });
  it('only SubagentHandback hands back a report: by its tool name, else its title', () => {
    expect(isHandback({ tool: 'SubagentHandback', title: 'Hand back' })).toBe(true);
    expect(isHandback({ title: 'SubagentHandback' })).toBe(true);
    expect(isHandback({ tool: 'Write', title: 'SubagentHandback' })).toBe(false);
    expect(isHandback({ tool: 'Bash' })).toBe(false);
  });
});

describe("a run's agent process", () => {
  it("gets the run's environment on top of the server's, so Claude Code loads none of the account's connectors", async () => {
    expect(agentOf('claude')!.runEnv).toEqual({ ENABLE_CLAUDEAI_MCP_SERVERS: 'false' });
    expect(agentEnv(undefined, { A: '1' })).toEqual({ A: '1' });
    expect(agentEnv({ B: '2' }, { A: '1', B: 'x' })).toEqual({ A: '1', B: '2' });
    const dir = mkdtempSync(join(tmpdir(), 'fb-env-'));
    const out = join(dir, 'env.txt');
    const { proc } = startAgent({ command: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(out)}, String(process.env.ENABLE_CLAUDEAI_MCP_SERVERS))`] }, dir, agentOf('claude')!.runEnv);
    await new Promise((r) => proc.once('exit', r));
    expect(readFileSync(out, 'utf8')).toBe('false');
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('the cost of a turn', () => {
  it("counts all of a resumed session's cost: each turn is a new process, whose total starts again from 0", async () => {
    // as claude-agent-acp 0.113.0 reports it (measured 2026-12-01): one usage_update with the process's total, at the end
    const app = agentApp({ name: 'fake' })
      .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: {}, promptCapabilities: {}, sessionCapabilities: { resume: {} } }, agentInfo: { name: 'fake', version: '1' }, authMethods: [] }))
      .onRequest(methods.agent.session.resume, () => ({}))
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'usage_update', used: 4195, size: 200000, cost: { amount: 0.18, currency: 'USD' } } });
        return { stopReason: 'end_turn' };
      });
    const events: StudioEvent[] = [];
    const key = { agent: 'claude', cwd: tmpdir(), instructions: hashOf('\n' + tmpdir()) };
    await runAcpTurn({ agent: agentOf('claude')!, cwd: tmpdir(), readDirs: [tmpdir()], instructions: '', prompt: [{ type: 'text', text: 'two' }], resume: { sessionId: 's1', key }, emit: (e) => events.push(e), askPermission: async () => undefined, connect: connectTo(app as never) });
    expect(events.find((e) => e.type === 'session')).toMatchObject({ resumed: true });
    expect(events.at(-1)).toMatchObject({ type: 'done', ok: true, costUsd: 0.18 });
  });
});
