import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agent as agentApp, methods, type ClientApp, type InitializeResponse } from '@agentclientprotocol/sdk';
import { runAcpTurn } from '../src/acp.js';
import { agentOf } from '../src/agents.js';
import type { StudioEvent } from '../src/events.js';
import type { PluginDef, WorkflowFile } from '@flowbench/schema';
import { acpServers, expand, needsProblem, repoSettings } from '../src/runs/needs.js';

const LINEAR: PluginDef = { name: 'linear', description: 'Linear', provides: ['tracker'], servers: [{ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer ${LINEAR_KEY}' } }] };
const LOCAL: PluginDef = { name: 'jira-token', description: 'Jira', provides: ['tracker'], servers: [{ name: 'jira', transport: 'stdio', command: 'uvx', args: ['mcp-atlassian'], env: { JIRA_URL: '${JIRA_URL:-https://acme.atlassian.net}', JIRA_API_TOKEN: '${JIRA_API_TOKEN}' } }] };
const init = (mcp: { http?: boolean; sse?: boolean } = {}) => ({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: mcp } }) as unknown as InitializeResponse;
const tools = (p: PluginDef) => p.servers.map((server, i) => ({ need: 'tracker', plugin: p, server, as: i ? `tracker-${i + 1}` : 'tracker' }));

const def = (): WorkflowFile =>
  ({
    library: { agents: [], skills: [], rules: [], artifacts: [], scripts: [], plugins: [LINEAR, LOCAL] },
    workflows: [{ id: 'w', name: 'W', description: '', connections: [], steps: [{ id: 'file', kind: 'agent', name: 'File the ticket', agent: 'a', task: '', needs: ['tracker'] }] }],
  }) as unknown as WorkflowFile;

describe('a step’s needs at run time', () => {
  it('fills ${NAME} from the environment, with defaults, and names what is unset', () => {
    expect(expand('Bearer ${K}', { K: 'x' }, 'p')).toBe('Bearer x');
    expect(expand('${U:-https://d}', {}, 'p')).toBe('https://d');
    expect(() => expand('${MISSING}', {}, 'jira')).toThrow(/Plugin "jira" reads MISSING, which is not set/);
  });

  it("gives an agent its pick's servers in ACP's shape: stdio always, http only where it says it can", () => {
    expect(acpServers(tools(LOCAL), init(), 'Codex', { JIRA_API_TOKEN: 't' })).toEqual([
      { name: 'tracker', command: 'uvx', args: ['mcp-atlassian'], env: [{ name: 'JIRA_URL', value: 'https://acme.atlassian.net' }, { name: 'JIRA_API_TOKEN', value: 't' }] },
    ]);
    expect(acpServers(tools(LINEAR), init({ http: true }), 'Claude Code', { LINEAR_KEY: 'k' })).toEqual([
      { type: 'http', name: 'tracker', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer k' }] },
    ]);
    expect(() => acpServers(tools(LINEAR), init(), 'Gemini CLI', { LINEAR_KEY: 'k' })).toThrow(/Gemini CLI takes only local MCP servers/);
  });

  it('reads the pick from the run checkout first, then the repo, and stops a run whose pick is open or wrong', () => {
    const root = mkdtempSync(join(tmpdir(), 'fb-needs-'));
    const [co, repoDir] = [join(root, 'co'), join(root, 'repo')];
    for (const d of [co, repoDir]) mkdirSync(join(d, '.flowbench'), { recursive: true });
    writeFileSync(join(repoDir, '.flowbench', 'config.env'), 'use_tracker=linear\n');
    expect(repoSettings([co, repoDir])('use_tracker')).toBe('linear');
    expect(needsProblem(def(), repoSettings([co, repoDir]))).toBeUndefined();
    writeFileSync(join(co, '.flowbench', 'config.env'), 'use_tracker=\n');
    expect(needsProblem(def(), repoSettings([co, repoDir]))).toMatch(/"File the ticket" needs a tracker, and this repo has not picked one/);
    writeFileSync(join(co, '.flowbench', 'config.env'), 'use_tracker=trello\n');
    expect(needsProblem(def(), repoSettings([co, repoDir]))).toMatch(/picks "trello".*linear or jira-token/);
  });
});

/** A fake ACP agent that only says what it was given. */
function fake(seen: unknown[], http: boolean) {
  return agentApp({ name: 'fake' })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http }, promptCapabilities: {}, sessionCapabilities: {} }, agentInfo: { name: 'fake', version: '1' }, authMethods: [] }))
    .onRequest(methods.agent.session.new, ({ params }) => {
      seen.push(params.mcpServers);
      return { sessionId: 's1' };
    })
    .onRequest(methods.agent.session.prompt, () => ({ stopReason: 'end_turn' as const }));
}

async function turn(app: ReturnType<typeof fake>, extraServers: (i: InitializeResponse) => ReturnType<typeof acpServers>) {
  const events: StudioEvent[] = [];
  await runAcpTurn({
    agent: agentOf('claude')!,
    cwd: tmpdir(),
    readDirs: [],
    instructions: '',
    prompt: [{ type: 'text', text: 'File it.' }],
    extraServers,
    permissions: 'ask',
    emit: (e) => events.push(e),
    askPermission: async () => undefined,
    connect: (a: ClientApp) => {
      const c = a.connect(app);
      return { agent: c.agent, close: () => c.close() };
    },
  });
  return events;
}

describe('a step session over ACP', () => {
  it("opens with the pick's servers and nothing else of ours", async () => {
    const seen: unknown[] = [];
    const events = await turn(fake(seen, true), (i) => acpServers(tools(LINEAR), i, 'Claude Code', { LINEAR_KEY: 'k' }));
    expect(seen).toEqual([[{ type: 'http', name: 'tracker', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer k' }] }]]);
    expect(events.at(-1)).toMatchObject({ type: 'done', ok: true });
  });

  it('ends the turn with a plain message when the agent cannot take the server', async () => {
    const seen: unknown[] = [];
    const events = await turn(fake(seen, false), (i) => acpServers(tools(LINEAR), i, 'Fake', { LINEAR_KEY: 'k' }));
    expect(seen).toEqual([]);
    expect(JSON.stringify(events.at(-1))).toContain('Fake takes only local MCP servers');
  });
});
