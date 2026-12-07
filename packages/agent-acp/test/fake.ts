/**
 * A fake ACP agent, in process: each test scripts what it does in a prompt. Nothing of it is a
 * real agent; it speaks the protocol through the SDK's own agent side, so the runner is proven
 * against the protocol, not against itself.
 */
import { RequestError, agent as agentApp, methods, type AgentHandlerContext, type ClientApp } from '@agentclientprotocol/sdk';
import type { Progress, RunPlace } from '@flowbench/contracts';
import type { TurnCall } from '@flowbench/engine-node';
import type { Connect, Launch } from '../src/index.js';

type WorkerCtx = TurnCall['ctx'];

type Client = AgentHandlerContext<unknown>['client'];

export interface Script {
  /** What it says it can do. */
  caps?: { resume?: boolean; load?: boolean; http?: boolean; steering?: boolean };
  /** session/resume or session/load fails. */
  resumeFails?: boolean;
  /** The prompt's work: updates, permission requests; answers its stop reason. */
  prompt?: (s: { sessionId: string; client: Client; text: string; log: Log }) => Promise<string>;
  /** The answer to a steering request. */
  steer?: 'injected' | 'idle' | 'fail' | undefined;
  usage?: unknown;
  /** What the agent's process wrote to stderr during the turn. */
  stderr?: string;
  /** Advertises ACP `auth/status` and answers it with this state ('fail': the request fails; 'hang': it never answers). */
  auth?: string;
  /** Announces these sign-in methods; with `signIn`, refuses `session/new` (authRequired) until `authenticate` names one of its `env_var` methods. */
  authMethods?: unknown[];
  signIn?: 'required';
  /** Says it can close a session (`sessionCapabilities.close`); `session/close` is recorded. */
  close?: boolean;
  /** `session/new` fails with this error, every time. */
  newFails?: Error;
  /** The session's config options (default: one model option, "small"); `session/set_config_option` changes their current values. */
  options?: Array<{ id: string; name: string; category?: string; type: 'select'; currentValue: string; options: Array<{ value: string; name: string }> }>;
}

export interface Log {
  launches: Launch[];
  news: Array<{ mcpServers: unknown; _meta?: unknown; additionalDirectories?: unknown }>;
  resumed: string[];
  loaded: string[];
  prompts: string[];
  steered: string[];
  cancelled: string[];
  /** Every `session/set_config_option`, in order. */
  sets: Array<{ configId: string; value: string }>;
  closed: number;
  /** Every `authenticate`, by method id. */
  authenticated: string[];
  /** Every `session/close`, by session. */
  closedSessions: string[];
  /** Resolves once `test` holds of the log (checked whenever the fake records something). */
  when: (test: (l: Log) => boolean) => Promise<void>;
}

export function fake(script: Script): { connect: Connect; log: Log; exit: (e: Error) => void } {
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
    steered: [],
    cancelled: [],
    sets: [],
    closed: 0,
    authenticated: [],
    closedSessions: [],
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
  const options = structuredClone(script.options) ?? [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'small', options: [{ value: 'small', name: 'Small' }] }];
  const app = agentApp({ name: 'fake' })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: { loadSession: caps.load === true, mcpCapabilities: { http: caps.http === true }, sessionCapabilities: { ...(caps.resume === true ? { resume: {} } : {}), ...(script.close === true ? { close: {} } : {}) }, ...(script.auth !== undefined ? { auth: { status: {} } as never } : {}) },
      authMethods: (script.authMethods ?? []) as never,
      ...(caps.steering === true ? { _meta: { steering: { supported: true } } } : {}),
    }))
    .onRequest(methods.agent.authenticate, ({ params }) => {
      log.authenticated.push(params.methodId);
      return {};
    })
    .onRequest(methods.agent.session.close, ({ params }) => {
      log.closedSessions.push(params.sessionId);
      return {};
    })
    .onRequest(methods.agent.session.new, ({ params }) => {
      if (script.newFails !== undefined) throw script.newFails;
      if (script.signIn === 'required' && log.authenticated.length === 0) throw RequestError.authRequired(undefined, 'Authentication required');
      log.news.push(params);
      return { sessionId: `s${String(log.news.length)}`, configOptions: options };
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      if (script.resumeFails === true) throw new Error('no such session');
      log.resumed.push(params.sessionId);
      return { configOptions: options };
    })
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
      if (script.resumeFails === true) throw new Error('no such session');
      log.loaded.push(params.sessionId);
      // a load replays the history: none of it is this turn's
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old words' } } });
      return {};
    })
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      const value = String(params.value);
      log.sets.push({ configId: params.configId, value });
      const o = options.find((x) => x.id === params.configId);
      if (o === undefined) throw new Error(`no option ${params.configId}`);
      o.currentValue = value;
      return { configOptions: options };
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      log.cancelled.push(params.sessionId);
      changed();
    })
    .onRequest('_session/steering' as never, ((p: unknown) => p) as never, (({ params }: { params: { prompt: Array<{ text: string }> } }) => {
      if (script.steer === 'fail') throw new Error('cannot steer now');
      log.steered.push(params.prompt.map((b) => b.text).join(''));
      changed();
      return { outcome: script.steer ?? 'injected' };
    }) as never)
    .onRequest('auth/status' as never, ((p: unknown) => p) as never, (() => {
      if (script.auth === 'hang') return new Promise(() => undefined);
      if (script.auth === 'fail') throw new Error('cannot tell');
      return { state: script.auth };
    }) as never)
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      const text = params.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('');
      log.prompts.push(text);
      const stop = script.prompt === undefined ? 'end_turn' : await script.prompt({ sessionId: params.sessionId, client, text, log });
      return { stopReason: stop as 'end_turn', ...(script.usage !== undefined ? { usage: script.usage as never } : {}) };
    });
  const connect: Connect = (client: ClientApp, launch) => {
    log.launches.push(launch);
    const c = client.connect(app);
    return {
      agent: c.agent,
      exited,
      explain: (e) => Promise.resolve(e),
      finish: () => {
        log.closed += 1;
        c.close();
        return Promise.resolve(script.stderr ?? '');
      },
      close: () => {
        log.closed += 1;
        c.close();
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

/** A worker context that records what the runner reports and answers permissions as told. */
export function ctx(o: { answer?: (asked: { title: string; detail?: string; options: Array<{ id: string }> }) => string | undefined; signal?: AbortSignal } = {}): WorkerCtx & { reports: Progress[]; asked: unknown[]; take: ((t: string) => boolean) | undefined } {
  const reports: Progress[] = [];
  const asked: unknown[] = [];
  const pinned: { harness: string; place: RunPlace } = { harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'demo', base: 'a'.repeat(40), branch: 'b' } };
  const self = {
    runId: 'r1',
    id: 'e1',
    pinned,
    signal: o.signal ?? new AbortController().signal,
    reports,
    asked,
    take: undefined as ((t: string) => boolean) | undefined,
    progress: (p: Progress) => {
      reports.push(p);
    },
    permission: (p: { title: string; detail?: string; options: Array<{ id: string; label: string; kind?: string }> }) => {
      asked.push(p);
      return Promise.resolve(o.answer?.(p));
    },
    onMessage: (take: (t: string) => boolean) => {
      self.take = take;
    },
  };
  return self;
}
