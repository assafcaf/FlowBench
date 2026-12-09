import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { methods, RequestError, type McpServer } from '@agentclientprotocol/sdk';
import type { TurnCall } from '@flowbench/engine-node';
import { describe, expect, it, vi } from 'vitest';
import { signInMethods, signInHelp, usableSignIn, AUTH_REQUIRED_CODE, AgentCommand, AgentCommands, ServerDefs, acpRunner, agentEnv, envSetup, toolServersOf, agentsByHarness, harnessClash, canSteer, envRefsOf, fillVars, harnessOf, pickChoice, execExit, probeHarness, serverFacts, serversFor, turnError, SessionNotContinued, type Exec, usesRole, type AcpRunnerOptions, type Connect } from '../src/index.js';
import { ctx, fake, type Script } from './fake.js';

const agent = AgentCommand.parse({ command: 'my-agent', args: ['--as', '{agent}'], env: { WHO: '{agent}' }, meta: { harness: { options: { agent: '{agent}', role: '{roleFile}', at: '{cwd}' } } } });
const servers = ServerDefs.parse({ tracker: { type: 'stdio', command: 'tracker-mcp', env: { TOKEN: '{param:token}' } }, web: { type: 'http', url: 'https://tools.example/mcp', headers: { authorization: 'Bearer {param:token}' } } });

function options(f: ReturnType<typeof fake>, extra: Partial<AcpRunnerOptions> & { agents?: AgentCommands; agent?: AgentCommand } = {}): AcpRunnerOptions {
  const { agents, agent: first, ...rest } = extra;
  const env = { HOME: '/home/x', GONE: undefined };
  return { setup: envSetup(first ?? agent, agents ?? {}, env), servers, secretsOf: () => new Map([['token', 's3cr3t']]), env, connect: f.connect, installed: () => Promise.resolve(true), ...rest };
}

function call(c: ReturnType<typeof ctx>, extra: Partial<TurnCall> = {}): TurnCall {
  return { runId: 'r1', inst: 'main:write', agent: 'writer', step: 'write', cwd: '/runs/r1/checkout', text: 'Write {param:token} into the notes.', brief: 'You write notes.', readDirs: ['/runs/r1/checkout', '/runs/r1/files'], ctx: c, ...extra };
}

describe('the harness an agent reads', () => {
  it('is the target the configuration names, else Claude Code\'s', () => {
    expect(harnessOf(AgentCommand.parse({ command: 'codex-acp', target: 'codex' }))).toBe('codex');
    expect(harnessOf(AgentCommand.parse({ command: 'claude-agent-acp' }))).toBe('claude');
    expect(AgentCommand.safeParse({ command: 'x', target: 'Not A Target' }).success).toBe(false);
  });
});

describe('one agent turn over ACP', () => {
  it('starts the agent as configured, opens a session with the bound servers, and reports what it does', async () => {
    const f = fake({
      usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 },
      prompt: async ({ sessionId, client }) => {
        const up = (update: unknown) => client.notify(methods.client.session.update, { sessionId, update: update as never });
        await up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me see.' } });
        await up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading ' } });
        await up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first.' } });
        await up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read notes.md', kind: 'read', status: 'pending', locations: [{ path: 'notes.md' }] });
        await up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
        await up({ sessionUpdate: 'usage_update', used: 10, size: 100 });
        await up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
        return 'end_turn';
      },
    });
    const c = ctx();
    const end = await acpRunner(options(f)).run(call(c, { bindings: [{ capability: 'tracker', servers: ['tracker'] }] }));
    // a harness that declares no place where it reports its model: ACP's own session model state (ADR-0051, AC17)
    expect(end).toEqual({
      stopReason: 'end_turn',
      last: 'Done.',
      session: 's1',
      tokens: { input: 10, output: 5, cacheRead: 2 },
      model: 'small',
    });
    expect(f.log.launches).toEqual([{ command: 'my-agent', args: ['--as', 'writer'], cwd: '/runs/r1/checkout', env: { HOME: '/home/x', GIT_TERMINAL_PROMPT: '0', WHO: 'writer' } }]);
    expect(f.log.news[0]).toMatchObject({
      cwd: '/runs/r1/checkout',
      additionalDirectories: ['/runs/r1/files'],
      mcpServers: [{ name: 'tracker', command: 'tracker-mcp', args: [], env: [{ name: 'TOKEN', value: 's3cr3t' }] }],
      _meta: { harness: { options: { agent: 'writer', role: join('/runs/r1/checkout', '.flowbench', 'agents', 'writer.md'), at: '/runs/r1/checkout' } } },
    });
    expect(f.log.prompts).toEqual(['Write s3cr3t into the notes.']);
    expect(c.reports).toEqual([
      { kind: 'session', session: 's1' },
      { kind: 'text', text: 'Let me see.', thought: true },
      { kind: 'text', text: 'Reading first.' },
      { kind: 'tool', name: 'Read notes.md', call: 't1', status: 'pending', act: 'read', paths: ['notes.md'] },
      { kind: 'tool', name: 'Read notes.md', call: 't1', status: 'completed', ok: true, act: 'read', paths: ['notes.md'] },
      { kind: 'usage', used: 10, size: 100 },
      { kind: 'text', text: 'Done.' },
    ]);
    expect(f.log.closed).toBe(1);
  });

  it('a harness that declares where it reports its model is read only there: its session option may name an alias', async () => {
    const declared = AgentCommand.parse({ ...agent, modelAt: ['_meta', 'reported/model'] });
    const silent = fake({ options: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] }] });
    expect((await acpRunner(options(silent, { agent: declared })).run(call(ctx()))).model).toBeUndefined();
    const says = fake({
      prompt: async ({ sessionId, client }) => {
        const up = (update: unknown) => client.notify(methods.client.session.update, { sessionId, update: update as never });
        await up({ sessionUpdate: 'usage_update', used: 1, size: 2, _meta: { 'reported/model': 'sonnet-x' } });
        await up({ sessionUpdate: 'usage_update', used: 2, size: 2, _meta: { other: 1 } });
        return 'end_turn';
      },
    });
    expect((await acpRunner(options(says, { agent: declared })).run(call(ctx()))).model).toBe('sonnet-x');
  });

  it('ACP session model state follows a config_option_update during the turn', async () => {
    const f = fake({
      prompt: async ({ sessionId, client }) => {
        await client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'big', options: [] }] } as never });
        return 'end_turn';
      },
    });
    expect((await acpRunner(options(f)).run(call(ctx()))).model).toBe('big');
  });

  it('continues the session the engine names: resume, or load without replaying the history', async () => {
    const r = fake({ caps: { resume: true } });
    await acpRunner(options(r)).run(call(ctx(), { session: 's9' }));
    expect(r.log.resumed).toEqual(['s9']);
    expect(r.log.news).toEqual([]);
    expect(r.log.prompts).toEqual(['Write s3cr3t into the notes.']);
    const l = fake({ caps: { load: true } });
    const c = ctx();
    expect(await acpRunner(options(l)).run(call(c, { session: 's9' }))).toMatchObject({ session: 's9' });
    expect(l.log.loaded).toEqual(['s9']);
    expect(c.reports).toEqual([{ kind: 'session', session: 's9' }]);
  });

  it('a session that cannot go on starts a new one from the brief, and says so', async () => {
    const f = fake({ caps: { resume: true }, resumeFails: true });
    const c = ctx();
    expect(await acpRunner(options(f)).run(call(c, { session: 's9' }))).toMatchObject({ session: 's1' });
    expect(f.log.prompts).toEqual(['You write notes.\n\nWrite s3cr3t into the notes.']);
    expect(c.reports[0]).toMatchObject({ kind: 'notice', text: expect.stringContaining('starts a new one from its brief') as string });
    // an agent that can neither resume nor load starts a new one too
    const none = fake({});
    await acpRunner(options(none)).run(call(ctx(), { session: 's9' }));
    expect(none.log.prompts).toEqual(['You write notes.\n\nWrite s3cr3t into the notes.']);
  });

  it('a step that keeps its session never starts a new one: a session that cannot go on fails the turn, naming why (ADR-0063)', async () => {
    const f = fake({ caps: { resume: true }, resumeFails: true });
    const c = ctx();
    const turn = acpRunner(options(f)).run(call(c, { session: 's9', keep: true }));
    await expect(turn).rejects.toBeInstanceOf(SessionNotContinued);
    await expect(turn).rejects.toThrow('write could not continue its earlier session: Internal error. Its block keeps its session between tries, so it does not start a new one on its own. Retry starts it again from its brief.');
    expect(f.log.news).toEqual([]);
    expect(f.log.prompts).toEqual([]);
    expect(c.reports).toEqual([]);
    // an agent that can neither resume nor load says so the same way
    const none = fake({});
    await expect(acpRunner(options(none)).run(call(ctx(), { session: 's9', keep: true }))).rejects.toThrow(/write could not continue its earlier session: the \S+ agent offers no way to continue a session\./);
    expect(none.log.news).toEqual([]);
    // one that can goes on in it, as any continued turn does
    const ok = fake({ caps: { resume: true } });
    expect(await acpRunner(options(ok)).run(call(ctx(), { session: 's9', keep: true }))).toMatchObject({ session: 's9' });
    expect(ok.log.news).toEqual([]);
  });

  it('asks the person for each permission, and answers the agent with their choice or a cancel', async () => {
    const outcomes: unknown[] = [];
    const script: Script = {
      prompt: async ({ sessionId, client }) => {
        for (const id of ['a', 'b', 'c']) {
          const r = await client.request(methods.client.session.requestPermission, {
            sessionId,
            toolCall: { toolCallId: id, ...(id === 'a' ? { title: 'Run npm test', rawInput: { command: 'npm test' } } : {}) },
            options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
          });
          outcomes.push(r.outcome);
        }
        return 'end_turn';
      },
    };
    const answers = ['yes', undefined, 'made-up'];
    const c = ctx({ answer: () => answers.shift() });
    await acpRunner(options(fake(script))).run(call(c));
    expect(c.asked[0]).toEqual({ title: 'Run npm test', detail: 'npm test', options: [{ id: 'yes', label: 'Allow', kind: 'allow_once' }, { id: 'no', label: 'Deny', kind: 'reject_once' }] });
    expect(c.asked[1]).toMatchObject({ title: 'A tool' });
    expect(outcomes).toEqual([{ outcome: 'selected', optionId: 'yes' }, { outcome: 'cancelled' }, { outcome: 'cancelled' }]);
  });

  it('takes the person\'s words into the running turn where the agent can, and says when they did not land', async () => {
    let c = ctx();
    const steered = async (steer: Script['steer']) => {
      let notified: () => void = () => undefined;
      const heard = new Promise<void>((r) => (notified = r));
      const f = fake({
        caps: { steering: true },
        steer,
        prompt: async ({ log }) => {
          expect(c.take?.('go left')).toBe(true);
          if (steer === 'injected') {
            await log.when((l) => l.steered.length > 0);
          } else {
            await heard;
          }
          return 'end_turn';
        },
      });
      c = ctx();
      const progress = c.progress.bind(c);
      c.progress = (p) => {
        progress(p);
        if (p.kind === 'notice') notified();
      };
      await acpRunner(options(f)).run(call(c));
      return { f, c };
    };
    const a = await steered('injected');
    expect(a.f.log.steered).toEqual(['go left']);
    expect(a.c.take?.('too late')).toBe(false);
    const idle = await steered('idle');
    expect(idle.c.reports.at(-1)).toEqual({ kind: 'notice', text: 'The agent was between steps and did not take the message.' });
    const failed = await steered('fail');
    expect(failed.c.reports.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('The message did not reach the agent') as string });
    // an agent that does not say it steers is never handed the person's words
    const plain = ctx();
    await acpRunner(options(fake({}))).run(call(plain));
    expect(plain.take).toBeUndefined();
  });

  it('stops: the session is cancelled and the turn ends as stopped, before or during its work', async () => {
    const stop = new AbortController();
    let working: () => void = () => undefined;
    const started = new Promise<void>((r) => (working = r));
    const f = fake({
      prompt: async ({ log }) => {
        working();
        await log.when((l) => l.cancelled.length > 0);
        return 'cancelled';
      },
    });
    const turn = acpRunner(options(f)).run(call(ctx({ signal: stop.signal })));
    await started;
    stop.abort();
    await expect(turn).rejects.toThrow('Stopped.');
    expect(f.log.cancelled).toEqual(['s1']);
    const before = new AbortController();
    before.abort();
    await expect(acpRunner(options(fake({}))).run(call(ctx({ signal: before.signal })))).rejects.toThrow('Stopped.');
  });

  it('a stopped turn settles only once its agent has been ended and has exited, and an error ending it is told (FLOW-135)', async () => {
    const stop = new AbortController();
    let working: () => void = () => undefined;
    const started = new Promise<void>((r) => (working = r));
    const f = fake({
      prompt: async ({ log }) => {
        working();
        await log.when((l) => l.cancelled.length > 0);
        return 'cancelled';
      },
    });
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
    let settled = false;
    const turn = acpRunner(options(f, { connect })).run(call(ctx({ signal: stop.signal }))).finally(() => {
      settled = true;
    });
    await started;
    stop.abort();
    // the agent answered the cancel, so it is ended at once, without the grace; the turn waits for its exit
    await closeAsked;
    expect(settled).toBe(false);
    exit();
    await expect(turn).rejects.toThrow('Stopped.');
    expect(f.log.closed).toBe(1);
    // ending it failed: the stopped turn says so, never a silent Stopped
    const g = fake({
      prompt: async ({ log }) => {
        working();
        await log.when((l) => l.cancelled.length > 0);
        return 'cancelled';
      },
    });
    const again = new AbortController();
    const broken: Connect = (app, l) => ({ ...g.connect(app, l), close: () => Promise.reject(new Error('could not end the agent')) });
    const failing = acpRunner(options(g, { connect: broken })).run(call(ctx({ signal: again.signal })));
    await g.log.when((l) => l.prompts.length > 0);
    again.abort();
    await expect(failing).rejects.toThrow('could not end the agent');
  });

  it('an agent that ends mid-turn fails the turn with its own words, and what it said is kept', async () => {
    const f = fake({
      prompt: async ({ sessionId, client }) => {
        await client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Half way.' } } });
        f.exit(new Error('The agent stopped (exit 3). out of memory'));
        return new Promise<string>(() => undefined);
      },
    });
    const c = ctx();
    await expect(acpRunner(options(f)).run(call(c))).rejects.toThrow('The agent stopped (exit 3). out of memory');
    expect(c.reports.at(-1)).toEqual({ kind: 'text', text: 'Half way.' });
  });

  it('says whether it can start an agent here', async () => {
    expect(await acpRunner(options(fake({}))).ready()).toEqual({ name: 'runner', ok: true });
    expect(await acpRunner(options(fake({}), { installed: () => Promise.resolve(false) })).ready()).toMatchObject({ name: 'runner', ok: false, reason: expect.stringContaining('"my-agent" (claude) is not installed') as string });
    // every agent it serves is asked, by its own program
    const more = { codex: AgentCommand.parse({ command: 'codex-acp' }), pi: AgentCommand.parse({ command: 'pi-acp' }) };
    const asked: string[] = [];
    const r = await acpRunner(options(fake({}), { agents: more, installed: (a) => (asked.push(a.command), Promise.resolve(a.command !== 'pi-acp')) })).ready();
    expect(asked).toEqual(['my-agent', 'codex-acp', 'pi-acp']);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('"pi-acp" (pi) is not installed') as string });
  });
});

describe('an engine with an agent per harness (ADR-0043)', () => {
  const codex = AgentCommand.parse({
    command: 'codex-acp',
    args: ['-c', 'developer_instructions={role|json}', '-c', 'projects.{cwd|json}.trust_level="trusted"'],
    env: { AGENT_NAME: '{agent}', FLOWBENCH_AGENT: '{agent}', FLOWBENCH_RUN: 'declared' },
    options: { mode: 'auto' },
  });
  const modes = { id: 'mode', name: 'Approval Preset', category: 'mode', type: 'select' as const, currentValue: 'read-only', options: [{ value: 'read-only', name: 'Read Only' }, { value: 'auto', name: 'Default' }] };
  const models = { id: 'model', name: 'Model', category: 'model', type: 'select' as const, currentValue: 'gpt-5.4', options: [{ value: 'gpt-5.4', name: 'gpt-5.4' }, { value: 'gpt-5.5', name: 'GPT-5.5' }, { value: 'gpt-5.4-mini', name: 'GPT-5.4-Mini' }] };
  const effort = { id: 'reasoning', name: 'Reasoning', category: 'thought_level', type: 'select' as const, currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] };
  const role = mkdtempSync(join(tmpdir(), 'fb-role-'));
  mkdirSync(join(role, '.flowbench', 'agents'), { recursive: true });
  writeFileSync(join(role, '.flowbench', 'agents', 'writer.md'), 'You write "notes".\nShort ones.\n');

  it('starts the agent of the step\'s harness, its role file\'s text filled in, and sets the session as configured and as the step asks', async () => {
    const f = fake({ options: [modes, models, effort] });
    const end = await acpRunner(options(f, { agents: { codex } })).run(call(ctx(), { cwd: role, harness: 'codex', model: 'gpt-5.5', effort: 'high' }));
    expect(f.log.launches[0]).toMatchObject({ command: 'codex-acp', args: ['-c', `developer_instructions=${JSON.stringify('You write "notes".\nShort ones.\n')}`, '-c', `projects.${JSON.stringify(role)}.trust_level="trusted"`], env: { HOME: '/home/x', AGENT_NAME: 'writer' } });
    // no engine variable reaches the agent's process, whatever its command declares (QA P15-5, WEB19)
    expect(Object.keys(f.log.launches[0]?.env ?? {}).filter((k) => k.startsWith('FLOWBENCH_'))).toEqual([]);
    expect(f.log.sets).toEqual([{ configId: 'mode', value: 'auto' }, { configId: 'model', value: 'gpt-5.5' }, { configId: 'reasoning', value: 'high' }]);
    expect(end.model).toBe('gpt-5.5');
  });

  it('a turn naming no harness runs on the default agent; one naming the default\'s own target too', async () => {
    const f = fake({});
    await acpRunner(options(f, { agents: { codex } })).run(call(ctx()));
    await acpRunner(options(f, { agents: { codex } })).run(call(ctx(), { harness: 'claude' }));
    expect(f.log.launches.map((l) => l.command)).toEqual(['my-agent', 'my-agent']);
  });

  it('a harness it runs no agent for fails the turn, naming the ones it does', async () => {
    await expect(acpRunner(options(fake({}), { agents: { codex } })).run(call(ctx(), { harness: 'pi' }))).rejects.toThrow('This step runs on the "pi" harness, and this engine runs no agent for it (it runs "claude", "codex"). Add one in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS).');
  });

  it('a role file that is not there fails the turn before the agent starts, naming it', async () => {
    const f = fake({ options: [modes] });
    await expect(acpRunner(options(f, { agents: { codex } })).run(call(ctx(), { cwd: join(role, 'nowhere'), harness: 'codex' }))).rejects.toThrow(/The codex agent needs the definition of "writer" at .*writer\.md, and it is not there .*Compile the workflow for the "codex" target/);
    expect(f.log.launches).toEqual([]);
  });

  it('an option, model or effort the session does not offer fails the turn, naming what it offers', async () => {
    await expect(acpRunner(options(fake({ options: [models] }), { agents: { codex } })).run(call(ctx(), { cwd: role, harness: 'codex' }))).rejects.toThrow('The codex agent offers no option "mode" to set, and this step asks for "auto".');
    await expect(acpRunner(options(fake({ options: [modes, models] }), { agents: { codex } })).run(call(ctx(), { cwd: role, harness: 'codex', model: 'o9' }))).rejects.toThrow('The codex agent does not offer a model "o9" (it offers: gpt-5.4, gpt-5.5, gpt-5.4-mini). Name one exactly in the agent\'s models.');
    await expect(acpRunner(options(fake({ options: [modes, models] }), { agents: { codex } })).run(call(ctx(), { cwd: role, harness: 'codex', effort: 'high' }))).rejects.toThrow('The codex agent offers no effort level to set, and this step asks for "high".');
  });

  it('a session already on the value is left as it is', async () => {
    const f = fake({ options: [{ ...modes, currentValue: 'auto' }, models] });
    await acpRunner(options(f, { agents: { codex } })).run(call(ctx(), { cwd: role, harness: 'codex', model: 'gpt-5.4' }));
    expect(f.log.sets).toEqual([]);
  });
});

describe('picking a session option by what the workflow wrote', () => {
  const choice = { id: 'model', current: 'a/x', options: [{ value: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5' }, { value: 'anthropic/claude-opus-5', name: 'Claude Opus 5' }, { value: 'openai/gpt-5.5', name: 'GPT-5.5' }] };
  it('takes a value, else a name, else the one choice that holds it', () => {
    expect(pickChoice(choice, 'openai/gpt-5.5', 'a model', 'pi')).toBe('openai/gpt-5.5');
    expect(pickChoice(choice, 'GPT-5.5', 'a model', 'pi')).toBe('openai/gpt-5.5');
    expect(pickChoice(choice, 'sonnet', 'a model', 'pi')).toBe('anthropic/claude-sonnet-5');
  });
  it('several that hold it is an error naming them', () => {
    expect(() => pickChoice(choice, 'claude', 'a model', 'pi')).toThrow('The pi agent has several of a model that match "claude" (they are: anthropic/claude-sonnet-5, anthropic/claude-opus-5). Name one exactly in the agent\'s models.');
  });
});

describe('the agents an engine serves', () => {
  it('are the default under its target, then the others under theirs; two for one harness is an error', () => {
    const main = AgentCommand.parse({ command: 'claude-agent-acp' });
    expect([...agentsByHarness(main, AgentCommands.parse({ codex: { command: 'codex-acp' } })).entries()]).toEqual([['claude', main], ['codex', { command: 'codex-acp', args: [], env: {}, target: 'codex' }]]);
    expect(() => agentsByHarness(main, AgentCommands.parse({ claude: { command: 'other' } }))).toThrow('Two agents run the "claude" harness');
    expect(harnessClash(main, AgentCommands.parse({ codex: { command: 'codex-acp' } }))).toBeUndefined();
    expect(AgentCommands.safeParse({ codex: { command: 'x', target: 'pi' } }).success).toBe(false);
    expect(AgentCommands.safeParse({ 'Not A Target': { command: 'x' } }).success).toBe(false);
  });
  it('fill {role} and |json only where named', () => {
    expect(usesRole(AgentCommand.parse({ command: 'x', env: { R: '{role}' } }))).toBe(true);
    expect(usesRole(AgentCommand.parse({ command: 'x', meta: { a: ['{role|json}'] } }))).toBe(true);
    expect(usesRole(AgentCommand.parse({ command: 'x', args: ['{roleFile}'] }))).toBe(false);
    expect(fillVars('{cwd|json} {agent}', { agent: 'w', cwd: 'C:\\r "x"', roleFile: 'f' })).toBe('"C:\\\\r \\"x\\"" w');
    expect(() => fillVars('{role}', { agent: 'w', cwd: '/r', roleFile: 'f' })).toThrow('{role} has no value in this turn.');
  });
});

describe('the tool servers of a turn', () => {
  const init = (http: boolean) => ({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http } } });
  const secrets = new Map([['token', 's3cr3t']]);

  it('gives exactly the bound servers, each named for its capability, with their secrets filled', () => {
    expect(serversFor(servers, {}, init(true), secrets, () => undefined)).toEqual([]);
    const both = serversFor(servers, { bindings: [{ capability: 'a', servers: ['web', 'tracker'] }, { capability: 'b', servers: ['web'] }] }, init(true), secrets, () => undefined);
    expect(both).toEqual([
      { type: 'http', name: 'a', url: 'https://tools.example/mcp', headers: [{ name: 'authorization', value: 'Bearer s3cr3t' }] },
      { name: 'a-2', command: 'tracker-mcp', args: [], env: [{ name: 'TOKEN', value: 's3cr3t' }] },
      { type: 'http', name: 'b', url: 'https://tools.example/mcp', headers: [{ name: 'authorization', value: 'Bearer s3cr3t' }] },
    ]);
  });

  it('gives the servers the turn names, each as the plan pins it unless the machine overrides it by name, every transport and ${NAME:-default} included (ADR-0047)', () => {
    const pinned = {
      jira: { transport: 'http' as const, url: 'https://${JIRA_HOST:-jira.example}/mcp', headers: { Authorization: 'Bearer ${JIRA_TOKEN}' } },
      docs: { transport: 'sse' as const, url: 'https://docs.example/sse', headers: {} },
      fs: { transport: 'stdio' as const, command: 'fs-mcp', args: ['${FLOWBENCH_STEP_DIR}', '${CLAUDE_PROJECT_DIR}'], env: {} },
    };
    // the engine fills its own folder slot; Claude Code's spelling only where that harness's configuration maps it (ADR-0026)
    const c = { cwd: '/work/r1', agent: { folderSlots: ['CLAUDE_PROJECT_DIR'] }, servers: [{ as: 'tracker', server: 'jira', def: pinned.jira }, { as: 'docs', server: 'docs', def: pinned.docs }, { as: 'fs', server: 'fs', def: pinned.fs }, { as: 'web', server: 'web' }] };
    const sse = { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true, sse: true } } };
    expect(serversFor(servers, c, sse, secrets, (n) => (n === 'JIRA_TOKEN' ? 't' : undefined))).toEqual([
      { type: 'http', name: 'tracker', url: 'https://jira.example/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] },
      { type: 'sse', name: 'docs', url: 'https://docs.example/sse', headers: [] },
      { name: 'fs', command: 'fs-mcp', args: ['/work/r1', '/work/r1'], env: [] },
      // the machine defines "web" itself: its definition, not a pinned one
      { type: 'http', name: 'web', url: 'https://tools.example/mcp', headers: [{ name: 'authorization', value: 'Bearer s3cr3t' }] },
    ]);
    expect(() => serversFor(servers, { servers: [{ as: 'docs', server: 'docs', def: pinned.docs }] }, init(true), secrets, () => undefined)).toThrow('reached over SSE, and this agent takes only local servers');
    expect(() => serversFor({}, { servers: [{ as: 'x', server: 'gone' }] }, init(true), secrets, () => undefined)).toThrow('The run gives the tool server "gone", and neither its workflow version nor this machine defines it.');
    // another harness does not map Claude Code's spelling: it is a secret there like any other
    expect(() => serversFor({}, { cwd: '/work/r1', servers: [{ as: 'fs', server: 'fs', def: pinned.fs }] }, init(true), secrets, () => undefined)).toThrow('needs CLAUDE_PROJECT_DIR');
    // a harness declared to take only local servers gets no remote one, whatever it announces
    expect(() => serversFor({}, { agent: { toolServers: 'stdio' }, servers: [{ as: 'tracker', server: 'jira', def: pinned.jira }] }, sse, secrets, () => 't')).toThrow('takes only local servers');
  });

  it("fills ${FLOWBENCH_REPOSITORY} with the run's repository, never a value of the machine's (ADR-0047 amendment 1)", () => {
    const gh = { transport: 'stdio' as const, command: 'github-mcp-server', args: ['stdio', '--repository', '${FLOWBENCH_REPOSITORY}'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${GITHUB_TOKEN}' } };
    const given = [{ as: 'tracker', server: 'github', def: gh }];
    const machine = (n: string) => (n === 'GITHUB_TOKEN' ? 't' : n === 'FLOWBENCH_REPOSITORY' ? 'machine/other' : undefined);
    expect(serversFor({}, { servers: given, repository: 'acme/shop' }, init(true), secrets, machine)).toEqual([{ name: 'tracker', command: 'github-mcp-server', args: ['stdio', '--repository', 'acme/shop'], env: [{ name: 'GITHUB_PERSONAL_ACCESS_TOKEN', value: 't' }] }]);
    // a run with no repository on a host gets no stand-in: the turn fails naming why
    expect(() => serversFor({}, { servers: given }, init(true), secrets, machine)).toThrow('is limited to the run\'s repository, and this run has none on a host');
  });

  it('takes what ACP promises: stdio plus what initialize announces; a configuration may declare less, never more (ADR-0047)', () => {
    expect(toolServersOf({ toolServers: 'none' }, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } })).toBe('none');
    expect(toolServersOf({ toolServers: 'stdio' }, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } })).toBe('stdio');
    expect(toolServersOf({ toolServers: 'http' }, { protocolVersion: 1 })).toBe('stdio');
    expect(toolServersOf({}, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } })).toBe('http');
    expect(toolServersOf({}, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { sse: true } } })).toBe('http');
    expect(toolServersOf({}, { protocolVersion: 1 })).toBe('stdio');
  });

  it('names a server for the capability whichever plugin the repo picked, so the harness\'s mcp__<capability>__* tools are the ones it gets', () => {
    expect(serversFor(servers, { bindings: [{ capability: 'issues', servers: ['tracker'] }] }, init(true), secrets, () => undefined)).toEqual([{ name: 'issues', command: 'tracker-mcp', args: [], env: [{ name: 'TOKEN', value: 's3cr3t' }] }]);
  });

  it('refuses a server it does not have, one the agent cannot reach, and one whose secret the step does not name', () => {
    expect(() => serversFor(servers, { bindings: [{ capability: 'a', servers: ['nope'] }] }, init(true), secrets, () => undefined)).toThrow('neither its workflow version nor this machine defines it');
    expect(() => serversFor(servers, { bindings: [{ capability: 'a', servers: ['web'] }] }, init(false), secrets, () => undefined)).toThrow('takes only local servers');
    expect(() => serversFor(servers, { bindings: [{ capability: 'a', servers: ['tracker'] }] }, init(true), new Map(), () => undefined)).toThrow('needs the secret param "token"');
  });

  it('fills ${NAME} from the machine\'s setup (its store, else its environment), before secret params; a missing variable fails naming it, never a value', () => {
    const defs = ServerDefs.parse({
      gh: { type: 'http', url: 'https://gh.example/mcp', headers: { Authorization: 'Bearer ${GH_TOKEN}', 'X-Both': '${GH_USER}:{param:token}' } },
      local: { type: 'stdio', command: 'gh-mcp', env: { GITHUB_TOKEN: '${GH_TOKEN}' } },
    });
    const env = { GH_TOKEN: 'ghp_x', GH_USER: 'ana' };
    expect(serversFor(defs, { bindings: [{ capability: 'code', servers: ['gh', 'local'] }] }, init(true), secrets, (n) => env[n as keyof typeof env])).toEqual([
      { type: 'http', name: 'code', url: 'https://gh.example/mcp', headers: [{ name: 'Authorization', value: 'Bearer ghp_x' }, { name: 'X-Both', value: 'ana:s3cr3t' }] },
      { name: 'code-2', command: 'gh-mcp', args: [], env: [{ name: 'GITHUB_TOKEN', value: 'ghp_x' }] },
    ]);
    // a secret param's value is never read as a reference to the engine's environment
    expect(serversFor(defs, { bindings: [{ capability: 'c', servers: ['gh'] }] }, init(true), new Map([['token', '${GH_TOKEN}']]), (n) => env[n as keyof typeof env])[0]).toMatchObject({ headers: [{ value: 'Bearer ghp_x' }, { value: 'ana:${GH_TOKEN}' }] });
    for (const bad of [undefined, '']) expect(() => serversFor(defs, { bindings: [{ capability: 'c', servers: ['local'] }] }, init(true), secrets, () => bad)).toThrow('The tool server "local" needs GH_TOKEN, and this machine has no value for it. Set GH_TOKEN in Settings › Runs.');
    expect(envRefsOf(defs)).toEqual(new Set(['GH_TOKEN', 'GH_USER']));
    expect(envRefsOf({}, [{ transport: 'http', url: 'https://x/${HOST:-h}', headers: { a: '${PLAN_TOKEN}' } }, undefined])).toEqual(new Set(['PLAN_TOKEN']));
  });

  it('an agent inherits the engine\'s environment without the engine\'s own variables or the servers\' secret ones', () => {
    const defs = ServerDefs.parse({ gh: { type: 'http', url: 'https://gh.example/mcp', headers: { Authorization: 'Bearer ${GH_TOKEN}' } } });
    const machine = { PATH: '/bin', HOME: '/home/x', CLAUDE_CODE_OAUTH_TOKEN: 'agent-own', GH_TOKEN: 'ghp_x', FLOWBENCH_ENGINE_SERVERS: '{"gh":{"headers":{"Authorization":"Bearer literal"}}}', FLOWBENCH_ENGINE_TOKEN_FILE: '/k', flowbench_other: 'x', GONE: undefined };
    expect(agentEnv(machine, envRefsOf(defs))).toEqual({ PATH: '/bin', HOME: '/home/x', CLAUDE_CODE_OAUTH_TOKEN: 'agent-own', GIT_TERMINAL_PROMPT: '0' });
  });

  it('a run\'s push credential is withheld from its agents: only git is given it (ADR-0048 amendment 5)', async () => {
    const f = fake({ prompt: () => Promise.resolve('end_turn') });
    const env = { HOME: '/home/x', GH_PUSH: 'ghp_push_value' };
    await acpRunner(options(f, { env, setup: envSetup(agent, {}, env) })).run(call(ctx(), { withheld: ['GH_PUSH'] }));
    expect(f.log.launches[0]?.env).toEqual({ HOME: '/home/x', GIT_TERMINAL_PROMPT: '0', WHO: 'writer' });
  });

  it('reads steering support from the agent\'s own words only', () => {
    expect(canSteer({ protocolVersion: 1 })).toBe(false);
    expect(canSteer({ protocolVersion: 1, _meta: { steering: { supported: 'yes' } } })).toBe(false);
    expect(canSteer({ protocolVersion: 1, _meta: { steering: { supported: true } } })).toBe(true);
  });
});

describe('one harness\'s agent checked now (ADR-0046)', () => {
  const probe = (f: ReturnType<typeof fake>, cmd: AgentCommand = agent, extra: Partial<AcpRunnerOptions> = {}, exec?: Exec, deadline?: number) => probeHarness(options(f, extra), 'claude', cmd, f.connect, '/d', deadline, exec);

  it('says what the agent said in initialize, and its own answer to auth/status, asked with no session and no prompt', async () => {
    const out = fake({ auth: 'unauthenticated', caps: { http: true } });
    expect(await probeHarness(options(out), 'claude', agent, out.connect, '/data/sign-in')).toEqual({ harness: 'claude', command: 'my-agent', found: true, started: true, transports: { http: true, sse: false }, toolServers: 'http', authMethods: [], hooks: 'enforced', signIn: 'signed-out', signInBy: 'agent' });
    expect(out.log.launches).toEqual([{ command: 'my-agent', args: ['--as', ''], cwd: '/data/sign-in', env: { HOME: '/home/x', GIT_TERMINAL_PROMPT: '0', WHO: '' } }]);
    expect(out.log.news).toEqual([]);
    expect(out.log.prompts).toEqual([]);
    expect(out.log.closed).toBe(1);
    expect(await probe(fake({ auth: 'authenticated' }))).toMatchObject({ signIn: 'signed-in', signInBy: 'agent', transports: { http: false, sse: false } });
    expect(await probe(fake({ auth: 'not_required' }))).toMatchObject({ signIn: 'signed-in' });
    expect(await probe(fake({ auth: 'maybe' }))).toMatchObject({ signIn: 'unknown', signInBy: 'agent', reason: expect.stringContaining('not one FlowBench knows') as string });
  });

  it('without auth/status, reads the exit code of the agent\'s readiness command; without one either, says it cannot tell', async () => {
    const codex = AgentCommand.parse({ command: 'codex-acp', readiness: { command: 'codex', args: ['login', 'status'] } });
    const ran: Array<{ command: string; args: string[]; cwd: string }> = [];
    const exits = (code: number | undefined): Exec => (l) => (ran.push({ command: l.command, args: l.args, cwd: l.cwd }), Promise.resolve(code));
    expect(await probe(fake({}), codex, {}, exits(0))).toMatchObject({ command: 'codex-acp', signIn: 'signed-in', signInBy: 'command' });
    expect(ran).toEqual([{ command: 'codex', args: ['login', 'status'], cwd: '/d' }]);
    expect(await probe(fake({}), codex, {}, exits(1))).toMatchObject({ signIn: 'signed-out', signInBy: 'command' });
    expect(await probe(fake({}), codex, {}, exits(undefined))).toMatchObject({ signIn: 'unknown', signInBy: 'command', reason: 'its readiness command "codex" could not run or did not end in time' });
    // an agent that answers auth/status is asked, never its command
    ran.length = 0;
    expect(await probe(fake({ auth: 'authenticated' }), codex, {}, exits(1))).toMatchObject({ signIn: 'signed-in', signInBy: 'agent' });
    expect(ran).toEqual([]);
    expect(await probe(fake({}))).toMatchObject({ started: true, signIn: 'unknown', signInBy: 'none', reason: 'its agent does not say, cannot open a session just to check, and it has no readiness command' });
  });

  // codex-acp 0.16.0, as it answered over ACP: a key that is set signs nothing in until the client asks
  const codexMethods = [
    { id: 'chatgpt', name: 'Login with ChatGPT', description: 'Use your ChatGPT login' },
    { type: 'env_var', id: 'codex-api-key', name: 'Use CODEX_API_KEY', vars: [{ name: 'CODEX_API_KEY' }] },
    { type: 'env_var', id: 'openai-api-key', name: 'Use OPENAI_API_KEY', vars: [{ name: 'OPENAI_API_KEY' }] },
  ];

  it('without auth/status or a command, opens a session just to check and closes it, signing in first with a key it reads (AC21)', async () => {
    const keyed = fake({ authMethods: codexMethods, signIn: 'required', close: true });
    expect(await probe(keyed, agent, { env: { HOME: '/home/x', OPENAI_API_KEY: 'sk-1' } })).toMatchObject({ signIn: 'signed-in', signInBy: 'agent', signedInWith: ['OPENAI_API_KEY'], authMethods: ['chatgpt', 'codex-api-key', 'openai-api-key'] });
    expect(keyed.log.authenticated).toEqual(['openai-api-key']);
    expect(keyed.log.news).toEqual([{ cwd: '/d', mcpServers: [] }]);
    expect(keyed.log.closedSessions).toEqual(['s1']);
    expect(keyed.log.prompts).toEqual([]);
    // signed in already (its own login): no key is asked for, none is named
    const own = fake({ authMethods: codexMethods, close: true });
    const ownProbe = await probe(own, agent, { env: { HOME: '/home/x', OPENAI_API_KEY: 'sk-1' } });
    expect(ownProbe).toMatchObject({ signIn: 'signed-in', signInBy: 'agent' });
    expect(ownProbe.signedInWith).toBeUndefined();
    expect(own.log.authenticated).toEqual([]);
    // a key that is set but empty is no key; nothing else to sign in with: signed out, saying how
    const none = fake({ authMethods: codexMethods, signIn: 'required', close: true });
    expect(await probe(none, agent, { env: { HOME: '/home/x', CODEX_API_KEY: '' } })).toMatchObject({ signIn: 'signed-out', signInBy: 'agent', reason: 'it asks for a sign-in: set CODEX_API_KEY or OPENAI_API_KEY for the engine (.env, or a secret in Settings › Runs), or sign in with "Login with ChatGPT" (docs/docker.md, "Sign in")' });
    expect(none.log.authenticated).toEqual([]);
    // another failure is not a sign-in answer
    expect(await probe(fake({ close: true, newFails: new Error('disk full') }))).toMatchObject({ signIn: 'unknown', signInBy: 'agent', reason: expect.stringMatching(/^opening a session to check failed: /u) as string });
    // a command, where one is set, still answers first
    const cmd = AgentCommand.parse({ command: 'codex-acp', readiness: { command: 'check', args: [] } });
    const withCmd = fake({ authMethods: codexMethods, signIn: 'required', close: true });
    expect(await probe(withCmd, cmd, {}, () => Promise.resolve(0))).toMatchObject({ signIn: 'signed-in', signInBy: 'command' });
    expect(withCmd.log.news).toEqual([]);
  });

  it('reads the sign-in methods an agent announced, and says how to sign it in from them', () => {
    const m = signInMethods({ protocolVersion: 1, authMethods: [...codexMethods, { type: 'env_var', id: 'two', name: 'Two keys', vars: [{ name: 'A' }, { name: 'B' }] }, { type: 'env_var', id: 'no-vars', vars: [] }, { id: '' }, 'odd', { type: 'env_var', id: 'bad', vars: ['x', { name: '' }, { name: 'C' }] }] as never });
    expect(m).toEqual({
      env: [
        { id: 'codex-api-key', name: 'Use CODEX_API_KEY', vars: ['CODEX_API_KEY'] },
        { id: 'openai-api-key', name: 'Use OPENAI_API_KEY', vars: ['OPENAI_API_KEY'] },
        { id: 'two', name: 'Two keys', vars: ['A', 'B'] },
        { id: 'bad', name: 'bad', vars: ['C'] },
      ],
      others: ['Login with ChatGPT', 'no-vars'],
    });
    expect(usableSignIn(m, { A: 'x' })).toBeUndefined();
    expect(usableSignIn(m, { A: 'x', B: 'y' })?.id).toBe('two');
    expect(usableSignIn(m, { OPENAI_API_KEY: 'k', CODEX_API_KEY: 'k' })?.id).toBe('codex-api-key');
    expect(signInHelp({ env: [], others: [] })).toBe('sign it in (docs/docker.md, "Sign in")');
    expect(signInHelp({ env: [{ id: 'k', name: 'K', vars: ['KEY'] }], others: [] })).toBe('set KEY for the engine (.env, or a secret in Settings › Runs)');
    expect(signInMethods({ protocolVersion: 1 })).toEqual({ env: [], others: [] });
  });

  it('is unknown, never signed out, when the agent cannot be asked: not installed, failing, gone, or late', async () => {
    expect(await probe(fake({}), agent, { installed: () => Promise.resolve(false) })).toEqual({ harness: 'claude', command: 'my-agent', found: false, started: false, authMethods: [], hooks: 'enforced', signIn: 'unknown', signInBy: 'none', reason: '"my-agent" is not on this machine.' });
    // whether its hooks run is a fact of the harness FlowBench proved, said even when it is not there (QA P15-5)
    expect(await probe(fake({}), AgentCommand.parse({ ...agent, target: 'codex' }), { installed: () => Promise.resolve(false) })).toMatchObject({ hooks: 'none' });
    expect(await probe(fake({}), AgentCommand.parse({ ...agent, target: 'gemini' }), { installed: () => Promise.resolve(false) })).not.toHaveProperty('hooks');
    expect(await probe(fake({ auth: 'fail' }))).toMatchObject({ found: true, started: false, signIn: 'unknown', reason: expect.stringContaining('it did not start') as string });
    const gone = fake({ auth: 'authenticated' });
    gone.exit(new Error('The agent stopped (exit 1).'));
    expect(await probe(gone)).toMatchObject({ started: false, signIn: 'unknown', reason: 'it did not start: The agent stopped (exit 1).' });
    const late = fake({ auth: 'hang' });
    expect(await probe(late, agent, {}, undefined, 10)).toMatchObject({ signIn: 'unknown', reason: expect.stringContaining('did not answer within') as string });
    expect(late.log.closed).toBe(1);
    // the engine stopping ends a check at once, its agent with it, however long its deadline
    const stopping = new AbortController();
    const hung = fake({ auth: 'hang' });
    const checking = probeHarness(options(hung), 'claude', agent, hung.connect, '/d', 3_600_000, undefined, stopping.signal);
    await vi.waitFor(() => { expect(hung.log.launches).toHaveLength(1); });
    stopping.abort();
    expect(await checking).toMatchObject({ started: false, signIn: 'unknown', reason: 'it did not start: the engine is stopping' });
    expect(hung.log.closed).toBe(1);
    // already stopping: no agent is started at all
    const never = fake({ auth: 'authenticated' });
    expect(await probeHarness(options(never), 'claude', agent, never.connect, '/d', undefined, undefined, stopping.signal)).toMatchObject({ started: false, reason: 'it did not start: the engine is stopping' });
    expect(never.log.closed).toBe(0);
    const cannot: ReturnType<typeof fake>['connect'] = () => {
      throw new Error('spawn my-agent ENOENT');
    };
    expect(await probeHarness(options(fake({})), 'claude', agent, cannot, '/d')).toMatchObject({ started: false, signIn: 'unknown', reason: 'it did not start: spawn my-agent ENOENT' });
  });

  it('runs a real readiness command and reads its exit code', async () => {
    const l = { args: [], cwd: tmpdir(), env: { PATH: process.env['PATH'] ?? '' } };
    expect(await execExit({ command: process.execPath, ...l, args: ['-e', 'process.exit(0)'] }, 10_000)).toBe(0);
    expect(await execExit({ command: process.execPath, ...l, args: ['-e', 'process.exit(3)'] }, 10_000)).toBe(3);
    expect(await execExit({ command: join(tmpdir(), 'no-such-program'), ...l }, 10_000)).toBeUndefined();
    expect(await execExit({ command: process.execPath, ...l, args: ['-e', 'setTimeout(() => {}, 60000)'] }, 50)).toBeUndefined();
    // a stop ends it before its deadline
    const stop = new AbortController();
    const running = execExit({ command: process.execPath, ...l, args: ['-e', 'setTimeout(() => {}, 60000)'] }, 3_600_000, stop.signal);
    stop.abort();
    expect(await running).toBeUndefined();
  });

  it('a turn whose agent asks for a sign-in is signed in with a key it reads, once, and the run\'s log says so (AC21)', async () => {
    const methodsOf = [{ type: 'env_var', id: 'openai-api-key', name: 'Use OPENAI_API_KEY', vars: [{ name: 'OPENAI_API_KEY' }] }, { id: 'chatgpt', name: 'Login with ChatGPT' }];
    const f = fake({ authMethods: methodsOf, signIn: 'required' });
    const c = ctx();
    expect(await acpRunner(options(f, { env: { HOME: '/home/x', OPENAI_API_KEY: 'sk-1' } })).run(call(c))).toMatchObject({ stopReason: 'end_turn', session: 's1' });
    expect(f.log.authenticated).toEqual(['openai-api-key']);
    expect(c.reports).toContainEqual({ kind: 'notice', text: 'The claude agent asked for a sign-in, so FlowBench signed it in with OPENAI_API_KEY (its "Use OPENAI_API_KEY" sign-in).' });
    // already signed in: the key is never used over the person's own sign-in
    const own = fake({ authMethods: methodsOf });
    await acpRunner(options(own, { env: { HOME: '/home/x', OPENAI_API_KEY: 'sk-1' } })).run(call(ctx()));
    expect(own.log.authenticated).toEqual([]);
    // no key: the refusal says which keys it reads and how else to sign in
    const none = fake({ authMethods: methodsOf, signIn: 'required' });
    await expect(acpRunner(options(none)).run(call(ctx()))).rejects.toThrow('Set OPENAI_API_KEY for the engine (.env, or a secret in Settings › Runs), or sign in with "Login with ChatGPT" (docs/docker.md, "Sign in"), then Retry.');
  });

  it('a step whose tool server cannot serve stops before its turn, naming it; one that can is given it (P7-3)', async () => {
    const asked: unknown[] = [];
    const f = fake({ caps: { http: true } });
    const run = (state: 'reachable' | 'needs-sign-in') => acpRunner(options(f, { toolCheck: (spec) => (asked.push(spec), Promise.resolve({ state, ...(state === 'reachable' ? { tools: 1 } : { reason: 'it answers HTTP 401' }), at: 0 })) })).run(call(ctx(), { bindings: [{ capability: 'tracker', servers: ['web'] }] }));
    await expect(run('needs-sign-in')).rejects.toThrow('The tool server "tracker" isn\'t usable: it needs a sign-in (it answers HTTP 401). Sign in to it, or set its token, in Settings › Runs, then Retry.');
    expect(f.log.news).toEqual([]);
    // the server checked is the one the agent would be given, values filled
    expect(asked).toEqual([{ type: 'http', name: 'tracker', url: 'https://tools.example/mcp', headers: [{ name: 'authorization', value: 'Bearer s3cr3t' }] }]);
    await expect(run('reachable')).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(f.log.news).toHaveLength(1);
  });

  it('a server is checked and given as signed in: the engine\'s token for its address, never one the check has not seen (ADR-0057)', async () => {
    const asked: unknown[] = [];
    const f = fake({ caps: { http: true } });
    const signedIn = (spec: McpServer): Promise<McpServer> => Promise.resolve('type' in spec && spec.type === 'http' ? { ...spec, headers: [...spec.headers, { name: 'x-signed-in', value: 'yes' }] } : spec);
    const run = (state: 'reachable' | 'needs-sign-in') => acpRunner(options(f, { signedIn, toolCheck: (spec) => (asked.push(spec), Promise.resolve({ state, ...(state === 'reachable' ? { tools: 1 } : { reason: 'it answers HTTP 401' }), at: 0 })) })).run(call(ctx(), { bindings: [{ capability: 'tracker', servers: ['web'] }] }));
    // a sign-in that lapsed (or never finished) is a refused check: the step stops before its turn
    await expect(run('needs-sign-in')).rejects.toThrow(/needs a sign-in/u);
    expect(f.log.news).toEqual([]);
    await expect(run('reachable')).resolves.toMatchObject({ stopReason: 'end_turn' });
    const given = { type: 'http', name: 'tracker', url: 'https://tools.example/mcp', headers: [{ name: 'authorization', value: 'Bearer s3cr3t' }, { name: 'x-signed-in', value: 'yes' }] };
    expect(asked).toEqual([given, given]);
    expect(JSON.stringify(f.log.news)).toContain('x-signed-in');
  });

  it('a turn the agent refuses for want of a sign-in says so, and where to give it', async () => {
    const f = fake({
      prompt: () => {
        throw RequestError.authRequired(undefined, 'Authentication required');
      },
    });
    await expect(acpRunner(options(f)).run(call(ctx()))).rejects.toThrow(/^The claude agent is not signed in where FlowBench runs it \(.*Authentication required\)\. Sign it in \(docs\/docker\.md, "Sign in"\), then Retry\.$/u);
    expect(turnError(RequestError.authRequired(undefined, 'no'), 'codex').message).toMatch(/Sign it in \(docs\/docker\.md, "Sign in"\), then Retry\.$/u);
    expect(AUTH_REQUIRED_CODE).toBe(RequestError.authRequired().code);
    expect(turnError(new Error('other'), 'codex').message).toBe('other');
    expect(turnError('plain', 'codex').message).toBe('plain');
  });

  it('names a machine\'s own servers as facts, without a value, and reads an environment as a setup', () => {
    // the address with no sign-in or query, and the names of variables and headers (P13-2)
    expect(serverFacts({ jira: { type: 'http', url: 'https://me:pw@j/mcp?key=v#x', headers: { Authorization: 'Bearer ${JIRA_TOKEN}' } }, gh: { type: 'stdio', command: 'gh-mcp', args: ['--token', 'v'], env: { GH_TOKEN: '${GH_TOKEN}', GH_HOST: 'github.com' } } })).toEqual([
      { name: 'jira', transport: 'http', secrets: ['JIRA_TOKEN'], url: 'https://j/mcp', keys: ['Authorization'] },
      { name: 'gh', transport: 'stdio', secrets: ['GH_TOKEN'], program: 'gh-mcp', keys: ['GH_TOKEN', 'GH_HOST'] },
    ]);
    const s = envSetup({ command: 'a', args: [], env: {} }, {}, { SET: 'x', EMPTY: '' });
    expect([...s.agents().keys()]).toEqual(['claude']);
    expect([s.value('SET'), s.value('EMPTY'), s.value('NONE')]).toEqual(['x', undefined, undefined]);
  });
});
