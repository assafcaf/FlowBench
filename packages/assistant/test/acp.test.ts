/**
 * The ACP turn runner (src/acp.ts): session updates become `Update`s, tool servers and the message
 * become ACP's shapes, and a turn runs end to end against a fake agent that speaks the protocol.
 */
import { methods, type InitializeResponse } from '@agentclientprotocol/sdk';
import type { AgentCommand, Connect } from '@flowbench/agent-acp';
import { describe, expect, it } from 'vitest';
import { Translator, acpCheck, acpTurns, contentOf, mcpServers, merge, pathsOf, resultOf, serverToolOf } from '../src/acp.js';
import type { Ask, TurnCall, Update } from '../src/turns.js';
import { fakeAgent, update, type Fake, type Script } from './fake-agent.js';

const AGENT: AgentCommand = { command: 'agent-{cwd}', args: ['--in', '{cwd}', '--say', '{instructions}'], env: { WORK: '{cwd}/w', TOLD: '{instructions}' } };

interface Seen {
  reports: Update[];
  asked: Ask[];
}

function call(o: Partial<TurnCall> & { answer?: (q: Ask) => string | null } = {}): TurnCall & Seen {
  const reports: Update[] = [];
  const asked: Ask[] = [];
  const { answer, ...rest } = o;
  return {
    conversation: 'c1',
    turn: 't1',
    cwd: '/data/conversations/c1',
    prompt: [{ type: 'text', text: 'Hello there.' }],
    session: undefined,
    instructions: undefined,
    servers: [],
    signal: new AbortController().signal,
    report: (u) => {
      reports.push(u);
    },
    ask: (q) => {
      asked.push(q);
      return Promise.resolve(answer === undefined ? null : answer(q));
    },
    ...rest,
    reports,
    asked,
  };
}

function run(f: Fake, c: TurnCall, agent: AgentCommand = AGENT): ReturnType<ReturnType<typeof acpTurns>> {
  return acpTurns({ agent, env: { PATH: '/bin', GONE: undefined }, connect: f.connect })(c);
}

const texts = (blocks: unknown[]): string[] => blocks.map((b) => (typeof b === 'object' && b !== null && 'text' in b && typeof b.text === 'string' ? b.text : `<${JSON.stringify(b)}>`));

describe('Translator', () => {
  it('reports text and thought chunks, with the subagent call they belong to', () => {
    const t = new Translator();
    expect(t.take({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi.' } })).toEqual([{ kind: 'say', text: 'Hi.', thought: false }]);
    expect(t.take({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hmm.' }, _meta: { claudeCode: { parentToolUseId: 'task1' } } })).toEqual([{ kind: 'say', text: 'Hmm.', thought: true, parent: 'task1' }]);
    // nothing to say: nothing reported
    expect(t.take({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'x', mimeType: 'image/png' } })).toEqual([]);
    expect(t.take({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } })).toEqual([]);
  });

  it('reports a tool call once when it runs and once when it ends, a late repeat of its end ignored', () => {
    const t = new Translator();
    expect(t.take({ sessionUpdate: 'tool_call', toolCallId: 'k1', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' }, _meta: { claudeCode: { parentToolUseId: 'task1' } } })).toEqual([
      { kind: 'tool', call: 'k1', toolKind: 'execute', parent: 'task1', title: 'Ran npm test', status: 'running' },
    ]);
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'in_progress' })).toEqual([]);
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'completed' })).toEqual([{ kind: 'tool', call: 'k1', toolKind: 'execute', title: 'Ran npm test', status: 'completed' }]);
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'completed' })).toEqual([]);
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'failed' })).toEqual([]);
  });

  it('names a call by its tool when nothing else says what it is', () => {
    const t = new Translator();
    expect(t.take({ sessionUpdate: 'tool_call', toolCallId: 'k2', title: 'Tool', status: 'pending', _meta: { claudeCode: { toolName: 'mcp__flowbench__validate' } } })).toEqual([{ kind: 'tool', call: 'k2', title: 'mcp__flowbench__validate', status: 'running' }]);
    // an update that first names the call, already ended: both lines at once
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k3', title: 'Read notes.md', kind: 'read', status: 'completed' })).toEqual([
      { kind: 'tool', call: 'k3', toolKind: 'read', title: 'Read notes.md', status: 'running' },
      { kind: 'tool', call: 'k3', toolKind: 'read', title: 'Read notes.md', status: 'completed' },
    ]);
  });

  it('gives a failed call the tail of its own output as its error, or "failed"', () => {
    const t = new Translator();
    t.take({ sessionUpdate: 'tool_call', toolCallId: 'k1', title: 'Run the tests', status: 'pending' });
    const content = [
      { type: 'content', content: { type: 'text', text: 'line 1\nline 2\n\n' } },
      { type: 'diff', path: '/x', newText: 'y' },
      { type: 'content', content: { type: 'text', text: 'line 3\r\nline 4   ' } },
    ];
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'failed', content })).toEqual([{ kind: 'tool', call: 'k1', title: 'Run the tests', status: 'failed', error: 'line 2\nline 3\nline 4' }]);
    t.take({ sessionUpdate: 'tool_call', toolCallId: 'k2', title: 'Write', status: 'pending' });
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k2', status: 'failed', content: [] })).toEqual([{ kind: 'tool', call: 'k2', title: 'Write', status: 'failed', error: 'failed' }]);
    t.take({ sessionUpdate: 'tool_call', toolCallId: 'k3', title: 'Long', status: 'pending' });
    const long = t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'k3', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'x'.repeat(500) } }] });
    const error = long[0]?.kind === 'tool' ? long[0].error : undefined;
    expect(error?.length).toBe(300);
    expect(error?.startsWith('…')).toBe(true);
  });

  it('ignores a call with no id, and updates it does not know', () => {
    const t = new Translator();
    expect(t.take({ sessionUpdate: 'tool_call', title: 'Nameless', status: 'pending' })).toEqual([]);
    expect(t.take({ sessionUpdate: 'tool_call', toolCallId: '', title: 'Nameless', status: 'pending' })).toEqual([]);
    expect(t.take({ sessionUpdate: 'available_commands_update', availableCommands: [] })).toEqual([]);
    expect(t.take({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } })).toEqual([]);
    expect(t.take('not an update')).toEqual([]);
    expect(t.take(null)).toEqual([]);
  });

  it('maps the plan\'s states, and leaves out entries with no words', () => {
    const t = new Translator();
    expect(
      t.take({
        sessionUpdate: 'plan',
        entries: [
          { content: 'Read', status: 'completed', priority: 'high' },
          { content: 'Write', status: 'in_progress', priority: 'high' },
          { content: 'Check', status: 'pending', priority: 'low' },
          { content: 'Odd', status: 'whatever', priority: 'low' },
          { content: '', status: 'pending', priority: 'low' },
          'junk',
        ],
      }),
    ).toEqual([
      {
        kind: 'plan',
        entries: [
          { text: 'Read', state: 'done' },
          { text: 'Write', state: 'running' },
          { text: 'Check', state: 'pending' },
          { text: 'Odd', state: 'pending' },
        ],
      },
    ]);
    expect(t.take({ sessionUpdate: 'plan' })).toEqual([{ kind: 'plan', entries: [] }]);
  });
});

describe('mcpServers', () => {
  const init = (http: boolean): InitializeResponse => ({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http } }, authMethods: [] });

  it('gives a local server its arguments and its environment as name/value pairs', () => {
    expect(mcpServers([{ type: 'stdio', name: 'fb', command: 'flowbench-mcp', args: ['--ref', 'p1'], env: { A: '1', B: '2' } }], init(false))).toEqual([
      { name: 'fb', command: 'flowbench-mcp', args: ['--ref', 'p1'], env: [{ name: 'A', value: '1' }, { name: 'B', value: '2' }] },
    ]);
  });

  it('refuses an HTTP server when the agent takes only local ones, and gives it when it takes HTTP', () => {
    const http = { type: 'http' as const, name: 'web', url: 'https://tools.example/mcp', headers: { authorization: 'Bearer x' } };
    expect(() => mcpServers([http], init(false))).toThrow('The tool server "web" is reached over HTTP, and this agent takes only local servers.');
    expect(() => mcpServers([http], { protocolVersion: 1, authMethods: [] })).toThrow('"web"');
    expect(mcpServers([http], init(true))).toEqual([{ type: 'http', name: 'web', url: 'https://tools.example/mcp', headers: [{ name: 'authorization', value: 'Bearer x' }] }]);
  });
});

describe('contentOf', () => {
  const prompt = [
    { type: 'image' as const, mimeType: 'image/png', data: 'aGk=', name: 'shot.png' },
    { type: 'text' as const, text: 'Look.' },
  ];

  it('sends an image as an image to an agent that takes images', () => {
    expect(contentOf(prompt, true)).toEqual([
      { type: 'image', mimeType: 'image/png', data: 'aGk=' },
      { type: 'text', text: 'Look.' },
    ]);
  });

  it('tells an agent that does not take images that one was attached', () => {
    expect(contentOf(prompt, false)).toEqual([
      { type: 'text', text: '(The image shot.png was attached, and this agent does not take images.)' },
      { type: 'text', text: 'Look.' },
    ]);
  });
});

describe('acpTurns', () => {
  it('starts the agent in the conversation\'s folder and tells a new session the instructions first', async () => {
    const f = fakeAgent({
      model: 'opus',
      info: { name: 'claude-agent-acp', title: 'Claude Code', version: '1' },
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedReadTokens: 3 },
      prompt: async ({ sessionId, client }) => {
        await update(client, sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
        return 'end_turn';
      },
    });
    const c = call({ instructions: { text: 'You help with workflows.', via: 'prompt' }, servers: [{ type: 'stdio', name: 'fb', command: 'fb-mcp', args: [], env: {} }] });
    const end = await run(f, c);
    expect(end).toEqual({ stopReason: 'end_turn', tokens: { input: 10, output: 5, cacheRead: 3 }, model: 'opus', agent: 'Claude Code' });
    expect(f.log.launches).toEqual([
      { command: 'agent-/data/conversations/c1', args: ['--in', '/data/conversations/c1', '--say', ''], cwd: '/data/conversations/c1', env: { PATH: '/bin', WORK: '/data/conversations/c1/w', TOLD: '' } },
    ]);
    expect(f.log.news).toEqual([{ cwd: '/data/conversations/c1', mcpServers: [{ name: 'fb', command: 'fb-mcp', args: [], env: [] }] }]);
    expect(f.log.prompts.map(texts)).toEqual([['You help with workflows.', 'Hello there.']]);
    expect(c.reports).toEqual([
      { kind: 'session', session: 's1', resumed: false },
      { kind: 'say', text: 'Done.', thought: false },
    ]);
    expect(f.log.closed).toBe(1);
  });

  it('gives instructions through _meta when the profile says so, never in the prompt', async () => {
    const f = fakeAgent();
    const agent: AgentCommand = { ...AGENT, meta: { claudeCode: { options: { systemPrompt: { append: '{instructions}' }, dirs: ['{cwd}', 3, null] } } } };
    const end = await run(f, call({ instructions: { text: 'Be brief.', via: 'meta' } }), agent);
    expect(end).toEqual({ stopReason: 'end_turn' });
    expect(f.log.news[0]?._meta).toEqual({ claudeCode: { options: { systemPrompt: { append: 'Be brief.' }, dirs: ['/data/conversations/c1', 3, null] } } });
    expect(f.log.launches[0]?.args).toEqual(['--in', '/data/conversations/c1', '--say', 'Be brief.']);
    expect(f.log.launches[0]?.env['TOLD']).toBe('Be brief.');
    expect(f.log.prompts.map(texts)).toEqual([['Hello there.']]);
  });

  it('resumes the conversation\'s session when the agent can, and does not tell the instructions again', async () => {
    const f = fakeAgent({ caps: { resume: true, load: true } });
    const c = call({ session: 'old', instructions: { text: 'You help.', via: 'prompt' } });
    await run(f, c);
    expect(f.log.resumed).toEqual(['old']);
    expect(f.log.loaded).toEqual([]);
    expect(f.log.news).toEqual([]);
    expect(f.log.prompts.map(texts)).toEqual([['Hello there.']]);
    expect(c.reports).toEqual([{ kind: 'session', session: 'old', resumed: true }]);
  });

  it('loads the session when the agent cannot resume, without reporting the history it replays', async () => {
    const f = fakeAgent({
      caps: { load: true },
      prompt: async ({ sessionId, client }) => {
        await update(client, sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new words' } });
        return 'end_turn';
      },
    });
    const c = call({ session: 'old', instructions: { text: 'You help.', via: 'prompt' } });
    await run(f, c);
    expect(f.log.loaded).toEqual(['old']);
    expect(f.log.news).toEqual([]);
    expect(f.log.prompts.map(texts)).toEqual([['Hello there.']]);
    expect(c.reports).toEqual([
      { kind: 'session', session: 'old', resumed: true },
      { kind: 'say', text: 'new words', thought: false },
    ]);
  });

  it('starts a new session, saying so, when the agent can neither resume nor load', async () => {
    const f = fakeAgent();
    const c = call({ session: 'old', instructions: { text: 'You help.', via: 'prompt' } });
    await run(f, c);
    expect(f.log.news).toHaveLength(1);
    expect(c.reports).toEqual([
      { kind: 'notice', text: 'This agent cannot continue a session, so it starts a new one and does not remember the turns before.' },
      { kind: 'session', session: 's1', resumed: false },
    ]);
    // a new session is told the instructions
    expect(f.log.prompts.map(texts)).toEqual([['You help.', 'Hello there.']]);
  });

  it('starts a new session, saying why, when resuming or loading fails', async () => {
    for (const script of [{ caps: { resume: true }, resumeFails: true }, { caps: { load: true }, loadFails: true }] satisfies Script[]) {
      const f = fakeAgent(script);
      const c = call({ session: 'old' });
      await run(f, c);
      expect(f.log.news).toHaveLength(1);
      const [notice, session] = c.reports;
      expect(notice?.kind === 'notice' ? notice.text : '').toMatch(/^The agent could not continue its session \(.*no such session.*\), so it starts a new one/);
      expect(session).toEqual({ kind: 'session', session: 's1', resumed: false });
    }
  });

  it('sends images as images only to an agent that takes them', async () => {
    const prompt = [
      { type: 'image' as const, mimeType: 'image/png', data: 'aGk=', name: 'shot.png' },
      { type: 'text' as const, text: 'Look.' },
    ];
    const seeing = fakeAgent({ caps: { image: true } });
    await run(seeing, call({ prompt }));
    expect(seeing.log.prompts[0]).toEqual([
      { type: 'image', mimeType: 'image/png', data: 'aGk=' },
      { type: 'text', text: 'Look.' },
    ]);
    const blind = fakeAgent();
    await run(blind, call({ prompt }));
    expect(blind.log.prompts.map(texts)).toEqual([['(The image shot.png was attached, and this agent does not take images.)', 'Look.']]);
  });

  it('refuses an HTTP tool server the agent cannot reach, and passes one it can', async () => {
    const servers = [{ type: 'http' as const, name: 'web', url: 'https://tools.example/mcp', headers: {} }];
    const local = fakeAgent();
    await expect(run(local, call({ servers }))).rejects.toThrow('The tool server "web" is reached over HTTP');
    expect(local.log.news).toEqual([]);
    expect(local.log.closed).toBe(1);
    const http = fakeAgent({ caps: { http: true } });
    await run(http, call({ servers }));
    expect(http.log.news[0]?.mcpServers).toEqual([{ type: 'http', name: 'web', url: 'https://tools.example/mcp', headers: [] }]);
  });

  it('asks the person each permission and answers the agent with the option chosen, or a cancel', async () => {
    const outcomes: unknown[] = [];
    const f = fakeAgent({
      prompt: async ({ sessionId, client }) => {
        for (let i = 0; i < 3; i++) {
          const r = await client.request(methods.client.session.requestPermission, {
            sessionId,
            toolCall: { toolCallId: `k${String(i)}`, title: 'Run a command', rawInput: { command: 'rm -rf build' } },
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: '', kind: 'reject_once' },
            ],
          });
          outcomes.push(r.outcome);
        }
        await client.request(methods.client.session.requestPermission, { sessionId, toolCall: { toolCallId: 'k9' }, options: [{ optionId: 'ok', name: 'OK', kind: 'allow_once' }] });
        return 'end_turn';
      },
    });
    const answers = ['allow', null, 'not-an-option', null];
    const c = call({ answer: () => answers.shift() ?? null });
    await run(f, c);
    expect(c.asked[0]).toEqual({
      title: 'Run a command',
      detail: 'rm -rf build',
      options: [
        { id: 'allow', label: 'Allow', kind: 'allow_once' },
        { id: 'deny', label: 'deny', kind: 'reject_once' },
      ],
      paths: [],
    });
    expect(c.asked[3]).toEqual({ title: 'A tool', options: [{ id: 'ok', label: 'OK', kind: 'allow_once' }], paths: [] });
    expect(outcomes).toEqual([{ outcome: 'selected', optionId: 'allow' }, { outcome: 'cancelled' }, { outcome: 'cancelled' }]);
  });

  it('stops: the session is cancelled and the turn rejects with "Stopped."', async () => {
    const stop = new AbortController();
    const f = fakeAgent({
      prompt: async ({ log }) => {
        await log.when((l) => l.cancelled.length > 0);
        return 'cancelled';
      },
    });
    const turn = run(f, call({ signal: stop.signal }));
    await f.log.when((l) => l.prompts.length > 0);
    stop.abort();
    await expect(turn).rejects.toThrow('Stopped.');
    expect(f.log.cancelled).toEqual(['s1']);

    const before = new AbortController();
    before.abort();
    const idle = fakeAgent();
    await expect(run(idle, call({ signal: before.signal }))).rejects.toThrow('Stopped.');
    expect(idle.log.news).toEqual([]);
  });

  it('a stopped turn settles only once its agent has been ended and has exited, and an error ending it is told (FLOW-135)', async () => {
    const cancelled = () =>
      fakeAgent({
        prompt: async ({ log }) => {
          await log.when((l) => l.cancelled.length > 0);
          return 'cancelled';
        },
      });
    const f = cancelled();
    // its process exits only when the test lets it: the turn waits for that, never for a timer
    let asked: () => void = () => undefined;
    const closeAsked = new Promise<void>((r) => (asked = r));
    let exit: () => void = () => undefined;
    const exited = new Promise<void>((r) => (exit = r));
    const connect: Connect = (app, l) => {
      const conn = f.connect(app, l);
      return {
        ...conn,
        close: async () => {
          asked();
          await exited;
          await conn.close();
        },
      };
    };
    const stop = new AbortController();
    let settled = false;
    const turn = acpTurns({ agent: AGENT, env: {}, connect })(call({ signal: stop.signal })).finally(() => {
      settled = true;
    });
    await f.log.when((l) => l.prompts.length > 0);
    stop.abort();
    await closeAsked;
    expect(settled).toBe(false);
    exit();
    await expect(turn).rejects.toThrow('Stopped.');
    expect(f.log.closed).toBe(1);
    // ending it failed: the stopped turn says so, never a silent Stopped
    const g = cancelled();
    const again = new AbortController();
    const failing = acpTurns({ agent: AGENT, env: {}, connect: (app, l) => ({ ...g.connect(app, l), close: () => Promise.reject(new Error('could not end the agent')) }) })(call({ signal: again.signal }));
    await g.log.when((l) => l.prompts.length > 0);
    again.abort();
    await expect(failing).rejects.toThrow('could not end the agent');
  });

  it('rejects with the agent\'s own reason when its process ends mid-turn, keeping what it said', async () => {
    const f: Fake = fakeAgent({
      prompt: async ({ sessionId, client }) => {
        await update(client, sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Half way.' } });
        f.exit(new Error('The agent stopped (exit 3). out of memory'));
        return new Promise<string>(() => undefined);
      },
    });
    const c = call();
    await expect(run(f, c)).rejects.toThrow('The agent stopped (exit 3). out of memory');
    expect(c.reports.at(-1)).toEqual({ kind: 'say', text: 'Half way.', thought: false });
    expect(f.log.closed).toBe(1);
  });

  it('names a failure that is not an Error in words', async () => {
    const f = fakeAgent({ caps: { http: false } });
    const turns = acpTurns({
      agent: AGENT,
      env: {},
      connect: (app, launch) => {
        const c = f.connect(app, launch);
        return { ...c, explain: () => Promise.resolve('the agent went away') };
      },
    });
    await expect(turns(call({ servers: [{ type: 'http', name: 'web', url: 'https://x.example', headers: {} }] }))).rejects.toThrow('the agent went away');
  });
});

describe('a bound tool server\'s calls', () => {
  it('are named by server and tool, from Claude Code\'s tool name or the title, only for servers the turn bound', () => {
    expect(serverToolOf({ _meta: { claudeCode: { toolName: 'mcp__flowbench__add_step' } } }, ['flowbench'])).toEqual({ server: 'flowbench', tool: 'add_step' });
    expect(serverToolOf({ title: 'mcp__flowbench__describe' }, ['flowbench'])).toEqual({ server: 'flowbench', tool: 'describe' });
    expect(serverToolOf({ title: 'validate (flowbench MCP Server)' }, ['flowbench'])).toEqual({ server: 'flowbench', tool: 'validate' });
    expect(serverToolOf({ title: 'mcp__other__x' }, ['flowbench'])).toBeUndefined();
    expect(serverToolOf({ title: 'Read /a' }, ['flowbench'])).toBeUndefined();
    expect(serverToolOf({}, ['flowbench'])).toBeUndefined();
  });

  it('name their paths, and keep the start of their answer', () => {
    expect(pathsOf({ locations: [{ path: '/a' }, { line: 3 }, 'x'], rawInput: { file_path: '/b', path: '/a', pattern: '*' } })).toEqual(['/a', '/b']);
    expect(pathsOf({ rawInput: 'ls' })).toEqual([]);
    expect(resultOf({ content: [{ type: 'content', content: { type: 'text', text: ' {"ok":true} ' } }, { type: 'diff' }] })).toBe('{"ok":true}');
    expect(resultOf({ content: [], rawOutput: 'plain' })).toBe('plain');
    expect(resultOf({ rawOutput: { ok: false } })).toBe('{"ok":false}');
    expect(resultOf({ rawOutput: null })).toBeUndefined();
    const long = resultOf({ rawOutput: 'x'.repeat(3000) }) ?? '';
    expect(long).toHaveLength(2000);
    expect(long.endsWith('…')).toBe(true);
  });

  it('are reported with their server, tool and answer when they end', () => {
    const t = new Translator(['flowbench']);
    const meta = { _meta: { claudeCode: { toolName: 'mcp__flowbench__validate' } } };
    expect(t.take({ sessionUpdate: 'tool_call', toolCallId: 'v1', title: 'validate', status: 'pending', ...meta })).toEqual([{ kind: 'tool', call: 'v1', title: 'validate', status: 'running', server: 'flowbench', tool: 'validate' }]);
    expect(t.take({ sessionUpdate: 'tool_call_update', toolCallId: 'v1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '{"ok":true,"valid":true}' } }] })).toEqual([
      { kind: 'tool', call: 'v1', title: 'validate', status: 'completed', server: 'flowbench', tool: 'validate', result: '{"ok":true,"valid":true}' },
    ]);
  });

  it('merge the profile\'s agent settings over the agent\'s own, object by object', () => {
    expect(merge(undefined, undefined)).toBeUndefined();
    expect(merge({ a: 1 }, undefined)).toEqual({ a: 1 });
    expect(merge(undefined, { a: 1 })).toEqual({ a: 1 });
    expect(merge({ claudeCode: { options: { settingSources: ['project'], model: 'm' } }, x: [1] }, { claudeCode: { options: { tools: ['Read'], settingSources: [] } }, x: [2] })).toEqual({
      claudeCode: { options: { settingSources: [], model: 'm', tools: ['Read'] } },
      x: [2],
    });
  });

  it('a session takes the profile\'s agent settings, and a permission says what the call touches', async () => {
    const f = fakeAgent({
      prompt: async ({ sessionId, client }) => {
        await client.request(methods.client.session.requestPermission, {
          sessionId,
          toolCall: { toolCallId: 'r1', title: 'Read /etc/x', kind: 'read', locations: [{ path: '/etc/x' }], _meta: { claudeCode: { toolName: 'Read' } } },
          options: [{ optionId: 'ok', name: 'OK', kind: 'allow_once' }],
        });
        await client.request(methods.client.session.requestPermission, {
          sessionId,
          toolCall: { toolCallId: 'e1', title: 'add_step', _meta: { claudeCode: { toolName: 'mcp__flowbench__add_step' } } },
          options: [{ optionId: 'ok', name: 'OK', kind: 'allow_once' }],
        });
        return 'end_turn';
      },
    });
    const agent: AgentCommand = { ...AGENT, meta: { claudeCode: { options: { settingSources: ['project'] } } } };
    const c = call({ meta: { claudeCode: { options: { tools: ['Read'] } } }, servers: [{ type: 'stdio', name: 'flowbench', command: 'fb', args: [], env: {} }], answer: () => 'ok' });
    await run(f, c, agent);
    expect(f.log.news[0]?._meta).toEqual({ claudeCode: { options: { settingSources: ['project'], tools: ['Read'] } } });
    expect(c.asked[0]).toMatchObject({ toolKind: 'read', paths: ['/etc/x'] });
    expect(c.asked[0]?.server).toBeUndefined();
    expect(c.asked[1]).toMatchObject({ server: 'flowbench', tool: 'add_step', paths: [] });
  });
});

describe('the person\'s model (AS17)', () => {
  it('sets a new session to the model the person chose, when the agent offers it', async () => {
    const f = fakeAgent({ model: 'default', moreModels: ['fast'], info: { name: 'a', version: '1' } });
    const end = await run(f, call({ model: 'fast' }));
    expect(f.log.set).toEqual([{ configId: 'model', value: 'fast' }]);
    expect(end.model).toBe('fast');
  });

  it('changes nothing when the session is on that model already, or none was chosen', async () => {
    const f = fakeAgent({ model: 'default', moreModels: ['fast'] });
    await run(f, call({ model: 'default' }));
    await run(f, call());
    expect(f.log.set).toEqual([]);
  });

  it('says so and keeps the agent\'s model when the agent no longer offers the one chosen', async () => {
    const f = fakeAgent({ model: 'default', moreModels: ['fast'] });
    const c = call({ model: 'retired' });
    const end = await run(f, c);
    expect(f.log.set).toEqual([]);
    expect(end.model).toBe('default');
    expect(c.reports).toContainEqual({ kind: 'notice', text: 'This agent no longer offers the model you chose (retired), so it uses default. Choose another in Assistant settings.' });
  });
});

describe('acpCheck (AS18)', () => {
  const check = (f: ReturnType<typeof fakeAgent>, deadlineMs?: number) =>
    acpCheck({ agent: AGENT, env: { PATH: '/bin' }, connect: f.connect, cwd: () => Promise.resolve('/data/check'), ...(deadlineMs !== undefined ? { deadlineMs } : {}) })();

  it('starts the agent in the check folder, opens a session, sends no prompt and closes it', async () => {
    const f = fakeAgent({ model: 'default', moreModels: ['fast'], authMethods: ['Subscription', 'API key'], info: { name: 'claude-agent-acp', title: 'Claude Code', version: '0.9.0' } });
    expect(await check(f)).toEqual({
      ok: true,
      name: 'Claude Code',
      version: '0.9.0',
      models: { current: 'default', options: [{ value: 'default', name: 'default' }, { value: 'fast', name: 'FAST', description: 'The fast model' }] },
      signIn: ['Subscription', 'API key'],
    });
    expect(f.log.launches[0]?.cwd).toBe('/data/check');
    expect(f.log.news).toEqual([{ cwd: '/data/check', mcpServers: [] }]);
    expect(f.log.prompts).toEqual([]);
    expect(f.log.closed).toBe(1);
  });

  it('names the agent by its command when it does not name itself, and says when it offers no model', async () => {
    const f = fakeAgent();
    expect(await check(f)).toEqual({ ok: true, name: 'agent-/data/check', models: null, signIn: [] });
  });

  it('answers why when the agent\'s process ends, and closes it', async () => {
    const f = fakeAgent();
    f.exit(new Error('claude-agent-acp: not signed in'));
    expect(await check(f)).toEqual({ ok: false, error: 'claude-agent-acp: not signed in' });
    expect(f.log.closed).toBe(1);
  });

  it('says the agent is not signed in when it says so itself (ACP auth/status), opening no session; any other answer is not a no', async () => {
    const out = fakeAgent({ auth: 'unauthenticated' });
    expect(await check(out)).toEqual({ ok: false, error: 'The agent is not signed in where the Assistant runs it. Sign it in, then Check again. With Docker: put its token or key in .env and run docker compose up -d (docs/docker.md, "Sign in").' });
    expect(out.log.news).toEqual([]);
    expect(out.log.closed).toBe(1);
    for (const auth of ['authenticated', 'unknown', 'fail']) expect((await check(fakeAgent({ auth }))).ok).toBe(true);
  });

  it('answers why when the folder cannot be made, starting nothing', async () => {
    const f = fakeAgent();
    const r = await acpCheck({ agent: AGENT, env: {}, connect: f.connect, cwd: () => Promise.reject(new Error('EACCES: /data/check')) })();
    expect(r).toEqual({ ok: false, error: 'EACCES: /data/check' });
    expect(f.log.launches).toEqual([]);
  });
});
