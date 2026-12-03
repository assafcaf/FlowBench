/**
 * The ACP client against a fake agent (in process): session/new or resume, model selection,
 * text, tool calls, usage, permission questions, and the flowbench tools reached over MCP —
 * by HTTP, and through the stdio bridge for agents that cannot do HTTP.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agent as agentApp, methods, type ClientApp } from '@agentclientprotocol/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentOf, claudeMiddleware, configStore, hashOf, modelOption, type StudioEvent } from '../src/index.js';
import { agentEnv, isHandback, reportInInput, runAcpTurn, startAgent } from '../src/acp.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-acp-'));
let server: Server;
let port = 0;
const config = configStore(join(TMP, 'cfg'));
beforeAll(async () => {
  const mw = claudeMiddleware({ readDirs: [], config, probe: async () => ({ ok: true, models: null, authMethods: [] }) });
  server = createServer((req, res) => void mw(req, res, () => res.end('next')));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(TMP, { recursive: true, force: true });
});

/** Connect a client to an in-process agent. */
const connectTo = (fake: Parameters<ClientApp['connect']>[0]) => (app: ClientApp) => {
  const c = app.connect(fake);
  return { agent: c.agent, close: () => c.close() };
};

describe('the agent\'s models', () => {
  it('reads the model list from config options (flat or grouped)', () => {
    expect(modelOption([{ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ group: 'g', name: 'G', options: [{ value: 'a', name: 'A' }] }] } as never])).toEqual({ id: 'm', current: 'a', options: [{ value: 'a', name: 'A' }] });
    expect(modelOption([])).toBeNull();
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
    // the editor's Assistant is the Assistant service: its turns, questions and tools are not served here
    expect((await call('POST', '/__flowbench/claude/turn', { message: 'hi', doc: {} })).status).toBe(404);
    expect((await call('POST', '/__flowbench/claude/permission', { id: 'gone', optionId: 'yes' })).status).toBe(404);
   }, 60_000); // probing installed agents spawns processes, slow on Windows CI

  it('keeps FLOWBENCH_CLAUDE_MODEL as the default Claude model', () => {
    expect(configStore(join(TMP, 'env'), { FLOWBENCH_CLAUDE_MODEL: 'sonnet' }).load()).toEqual({ agent: 'claude', models: { claude: 'sonnet' } });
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
