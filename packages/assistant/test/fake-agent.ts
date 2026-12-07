/**
 * A fake ACP agent, in process: each test scripts what it says it can do and what its prompt does.
 * Nothing of it is a real agent; it speaks the protocol through the SDK's own agent side, so
 * `acpTurns` is proven against the protocol, not against itself.
 */
import { RequestError, agent as agentApp, methods, type AgentHandlerContext, type ClientApp, type ContentBlock } from '@agentclientprotocol/sdk';
import type { Connect, Launch } from '@flowbench/agent-acp';

export type FakeClient = AgentHandlerContext<unknown>['client'];

export interface Script {
  /** What it says it can do. */
  caps?: { resume?: boolean; load?: boolean; http?: boolean; image?: boolean };
  /** session/resume fails. */
  resumeFails?: boolean;
  /** session/load fails. */
  loadFails?: boolean;
  /** The current value of its model option; none when absent. */
  model?: string;
  /** Other models it offers beside `model`, in a group (as Claude Code groups them). */
  moreModels?: string[];
  /** How it says it can be signed in. */
  authMethods?: string[];
  /** Advertises ACP `auth/status` and answers it with this state ('fail': the request fails). */
  auth?: string;
  /** What it calls itself at initialize; none when absent. */
  info?: { name: string; title?: string; version: string };
  /** The prompt's work (updates, permission requests); answers its stop reason. */
  prompt?: (s: { sessionId: string; client: FakeClient; blocks: ContentBlock[]; log: Log }) => Promise<string>;
  /** The usage it answers a prompt with. */
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number; cachedReadTokens?: number; cachedWriteTokens?: number };
}

export interface NewParams {
  cwd: string;
  mcpServers: unknown;
  _meta?: unknown;
}

export interface Log {
  launches: Launch[];
  news: NewParams[];
  resumed: string[];
  loaded: string[];
  /** Every prompt, with all its content blocks. */
  prompts: ContentBlock[][];
  cancelled: string[];
  /** Every session/set_config_option: the option and the value. */
  set: Array<{ configId: string; value: string }>;
  closed: number;
  /** Resolves once `test` holds of the log (checked whenever the fake records something). */
  when: (test: (l: Log) => boolean) => Promise<void>;
}

export interface Fake {
  connect: Connect;
  log: Log;
  /** The agent's process ends with `e`. */
  exit: (e: Error) => void;
}

/** One session update, as the fake sends it. */
export function update(client: FakeClient, sessionId: string, u: Record<string, unknown>): Promise<void> {
  return client.notify(methods.client.session.update, { sessionId, update: u as never });
}

export function fakeAgent(script: Script = {}): Fake {
  const waiting: Array<{ test: (l: Log) => boolean; go: () => void }> = [];
  const changed = (): void => {
    for (const w of [...waiting])
      if (w.test(log)) {
        waiting.splice(waiting.indexOf(w), 1);
        w.go();
      }
  };
  const log: Log = {
    launches: [],
    news: [],
    resumed: [],
    loaded: [],
    prompts: [],
    cancelled: [],
    set: [],
    closed: 0,
    when: (test) =>
      new Promise<void>((go) => {
        waiting.push({ test, go });
        changed();
      }),
  };
  let fail: (e: Error) => void = () => undefined;
  const exited = new Promise<never>((_, reject) => (fail = reject));
  exited.catch(() => undefined);
  const caps = script.caps ?? {};
  let current = script.model;
  const options = (): unknown[] =>
    current === undefined
      ? []
      : [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: current,
            options: [{ value: script.model, name: script.model }, ...(script.moreModels === undefined ? [] : [{ group: 'more', name: 'More', options: script.moreModels.map((m) => ({ value: m, name: m.toUpperCase(), description: `The ${m} model` })) }])],
          },
        ];
  const app = agentApp({ name: 'fake' })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: caps.load === true,
        mcpCapabilities: { http: caps.http === true },
        promptCapabilities: { image: caps.image === true },
        sessionCapabilities: caps.resume === true ? { resume: {} } : {},
        ...(script.auth !== undefined ? { auth: { status: {} } as never } : {}),
      },
      authMethods: (script.authMethods ?? []).map((n) => ({ id: n.toLowerCase(), name: n })),
      ...(script.info !== undefined ? { agentInfo: script.info } : {}),
    }))
    .onRequest('auth/status' as never, ((p: unknown) => p) as never, (() => {
      if (script.auth === 'fail') throw new Error('cannot tell');
      return { state: script.auth };
    }) as never)
    .onRequest(methods.agent.session.new, ({ params }) => {
      log.news.push({ cwd: params.cwd, mcpServers: params.mcpServers, ...(params._meta !== undefined && params._meta !== null ? { _meta: params._meta } : {}) });
      changed();
      return { sessionId: `s${String(log.news.length)}`, configOptions: options() as never };
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      if (script.resumeFails === true) throw new RequestError(-32002, 'no such session');
      log.resumed.push(params.sessionId);
      changed();
      return { configOptions: options() as never };
    })
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
      if (script.loadFails === true) throw new RequestError(-32002, 'no such session');
      log.loaded.push(params.sessionId);
      changed();
      // a load replays the history: none of it is this turn's
      await update(client, params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old words' } });
      return { configOptions: options() as never };
    })
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      const value = String(params.value);
      log.set.push({ configId: params.configId, value });
      current = value;
      changed();
      return { configOptions: options() as never };
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      log.cancelled.push(params.sessionId);
      changed();
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      log.prompts.push(params.prompt);
      changed();
      const stop = script.prompt === undefined ? 'end_turn' : await script.prompt({ sessionId: params.sessionId, client, blocks: params.prompt, log });
      return { stopReason: stop as 'end_turn', ...(script.usage !== undefined ? { usage: script.usage } : {}) };
    });
  const connect: Connect = (client: ClientApp, launch) => {
    log.launches.push(launch);
    const c = client.connect(app);
    return {
      agent: c.agent,
      exited,
      explain: (e) => Promise.resolve(e),
      // the Assistant ends its agent with close; finish is the engine runner's
      finish: () => {
        log.closed += 1;
        c.close();
        changed();
        return Promise.resolve('');
      },
      close: () => {
        log.closed += 1;
        c.close();
        changed();
        return Promise.resolve();
      },
    };
  };
  return {
    connect,
    log,
    exit: (e) => {
      fail(e);
    },
  };
}
