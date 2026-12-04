/**
 * One agent turn for the engine, through the Agent Client Protocol (ACP). Harness-agnostic: the
 * agent is any ACP agent, started as `AgentCommand` says; nothing here knows which one it is.
 *
 * A turn: start the agent process, `initialize`, continue the session the engine names (resume or
 * load) or open a new one with the tool servers the run bound, send the text, and report what the
 * agent does as `Progress` while it works. The agent's permission requests go to the person
 * (`ctx.permission`), the person's words go into the live session (`ctx.onMessage`, ACP
 * `_session/steering` where the agent supports it), and Stop cancels the session and ends the
 * process. The engine adds nothing of its own to what the agent is told (no tokens of ours).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream, PROTOCOL_VERSION, type ClientApp, type ClientContext, type InitializeResponse, type McpServer, type NewSessionRequest, type Stream } from '@agentclientprotocol/sdk';
import type { Probe } from '@flowbench/contracts';
import type { TurnCall, TurnEnd, TurnRunner } from '@flowbench/engine-node';
import { agentEnv, fillEnv, fillJson, fillParams, fillVars, type AgentCommand, type ServerDefs, type TurnVars } from './config.js';
import { Story, detailOf, modelOf, tokensOf } from './updates.js';

/** P16: after Stop, the agent has 2 s to end its turn before its process is ended. */
export const STOP_GRACE_MS = 2_000;
/** The last 4,000 characters of the agent's stderr are kept, to say why it stopped. */
export const STDERR_TAIL = 4_000;
/** The ACP extension request that puts the person's words into a running turn. */
export const STEER_METHOD = '_session/steering';

/** How a turn reaches its agent: a process from `AgentCommand` (default), or in-process in tests. */
export type Connect = (app: ClientApp, launch: Launch) => Connection;

export interface Connection {
  agent: ClientContext;
  /** Rejects when the agent's process ends, naming how. */
  exited: Promise<never>;
  /** Why a request failed: the process's own end when that is the cause (its stdout closes before it exits), else `e`. */
  explain(e: unknown): Promise<unknown>;
  close(): void;
}

/** P17: how long a failed request waits for the agent's exit, to name it, before it names the request's own error. */
export const EXIT_WAIT_MS = 1_000;

/** The agent's process as one turn starts it. */
export interface Launch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface AcpRunnerOptions {
  agent: AgentCommand;
  /** The tool servers runs may bind, by name. */
  servers: ServerDefs;
  /** The secret values of a call, by param (the engine's `CallSecrets`); never logged. */
  secretsOf: (call: string) => ReadonlyMap<string, string>;
  /** The engine's environment: the agent inherits it less the engine's own and the servers' secret variables (`agentEnv`); servers' `${NAME}` read it. */
  env: Readonly<Record<string, string | undefined>>;
  connect?: Connect;
  /** Whether the agent's program can be started here (the `runner` readiness check). */
  installed: () => Promise<boolean>;
}

export interface AcpRunner {
  run: TurnRunner;
  ready(): Promise<Probe>;
}

/** Start the agent process and wrap its stdio as an ACP stream; `exited` rejects when it ends, with its last stderr lines. */
export const spawnAgent: Connect = (app, l) => {
  const proc: ChildProcess = spawn(l.command, l.args, { cwd: l.cwd, env: l.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const { stdin, stdout, stderr } = proc;
  /* c8 ignore next: a child spawned with three pipes always has them */
  if (stdin === null || stdout === null || stderr === null) throw new Error('The agent process has no standard streams.');
  let tail = '';
  stderr.on('data', (d: Buffer) => {
    tail = (tail + d.toString('utf8')).slice(-STDERR_TAIL);
  });
  const exited = new Promise<never>((_, reject) => {
    proc.on('error', (e) => {
      reject(new Error(`The agent could not be started (${l.command}): ${e.message}`));
    });
    proc.on('exit', (code, signal) => {
      const last = tail.trim().split('\n').slice(-3).join(' ');
      reject(new Error(`The agent stopped (${code === null ? `signal ${String(signal)}` : `exit ${String(code)}`}).${last === '' ? '' : ` ${last}`}`));
    });
  });
  exited.catch(() => undefined); // read by the turn's race; an exit after the turn is no news
  let ended: Error | undefined;
  exited.catch((e: unknown) => {
    ended = e instanceof Error ? e : new Error(String(e));
  });
  const stream: Stream = ndJsonStream(Writable.toWeb(stdin), Readable.toWeb(stdout) as ReadableStream<Uint8Array>);
  const conn = app.connect(stream);
  return {
    agent: conn.agent,
    exited,
    explain: async (e) => {
      if (ended === undefined && proc.exitCode === null && proc.signalCode === null) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([exited.catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, EXIT_WAIT_MS)))]);
        clearTimeout(timer);
      }
      return ended ?? e;
    },
    close: () => {
      conn.close();
      proc.kill();
    },
  };
};

export function acpRunner(o: AcpRunnerOptions): AcpRunner {
  const connect = o.connect ?? spawnAgent;
  return {
    ready: async () => ((await o.installed()) ? { name: 'runner', ok: true } : { name: 'runner', ok: false, reason: `The agent program "${o.agent.command}" is not installed on this machine. Install it, or name another in FLOWBENCH_ENGINE_AGENT.` }),
    run: (c) => turn(o, connect, c),
  };
}

async function turn(o: AcpRunnerOptions, connect: Connect, c: TurnCall): Promise<TurnEnd> {
  const vars: TurnVars = { agent: c.agent, cwd: c.cwd, roleFile: join(c.cwd, '.flowbench', 'agents', `${c.agent}.md`) };
  const secrets = o.secretsOf(c.ctx.id);
  // a turn's own secret params are filled in its words; any other `{param:…}` is the workflow's text
  const fill = (t: string) => fillParams(t, secrets, false);
  const text = fill(c.text);
  const brief = fill(c.brief);
  const story = new Story();
  let sessionId: string | undefined;
  let replaying = false;

  const app = client({ name: 'flowbench-engine' })
    .onNotification(methods.client.session.update, ({ params }) => {
      if (replaying || params.sessionId !== sessionId) return;
      for (const r of story.take(params.update)) c.ctx.progress(r);
    })
    .onRequest(methods.client.session.requestPermission, async ({ params }) => {
      const call = params.toolCall;
      const detail = detailOf(call.rawInput);
      const choice = await c.ctx.permission({
        title: call.title ?? 'A tool',
        ...(detail !== undefined ? { detail } : {}),
        options: params.options.map((op) => ({ id: op.optionId, label: op.name, kind: op.kind })),
      });
      return choice !== undefined && params.options.some((op) => op.optionId === choice) ? { outcome: { outcome: 'selected' as const, optionId: choice } } : { outcome: { outcome: 'cancelled' as const } };
    });

  const launch: Launch = {
    command: fillVars(o.agent.command, vars),
    args: o.agent.args.map((a) => fillVars(a, vars)),
    cwd: c.cwd,
    // the machine's, then the configured agent's, then the run's own (its kit, ADR-0035): the run names its own checkout
    env: { ...agentEnv(o.env, o.servers), ...Object.fromEntries(Object.entries(o.agent.env).map(([k, v]) => [k, fillVars(v, vars)])), ...c.env },
  };
  const conn = connect(app, launch);
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, conn.exited]);
  let ended = false;
  let stopped = false;
  /** Read afresh after every await: Stop can come at any time (a plain read would be narrowed). */
  const isStopped = (): boolean => stopped || c.ctx.signal.aborted;
  const onStop = (): void => {
    stopped = true;
    if (sessionId !== undefined) {
      conn.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => undefined);
    }
    setTimeout(() => {
      conn.close();
    }, STOP_GRACE_MS).unref();
  };
  c.ctx.signal.addEventListener('abort', onStop, { once: true });
  try {
    if (isStopped()) throw new Error('Stopped.');
    const init = await race(conn.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'flowbench-engine', version: '0.1.0' } }));
    const caps = init.agentCapabilities ?? {};
    const mcpServers = serversFor(o.servers, c, init, secrets, o.env);
    const meta = o.agent.meta === undefined ? undefined : Object.fromEntries(Object.entries(o.agent.meta).map(([k, v]) => [k, fillJson(v, vars)]));
    const extraDirs = c.readDirs.filter((d) => d !== c.cwd);
    const base: NewSessionRequest = { cwd: c.cwd, mcpServers, ...(extraDirs.length > 0 ? { additionalDirectories: extraDirs } : {}), ...(meta !== undefined ? { _meta: meta } : {}) };

    let options: unknown;
    let prompt = text;
    if (c.session !== undefined) {
      try {
        if (caps.sessionCapabilities?.resume) {
          const r = await race(conn.agent.request(methods.agent.session.resume, { sessionId: c.session, ...base }));
          sessionId = c.session;
          options = r.configOptions;
        } else if (caps.loadSession === true) {
          // session/load replays the history as updates: the run's log has it already
          replaying = true;
          sessionId = c.session;
          const r = await race(conn.agent.request(methods.agent.session.load, { sessionId: c.session, ...base }));
          options = r.configOptions;
        }
      } catch (e) {
        if (isStopped()) throw e;
        sessionId = undefined;
        c.ctx.progress({ kind: 'notice', text: `The agent could not continue its session (${message(e)}), so it starts a new one from its brief.` });
      } finally {
        replaying = false;
      }
      // a session that could not go on: a new one gets the brief and then what it is told (TurnCall)
      if (sessionId === undefined) prompt = `${brief}\n\n${text}`;
    }
    if (sessionId === undefined) {
      const r = await race(conn.agent.request(methods.agent.session.new, base));
      sessionId = r.sessionId;
      options = r.configOptions;
    }
    const sid = sessionId;
    c.ctx.progress({ kind: 'session', session: sid });
    if (canSteer(init)) {
      c.ctx.onMessage((words) => {
        if (ended) return false;
        conn.agent.request(STEER_METHOD, { sessionId: sid, prompt: [{ type: 'text', text: words }], _meta: { steering: { idleBehavior: 'promptRequired' } } }).then(
          (r) => {
            if (!(isRecord(r) && r['outcome'] === 'injected') && !ended) c.ctx.progress({ kind: 'notice', text: 'The agent was between steps and did not take the message.' });
          },
          (e: unknown) => {
            if (!ended) c.ctx.progress({ kind: 'notice', text: `The message did not reach the agent: ${message(e)}` });
          },
        );
        return true;
      });
    }
    const done = await race(conn.agent.request(methods.agent.session.prompt, { sessionId: sid, prompt: [{ type: 'text', text: prompt }] }));
    for (const r of story.end()) c.ctx.progress(r);
    // a stopped turn is given up, whatever the agent answered to the cancel
    if (isStopped()) throw new Error('Stopped.');
    const tokens = tokensOf((done as { usage?: unknown }).usage);
    const model = modelOf(options);
    return {
      stopReason: done.stopReason,
      last: story.last(),
      session: sid,
      ...(tokens !== undefined ? { tokens } : {}),
      ...(model !== undefined ? { model } : {}),
    };
  } catch (e) {
    for (const r of story.end()) c.ctx.progress(r);
    if (isStopped()) throw new Error('Stopped.', { cause: e });
    const why = await conn.explain(e);
    throw why instanceof Error ? why : new Error(message(why), { cause: e });
  } finally {
    ended = true;
    c.ctx.signal.removeEventListener('abort', onStop);
    if (!isStopped()) conn.close();
  }
}

/** Whether the agent says it takes the person's words in a running turn. */
export function canSteer(init: InitializeResponse): boolean {
  const meta: unknown = init._meta;
  const s = isRecord(meta) ? meta['steering'] : undefined;
  return isRecord(s) && s['supported'] === true;
}

/**
 * The MCP servers of one turn: exactly the ones its bindings name (`RunStarted.bindings`), each as
 * configured, its `${NAME}` filled from the engine's environment `env` and its `{param:…}` from
 * the turn's secrets. In the session a server goes by its
 * capability, as the compiled harness allows its tools (`mcp__<capability>__*`, then
 * `<capability>-2`… for a plugin with more servers: @flowbench/core `needServerName`), whichever
 * plugin the repository picked. A server that is not configured, or one the agent cannot reach
 * (HTTP to an agent without HTTP MCP), fails the turn naming it.
 */
export function serversFor(defs: ServerDefs, c: Pick<TurnCall, 'bindings'>, init: InitializeResponse, secrets: ReadonlyMap<string, string>, env: Readonly<Record<string, string | undefined>>): McpServer[] {
  const named = new Map<string, string>();
  for (const b of c.bindings ?? []) b.servers.forEach((server, i) => named.set(i ? `${b.capability}-${String(i + 1)}` : b.capability, server));
  return [...named].map(([name, server]): McpServer => {
    const d = defs[server];
    if (d === undefined) throw new Error(`The run binds the tool server "${server}", and this engine has none by that name. Add it to FLOWBENCH_ENGINE_SERVERS.`);
    if (d.type === 'http') {
      if (init.agentCapabilities?.mcpCapabilities?.http !== true) throw new Error(`The tool server "${server}" is reached over HTTP, and this agent takes only local servers.`);
      return { type: 'http', name, url: d.url, headers: Object.entries(d.headers).map(([k, v]) => ({ name: k, value: fillParams(fillEnv(v, env, server), secrets, true) })) };
    }
    return { name, command: d.command, args: d.args, env: Object.entries(d.env).map(([k, v]) => ({ name: k, value: fillParams(fillEnv(v, env, server), secrets, true) })) };
  });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
