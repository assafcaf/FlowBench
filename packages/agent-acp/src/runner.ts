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
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream, PROTOCOL_VERSION, type ClientApp, type ClientContext, type InitializeResponse, type McpServer, type NewSessionRequest, type Stream } from '@agentclientprotocol/sdk';
import { STDERR_MAX, hooksOn, stderrEnd, type HarnessReadiness, type PlanServer, type Probe, type SignInState, type ToolServers } from '@flowbench/contracts';
import { markStepProcess, workflowEnv, type TurnCall, type TurnEnd, type TurnRunner } from '@flowbench/engine-node';
import { agentEnv, envRefsOf, fillEnv, fillJson, fillParams, fillVars, harnessOf, usesRole, type AgentCommand, type MachineSetup, type ServerDefs, type TurnVars } from './config.js';
import { unusable, type ToolCheck } from './toolcheck.js';
import { isAuthRequired, openSignedIn, signInHelp, signInMethods, type SignInMethods } from './signin.js';
import { Story, detailOf, ranOn, selectChoices, tokensOf } from './updates.js';

/** P16: after Stop, the agent has 2 s to end its turn before its process is ended. */
export const STOP_GRACE_MS = 2_000;

/**
 * P16 after a Stop: the agent has `STOP_GRACE_MS` to end its turn (`over`, or its process ends by
 * itself), then its process is ended, and this resolves once it has exited (`close`). A stopped
 * turn settles only after this (FLOW-135), so nothing of it still runs in its folder when the
 * engine lets go. An error of `close` is the caller's to report.
 */
export async function closeAfterGrace(conn: Pick<Connection, 'exited' | 'close'>, over: Promise<void>, graceMs: number = STOP_GRACE_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([over, conn.exited.catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, graceMs)))]);
  clearTimeout(timer);
  await conn.close();
}

/** The last characters of the agent's stderr kept, to say why it stopped and to keep in the turn's result (ADR-0051). */
export const STDERR_TAIL = STDERR_MAX;
/** How long a readiness check waits for an agent to start, initialize and answer `auth/status` (or open and close its checking session), or for its readiness command to end. */
export const SIGN_IN_DEADLINE_MS = 20_000;
/** ACP's `auth/status` request (unstable in the SDK we pin, hence named here): whether the agent can start sessions without a sign-in. */
export const AUTH_STATUS_METHOD = 'auth/status';
/** The ACP extension request that puts the person's words into a running turn. */
export const STEER_METHOD = '_session/steering';

/** How a turn reaches its agent: a process from `AgentCommand` (default), or in-process in tests. */
export type Connect = (app: ClientApp, launch: Launch) => Connection;

export interface Connection {
  agent: ClientContext;
  /** Rejects when the agent's process ends, naming how. */
  exited: Promise<never>;
  /**
   * Ends the agent after a turn that answered, and gives the last `STDERR_TAIL` characters its
   * process wrote to stderr: once its stderr has closed, so all it wrote is in, or after
   * `EXIT_WAIT_MS` when the process does not end ('' when it wrote nothing).
   */
  finish(): Promise<string>;
  /** Why a request failed: the process's own end when that is the cause (its stdout closes before it exits), else `e`. */
  explain(e: unknown): Promise<unknown>;
  /**
   * Ends the agent, and resolves once its process has exited (or after `EXIT_WAIT_MS` when it does
   * not end): on Windows a process holds its working folder until it exits, so a caller that removes
   * or reuses that folder waits for this.
   */
  close(): Promise<void>;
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
  /**
   * What the machine is set up with now (ADR-0046): its agents by harness (the default first: it
   * runs a turn that names no harness, ADR-0043) and the secret values tool servers read.
   */
  setup: MachineSetup;
  /** The tool servers runs may bind, by name. */
  servers: ServerDefs;
  /** The secret values of a call, by param (the engine's `CallSecrets`); never logged. */
  secretsOf: (call: string) => ReadonlyMap<string, string>;
  /** The engine's environment: the agent inherits it less the engine's own and the servers' secret variables (`agentEnv`). */
  env: Readonly<Record<string, string | undefined>>;
  connect?: Connect;
  /** Whether an agent's program can be started here (the `runner` readiness check asks it for each one). */
  installed: (a: AgentCommand) => Promise<boolean>;
  /** Whether a tool server, as the agent would be given it, can serve: a check young enough, else one made now (P7-3). Absent: not checked. */
  toolCheck?: (spec: McpServer) => Promise<ToolCheck>;
  /**
   * ADR-0057: the server with the engine's OAuth token for its address, where it has one and its
   * definition sets no Authorization header of its own (`SignIns.withToken`). Absent: as defined.
   */
  signedIn?: (spec: McpServer) => Promise<McpServer>;
}

export interface AcpRunner {
  run: TurnRunner;
  ready(): Promise<Probe>;
}

/** What one check of a harness's agent found (contracts `HarnessReadiness` less where it is set and when). */
export type Probed = Omit<HarnessReadiness, 'from' | 'checkedAt'>;

/** Start the agent process and wrap its stdio as an ACP stream; `exited` rejects when it ends, with its last stderr lines. */
export const spawnAgent: Connect = (app, l) => {
  const proc: ChildProcess = spawn(l.command, l.args, { cwd: l.cwd, env: l.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  // ADR-0061: under OOM the kernel ends an agent's process, never the engine
  markStepProcess(proc.pid);
  const { stdin, stdout, stderr } = proc;
  /* c8 ignore next: a child spawned with three pipes always has them */
  if (stdin === null || stdout === null || stderr === null) throw new Error('The agent process has no standard streams.');
  let tail = '';
  let cut = false;
  stderr.on('data', (d: Buffer) => {
    const all = tail + d.toString('utf8');
    if (all.length > STDERR_TAIL) cut = true;
    tail = all.slice(-STDERR_TAIL);
  });
  // stderr closes once the process has ended and everything it wrote was read
  const drained = new Promise<void>((r) => stderr.once('close', r));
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
    finish: async () => {
      conn.close();
      proc.kill();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([drained, new Promise<void>((r) => (timer = setTimeout(r, EXIT_WAIT_MS)))]);
      clearTimeout(timer);
      return stderrEnd(tail, cut);
    },
    explain: async (e) => {
      if (ended === undefined && proc.exitCode === null && proc.signalCode === null) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([exited.catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, EXIT_WAIT_MS)))]);
        clearTimeout(timer);
      }
      return ended ?? e;
    },
    close: async () => {
      conn.close();
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      proc.kill();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([exited.catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, EXIT_WAIT_MS)))]);
      clearTimeout(timer);
    },
  };
};

export function acpRunner(o: AcpRunnerOptions): AcpRunner {
  const connect = o.connect ?? spawnAgent;
  return {
    ready: async () => {
      const missing: string[] = [];
      for (const [h, a] of o.setup.agents()) if (!(await o.installed(a))) missing.push(`"${a.command}" (${h})`);
      if (missing.length === 0) return { name: 'runner', ok: true };
      return { name: 'runner', ok: false, reason: `The agent program${missing.length > 1 ? 's' : ''} ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not installed on this machine. Install ${missing.length > 1 ? 'them' : 'it'}, or take ${missing.length > 1 ? 'them' : 'it'} out of FLOWBENCH_ENGINE_AGENT / FLOWBENCH_ENGINE_AGENTS.` };
    },
    run: async (c) => turn(o, agentFor(o.setup.agents(), c.harness), connect, c),
  };
}

/**
 * One harness's agent, checked now (ADR-0046): is its program here, does it start and answer
 * ACP `initialize` (its version, the tool-server transports it takes, its sign-in methods), and is
 * it signed in. Signed in is a fact or `unknown`, never a guess: the agent's own `auth/status`
 * answer when it advertises the method, else the exit code of its configured readiness command,
 * else whether it opens a session (AC21: signed in first with a variable it reads, as a turn does;
 * only where it can close it again), else `unknown`. No prompt is sent, so no tokens are spent.
 * `signal` ends a check at once, its agent process with it (the engine stopping must not wait on
 * a check's deadline). Never throws.
 */
export async function probeHarness(o: Pick<AcpRunnerOptions, 'env' | 'servers' | 'installed'>, harness: string, cmd: AgentCommand, connect: Connect, cwd: string, deadlineMs = SIGN_IN_DEADLINE_MS, exec: Exec = execExit, signal?: AbortSignal): Promise<Probed> {
  // whether its hooks run in an engine run: a fact of the harness FlowBench proves (QA P15-5), said whether or not it answers
  const hooks = hooksOn(harnessOf(cmd));
  const base = { harness, command: cmd.command, authMethods: [] as string[], ...(hooks !== undefined ? { hooks } : {}) };
  if (!(await o.installed(cmd))) return { ...base, found: false, started: false, signIn: 'unknown', signInBy: 'none', reason: `"${cmd.command}" is not on this machine.` };
  let conn: Connection | undefined;
  let timer: NodeJS.Timeout | undefined;
  const env = (): Record<string, string> => workflowEnv([agentEnv(o.env, envRefsOf(o.servers)), Object.fromEntries(Object.entries(cmd.env).map(([k, v]) => [k, fillVars(v, vars)]))]);
  // no agent, role or run yet: the turn variables are empty, so a command that names them still starts
  const vars: TurnVars = { agent: '', cwd, roleFile: '', role: '' };
  let init: InitializeResponse;
  let onAbort: (() => void) | undefined;
  try {
    if (signal?.aborted === true) throw new Error('the engine is stopping');
    conn = connect(client({ name: 'flowbench-engine' }), { command: fillVars(cmd.command, vars), args: cmd.args.map((x) => fillVars(x, vars)), cwd, env: env() });
    const c = conn;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`it did not answer within ${String(Math.round(deadlineMs / 1000))} s`));
      }, deadlineMs);
      onAbort = () => {
        reject(new Error('the engine is stopping'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, c.exited, late]);
    init = await race(c.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'flowbench-engine', version: '0.1.0' } }));
    const seen = {
      ...base,
      found: true,
      started: true,
      ...(typeof init.agentInfo?.version === 'string' && init.agentInfo.version !== '' ? { version: init.agentInfo.version } : {}),
      transports: { http: init.agentCapabilities?.mcpCapabilities?.http === true, sse: init.agentCapabilities?.mcpCapabilities?.sse === true },
      toolServers: toolServersOf(cmd, init),
      ...(cmd.folderSlots !== undefined && cmd.folderSlots.length > 0 ? { folderSlots: [...cmd.folderSlots] } : {}),
      authMethods: (init.authMethods ?? []).map((m) => m.id),
    };
    const auth: unknown = init.agentCapabilities?.auth;
    if (isRecord(auth) && isRecord(auth['status'])) {
      const r: unknown = await race(c.agent.request(AUTH_STATUS_METHOD, {}));
      const state = isRecord(r) ? r['state'] : undefined;
      const signIn: SignInState = state === 'unauthenticated' ? 'signed-out' : state === 'authenticated' || state === 'not_required' ? 'signed-in' : 'unknown';
      return { ...seen, signIn, signInBy: 'agent', ...(signIn === 'unknown' ? { reason: 'its answer to "are you signed in?" was not one FlowBench knows' } : {}) };
    }
    if (cmd.readiness !== undefined) {
      const code = await race(exec({ command: cmd.readiness.command, args: cmd.readiness.args, cwd, env: env() }, deadlineMs, signal));
      return code === 0 ? { ...seen, signIn: 'signed-in', signInBy: 'command' } : { ...seen, signIn: code === undefined ? 'unknown' : 'signed-out', signInBy: 'command', ...(code === undefined ? { reason: `its readiness command "${cmd.readiness.command}" could not run or did not end in time` } : {}) };
    }
    // AC21: the path a turn takes, with nothing in it: a session opened in the readiness folder (signed in
    // first with a variable it reads, where it asks for a sign-in) and closed at once. Only for an agent
    // that can close a session, so none is left behind; it sends no prompt, so no model is called.
    const closes = init.agentCapabilities?.sessionCapabilities?.close;
    if (closes === undefined || closes === null) return { ...seen, signIn: 'unknown', signInBy: 'none', reason: 'its agent does not say, cannot open a session just to check, and it has no readiness command' };
    const announced = signInMethods(init);
    const launchEnv = env();
    try {
      const opened = await openSignedIn(
        () => race(c.agent.request(methods.agent.session.new, { cwd, mcpServers: [] })),
        (methodId) => race(c.agent.request(methods.agent.authenticate, { methodId })),
        announced,
        launchEnv,
      );
      await race(c.agent.request(methods.agent.session.close, { sessionId: opened.session.sessionId }));
      return { ...seen, signIn: 'signed-in', signInBy: 'agent', ...(opened.signedInWith !== undefined ? { signedInWith: opened.signedInWith.vars } : {}) };
    } catch (e) {
      if (isAuthRequired(e)) return { ...seen, signIn: 'signed-out', signInBy: 'agent', reason: `it asks for a sign-in: ${signInHelp(announced)}` };
      return { ...seen, signIn: 'unknown', signInBy: 'agent', reason: `opening a session to check failed: ${message(e)}` };
    }
  } catch (e) {
    return { ...base, found: true, started: false, signIn: 'unknown', signInBy: 'none', reason: `it did not start: ${message(e)}` };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
    await conn?.close();
  }
}

/** Runs a program to its end and answers its exit code; undefined when it could not start or ran past the deadline. */
export type Exec = (l: Launch, deadlineMs: number, signal?: AbortSignal) => Promise<number | undefined>;

/** `Exec` with a real process: no shell, output thrown away. */
export const execExit: Exec = (l, deadlineMs, signal) =>
  new Promise((resolve) => {
    const proc = spawn(l.command, l.args, { cwd: l.cwd, env: l.env, stdio: 'ignore', windowsHide: true });
    const end = (code: number | undefined): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(code);
    };
    const stop = (): void => {
      proc.kill();
      end(undefined);
    };
    const timer = setTimeout(stop, deadlineMs);
    signal?.addEventListener('abort', stop, { once: true });
    proc.on('error', () => {
      end(undefined);
    });
    proc.on('exit', (code) => {
      end(code ?? undefined);
    });
  });

/**
 * ADR-0063: a step that keeps its session between a loop's tries, whose agent could not continue
 * that session. The turn fails with this, and its step halts once with Retry (from its brief); a new
 * session is never started in its place, which would change what the workflow says.
 */
export class SessionNotContinued extends Error {
  constructor(step: string, reason: string) {
    super(`${step} could not continue its earlier session: ${reason}. Its block keeps its session between tries, so it does not start a new one on its own. Retry starts it again from its brief.`);
    this.name = 'SessionNotContinued';
  }
}

/**
 * A turn's failure in people's words: an agent that says it needs a sign-in (ACP `authRequired`)
 * names how to give it, from the sign-in methods it announced when it did (`signInHelp`).
 */
export function turnError(e: unknown, harness: string, methods?: SignInMethods): Error {
  if (isAuthRequired(e)) {
    const how = methods === undefined ? 'Sign it in (docs/docker.md, "Sign in")' : capital(signInHelp(methods));
    return new Error(`The ${harness} agent is not signed in where FlowBench runs it (${message(e)}). ${how}, then Retry.`, { cause: e });
  }
  return e instanceof Error ? e : new Error(message(e), { cause: e });
}

/** The agent that runs a turn: the one serving its harness, else (no harness named) the default. */
export function agentFor(agents: ReadonlyMap<string, AgentCommand>, harness: string | undefined): AgentCommand {
  if (harness === undefined) {
    const main = [...agents.values()][0];
    if (main === undefined) throw new Error('This engine runs no agent. Set one up in Settings › Runs (or FLOWBENCH_ENGINE_AGENT).');
    return main;
  }
  const a = agents.get(harness);
  if (a === undefined) throw new Error(`This step runs on the "${harness}" harness, and this engine runs no agent for it (it runs ${[...agents.keys()].map((k) => `"${k}"`).join(', ')}). Add one in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS).`);
  return a;
}

/** The text of the agent's role file, which the exec targets emit (`.flowbench/agents/<agent>.md`); its absence fails the turn, naming it. */
async function readRole(file: string, agent: string, harness: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    throw new Error(`The ${harness} agent needs the definition of "${agent}" at ${file}, and it is not there (${message(e)}). Compile the workflow for the "${harness}" target and dress the repository again.`, { cause: e });
  }
}

async function turn(o: AcpRunnerOptions, cmd: AgentCommand, connect: Connect, c: TurnCall): Promise<TurnEnd> {
  const harness = harnessOf(cmd);
  const roleFile = join(c.cwd, '.flowbench', 'agents', `${c.agent}.md`);
  const vars: TurnVars = { agent: c.agent, cwd: c.cwd, roleFile, ...(usesRole(cmd) ? { role: await readRole(roleFile, c.agent, harness) } : {}) };
  const secrets = o.secretsOf(c.ctx.id);
  // a turn's own secret params are filled in its words; any other `{param:…}` is the workflow's text
  const fill = (t: string) => fillParams(t, secrets, false);
  const text = fill(c.text);
  const brief = fill(c.brief);
  const story = new Story(cmd.modelAt);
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
    command: fillVars(cmd.command, vars),
    args: cmd.args.map((a) => fillVars(a, vars)),
    cwd: c.cwd,
    // the machine's, then the configured agent's: one way to make a workflow process's environment (QA P15-5),
    // and no engine variable survives it
    env: workflowEnv([agentEnv(o.env, new Set([...envRefsOf(o.servers, (c.servers ?? []).map((x) => x.def)), ...(c.withheld ?? [])])), Object.fromEntries(Object.entries(cmd.env).map(([k, v]) => [k, fillVars(v, vars)]))]),
  };
  const conn = connect(app, launch);
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, conn.exited]);
  let signIns: SignInMethods | undefined;
  let ended = false;
  let stopped = false;
  /** The turn answered and its agent was ended with `finish`. */
  let finished = false;
  /** Read afresh after every await: Stop can come at any time (a plain read would be narrowed). */
  const isStopped = (): boolean => stopped || c.ctx.signal.aborted;
  /** After Stop: the agent's process ending, awaited by the turn's `finally`; `over` once the turn has ended. */
  let closing: Promise<void> | undefined;
  let over: () => void = () => undefined;
  const turnOver = new Promise<void>((r) => (over = r));
  const onStop = (): void => {
    stopped = true;
    if (sessionId !== undefined) {
      conn.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => undefined);
    }
    closing = closeAfterGrace(conn, turnOver);
    closing.catch(() => undefined); // the finally awaits it and throws its error
  };
  c.ctx.signal.addEventListener('abort', onStop, { once: true });
  try {
    if (isStopped()) throw new Error('Stopped.');
    const init = await race(conn.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'flowbench-engine', version: '0.1.0' } }));
    const caps = init.agentCapabilities ?? {};
    const announced = signInMethods(init);
    signIns = announced;
    const defined = serversFor(o.servers, { ...c, agent: cmd }, init, secrets, (n) => o.setup.value(n));
    const signedIn = o.signedIn;
    const mcpServers = signedIn === undefined ? defined : await Promise.all(defined.map((m) => signedIn(m)));
    // ADR-0047: never a silent drop; the compiler (T9) and admit refuse this first, so it shows only on a configuration changed mid-run
    if (mcpServers.length > 0 && toolServersOf(cmd, init) === 'none') throw new Error(`This step's agent is given the tool servers ${mcpServers.map((m) => `"${m.name}"`).join(', ')}, and the ${c.harness ?? 'default'} agent takes none. Run it on another harness.`);
    // P7-3: a server that cannot serve stops the step before its turn, never a turn without its tools
    if (o.toolCheck !== undefined) {
      const check = o.toolCheck;
      const checked = await Promise.all(mcpServers.map(async (m) => ({ m, c: await check(m) })));
      for (const { m, c } of checked) if (c.state === 'needs-sign-in' || c.state === 'unreachable') throw unusable(m.name, { ...c, state: c.state });
    }
    const meta = cmd.meta === undefined ? undefined : Object.fromEntries(Object.entries(cmd.meta).map(([k, v]) => [k, fillJson(v, vars)]));
    const extraDirs = c.readDirs.filter((d) => d !== c.cwd);
    const base: NewSessionRequest = { cwd: c.cwd, mcpServers, ...(extraDirs.length > 0 ? { additionalDirectories: extraDirs } : {}), ...(meta !== undefined ? { _meta: meta } : {}) };

    let options: unknown;
    let prompt = text;
    /** Why the agent could not continue the session it was given. */
    let lost: string | undefined;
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
        lost = message(e);
        // ADR-0063: a step that keeps its session never starts a new one in its place (below)
        if (c.keep !== true) c.ctx.progress({ kind: 'notice', text: `The agent could not continue its session (${lost}), so it starts a new one from its brief.` });
      } finally {
        replaying = false;
      }
      if (sessionId === undefined && c.keep === true) throw new SessionNotContinued(c.step, lost ?? `the ${harness} agent offers no way to continue a session`);
      // a session that could not go on: a new one gets the brief and then what it is told (TurnCall)
      if (sessionId === undefined) prompt = `${brief}\n\n${text}`;
    }
    if (sessionId === undefined) {
      const opened = await openSignedIn(
        () => race(conn.agent.request(methods.agent.session.new, base)),
        (methodId) => race(conn.agent.request(methods.agent.authenticate, { methodId })),
        announced,
        launch.env,
      );
      // AC21: the engine asked the agent to sign in with what its environment holds; the run's log says so, and with which
      if (opened.signedInWith !== undefined) c.ctx.progress({ kind: 'notice', text: `The ${harness} agent asked for a sign-in, so FlowBench signed it in with ${opened.signedInWith.vars.join(' and ')} (its "${opened.signedInWith.name}" sign-in).` });
      sessionId = opened.session.sessionId;
      options = opened.session.configOptions;
    }
    const sid = sessionId;
    c.ctx.progress({ kind: 'session', session: sid });
    // the agent's configured options, then the step's model and effort, as the session offers them (ADR-0043)
    const set = async (choice: ReturnType<typeof selectChoices>, want: string, what: string): Promise<void> => {
      const value = pickChoice(choice, want, what, harness);
      if (choice === undefined || choice.current === value) return;
      const r = await race(conn.agent.request(methods.agent.session.setConfigOption, { sessionId: sid, configId: choice.id, value }));
      options = r.configOptions;
    };
    for (const [id, want] of Object.entries(cmd.options ?? {})) await set(selectChoices(options, id, 'id'), fillVars(want, vars), `the option "${id}"`);
    if (c.model !== undefined) await set(selectChoices(options, 'model'), c.model, 'a model');
    if (c.effort !== undefined) await set(selectChoices(options, 'thought_level'), c.effort, 'an effort level');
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
    // ADR-0051, AC17: where the harness's configuration says it reports the model, else ACP's session model state
    const model = ranOn(story.model(), cmd.modelAt !== undefined, story.optionsNow() ?? options);
    // what the agent's process wrote to stderr, as it wrote it: an agent may end its turn as a
    // success and say only there why it did nothing (ADR-0051); the engine adds no reading of its own
    finished = true;
    const stderr = (await conn.finish()).trim();
    return {
      stopReason: done.stopReason,
      last: story.last(),
      session: sid,
      ...(tokens !== undefined ? { tokens } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(stderr !== '' ? { stderr } : {}),
    };
  } catch (e) {
    for (const r of story.end()) c.ctx.progress(r);
    if (isStopped()) throw new Error('Stopped.', { cause: e });
    throw turnError(await conn.explain(e), harness, signIns);
  } finally {
    ended = true;
    c.ctx.signal.removeEventListener('abort', onStop);
    // a stopped turn settles only once its agent's process has ended (FLOW-135)
    over();
    if (closing !== undefined) await closing;
    else if (!finished) await conn.close();
  }
}

/**
 * The value of a session option that `want` names: a choice's value, else its name, else the one
 * choice whose value or name holds it (case aside), so "sonnet" picks "anthropic/claude-sonnet-5"
 * when nothing else matches. No option, no match, or several: an error naming what is offered.
 */
export function pickChoice(choice: ReturnType<typeof selectChoices>, want: string, what: string, harness: string): string {
  if (choice === undefined) throw new Error(`The ${harness} agent offers no ${what.replace(/^(a|an|the) /, '')} to set, and this step asks for "${want}".`);
  const exact = choice.options.find((x) => x.value === want) ?? choice.options.find((x) => x.name === want);
  if (exact !== undefined) return exact.value;
  const w = want.toLowerCase();
  const near = choice.options.filter((x) => x.value.toLowerCase().includes(w) || x.name.toLowerCase().includes(w));
  const only = near.length === 1 ? near[0] : undefined;
  if (only !== undefined) return only.value;
  const list = (near.length > 1 ? near : choice.options).slice(0, 12).map((x) => x.value);
  const more = (near.length > 1 ? near : choice.options).length > list.length ? ', …' : '';
  throw new Error(`The ${harness} agent ${near.length > 1 ? `has several of ${what} that match "${want}"` : `does not offer ${what} "${want}"`} (${near.length > 1 ? 'they are' : 'it offers'}: ${list.join(', ')}${more}). Name one exactly in the agent's models.`);
}

/** What tool servers an agent takes (ADR-0047): its configuration's word where ACP cannot say it, else what `initialize` says. */
export function toolServersOf(cmd: Pick<AgentCommand, 'toolServers'>, init: InitializeResponse): ToolServers {
  // ACP: every agent takes stdio, and http/sse as it announces; a declaration may only take away
  const m = init.agentCapabilities?.mcpCapabilities;
  const announced: ToolServers = m?.http === true || m?.sse === true ? 'http' : 'stdio';
  const rank: Record<ToolServers, number> = { none: 0, stdio: 1, http: 2 };
  return cmd.toolServers !== undefined && rank[cmd.toolServers] < rank[announced] ? cmd.toolServers : announced;
}

/** Whether the agent says it takes the person's words in a running turn. */
export function canSteer(init: InitializeResponse): boolean {
  const meta: unknown = init._meta;
  const s = isRecord(meta) ? meta['steering'] : undefined;
  return isRecord(s) && s['supported'] === true;
}

/**
 * The MCP servers of one turn (ADR-0047): exactly the ones it is given (`TurnCall.servers`: its
 * bound needs', named as the need, and its agent's own plugins'), each as the plan pins it, unless
 * this machine overrides that server by name (FLOWBENCH_ENGINE_SERVERS, e.g. a local path to its
 * program). Its `${NAME}`s are filled from the machine's setup (`${FLOWBENCH_REPOSITORY}` from the run), its `{param:…}` from the turn's
 * secrets. A turn of a plan made before servers were pinned names only bindings: those are the
 * machine's own. A server nobody defines, or one the agent cannot reach (a remote server to an
 * agent that takes only local ones), fails the turn naming it.
 */
export function serversFor(defs: ServerDefs, c: Pick<TurnCall, 'bindings' | 'servers' | 'repository'> & { cwd?: string; agent?: Pick<AgentCommand, 'toolServers' | 'folderSlots'> }, init: InitializeResponse, secrets: ReadonlyMap<string, string>, value: (name: string) => string | undefined): McpServer[] {
  const folder = c.cwd === undefined ? undefined : { cwd: c.cwd, slots: c.agent?.folderSlots ?? [] };
  const given: NonNullable<TurnCall['servers']> = c.servers ?? (c.bindings ?? []).flatMap((b) => b.servers.map((server, i) => ({ as: i ? `${b.capability}-${String(i + 1)}` : b.capability, server })));
  const fill = (v: string, server: string) => fillParams(fillEnv(v, value, server, folder, c.repository), secrets, true);
  const remote = toolServersOf(c.agent ?? {}, init) === 'http';
  const takes = init.agentCapabilities?.mcpCapabilities;
  return given.map((g): McpServer => {
    const own = defs[g.server];
    const d = own !== undefined ? (own.type === 'http' ? { transport: 'http' as const, url: own.url, headers: own.headers } : { transport: 'stdio' as const, command: own.command, args: own.args, env: own.env }) : g.def;
    if (d === undefined) throw new Error(`The run gives the tool server "${g.server}", and neither its workflow version nor this machine defines it. Publish the version again, or add "${g.server}" to FLOWBENCH_ENGINE_SERVERS.`);
    if (d.transport !== 'stdio' && (!remote || takes?.[d.transport] !== true)) throw new Error(`The tool server "${g.server}" is reached over ${d.transport.toUpperCase()}, and this agent takes only local servers.`);
    return specOf(g.as, d, (v) => fill(v, g.server));
  });
}

/** A server's definition as an agent is given it (ACP `McpServer`), every value through `fill`. */
export function specOf(as: string, d: PlanServer, fill: (v: string) => string): McpServer {
  const pairs = (r: Readonly<Record<string, string>>) => Object.entries(r).map(([k, v]) => ({ name: k, value: fill(v) }));
  if (d.transport === 'stdio') return { name: as, command: fill(d.command), args: d.args.map(fill), env: pairs(d.env) };
  return { type: d.transport, name: as, url: fill(d.url), headers: pairs(d.headers) };
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
