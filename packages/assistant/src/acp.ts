/**
 * A turn through the Agent Client Protocol (ACP): the Assistant's one `TurnRunner`. Harness-
 * agnostic: the agent is any ACP program named in configuration (`AgentCommand`); nothing here
 * knows which one it is.
 *
 * A turn starts the agent's process in the conversation's folder, `initialize`s, continues the
 * conversation's session (resume, else load, else a new one, saying so), sends the person's
 * message, and reports every session update as an `Update` while the agent works. The agent's
 * permission requests go to the person (`ask`). Stop cancels the session, and the process is ended
 * `STOP_GRACE_MS` later.
 */
import { client, methods, PROTOCOL_VERSION, type ContentBlock, type InitializeResponse, type McpServer, type NewSessionRequest } from '@agentclientprotocol/sdk';
import { STOP_GRACE_MS, callName, detailOf, modelOf, spawnAgent, textOf, tokensOf, type AgentCommand, type Connect, type Json, type Launch } from '@flowbench/agent-acp';
import type { BoundServer, PromptBlock, TurnCall, TurnEnd, TurnRunner, Update } from './turns.js';

export interface AcpTurnOptions {
  agent: AgentCommand;
  /** The environment the agent inherits (the service's own). */
  env: Readonly<Record<string, string | undefined>>;
  /** For tests: an agent in process. */
  connect?: Connect;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** The vars of the agent's command: its folder, and the instructions when they go through `_meta`. */
interface Vars {
  cwd: string;
  instructions: string;
}

const VAR = /\{(cwd|instructions)\}/g;
export function fillVars(s: string, v: Vars): string {
  return s.replace(VAR, (_m, k: keyof Vars) => v[k]);
}
function fillJson(j: Json, v: Vars): Json {
  if (typeof j === 'string') return fillVars(j, v);
  if (Array.isArray(j)) return j.map((x) => fillJson(x, v));
  if (typeof j === 'object' && j !== null) return Object.fromEntries(Object.entries(j).map(([k, x]) => [k, fillJson(x, v)]));
  return j;
}

/** The subagent call an update belongs to (Claude Code's `parentToolUseId`), when it is one. */
function parentOf(u: Obj): string | undefined {
  const meta = u['_meta'];
  const cc = isObj(meta) ? meta['claudeCode'] : undefined;
  return isObj(cc) ? str(cc['parentToolUseId']) : undefined;
}

/** The last lines of a failed call's text output, at most 300 characters. */
function errorOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const b of content) if (isObj(b) && b['type'] === 'content') parts.push(textOf(b['content']));
  const lines = parts.join('\n').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.length > 0);
  if (lines.length === 0) return undefined;
  const tail = lines.slice(-3).join('\n');
  return tail.length > 300 ? `…${tail.slice(-299)}` : tail;
}

const PLAN_STATE: Record<string, 'pending' | 'running' | 'done'> = { pending: 'pending', in_progress: 'running', completed: 'done' };

/** Session updates as `Update`s: text as it streams, each tool call once when it starts and once when it ends. */
export class Translator {
  private readonly calls = new Map<string, { title?: string; kind?: string; detail?: string; tool?: string; started: boolean; ended: boolean }>();

  take(update: unknown): Update[] {
    if (!isObj(update)) return [];
    const parent = parentOf(update);
    const p = parent !== undefined ? { parent } : {};
    switch (update['sessionUpdate']) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const t = textOf(update['content']);
        return t === '' ? [] : [{ kind: 'say', text: t, thought: update['sessionUpdate'] === 'agent_thought_chunk', ...p }];
      }
      case 'tool_call':
      case 'tool_call_update':
        return this.call(update, p);
      case 'plan': {
        const entries = Array.isArray(update['entries']) ? update['entries'] : [];
        return [{ kind: 'plan', entries: entries.flatMap((x) => (isObj(x) && typeof x['content'] === 'string' && x['content'] !== '' ? [{ text: x['content'].slice(0, 2000), state: PLAN_STATE[String(x['status'])] ?? 'pending' }] : [])).slice(0, 200) }];
      }
      default:
        return [];
    }
  }

  private call(u: Obj, p: { parent?: string }): Update[] {
    const id = str(u['toolCallId']);
    if (id === undefined) return [];
    const c = this.calls.get(id) ?? { started: false, ended: false };
    this.calls.set(id, c);
    const title = str(u['title']);
    if (title !== undefined) c.title = title;
    const kind = str(u['kind']);
    if (kind !== undefined) c.kind = kind;
    const detail = detailOf(u['rawInput']);
    if (detail !== undefined) c.detail = detail;
    const meta = u['_meta'];
    const cc = isObj(meta) ? meta['claudeCode'] : undefined;
    const tool = isObj(cc) ? str(cc['toolName']) : undefined;
    if (tool !== undefined) c.tool = tool;
    const out: Update[] = [];
    const base = { call: id, ...(c.kind !== undefined ? { toolKind: c.kind } : {}), ...p };
    if (!c.started) {
      c.started = true;
      out.push({ kind: 'tool', ...base, title: callName(c).slice(0, 2000), status: 'running' });
    }
    const status = u['status'];
    if (c.ended || (status !== 'completed' && status !== 'failed')) return out;
    // one end per call: a late repeat of its end is not a second line
    c.ended = true;
    const error = status === 'failed' ? (errorOf(u['content']) ?? 'failed') : undefined;
    out.push({ kind: 'tool', ...base, title: callName(c).slice(0, 2000), status, ...(error !== undefined ? { error } : {}) });
    return out;
  }
}

/** The tool servers as ACP takes them; an HTTP one needs an agent that takes HTTP servers. */
export function mcpServers(servers: readonly BoundServer[], init: InitializeResponse): McpServer[] {
  return servers.map((s): McpServer => {
    if (s.type === 'http') {
      if (init.agentCapabilities?.mcpCapabilities?.http !== true) throw new Error(`The tool server "${s.name}" is reached over HTTP, and this agent takes only local servers.`);
      return { type: 'http', name: s.name, url: s.url, headers: Object.entries(s.headers).map(([name, value]) => ({ name, value })) };
    }
    return { name: s.name, command: s.command, args: s.args, env: Object.entries(s.env).map(([name, value]) => ({ name, value })) };
  });
}

/** The message as ACP content; an image goes as an image only to an agent that takes images. */
export function contentOf(prompt: readonly PromptBlock[], images: boolean): ContentBlock[] {
  return prompt.map((b): ContentBlock => {
    if (b.type === 'text') return { type: 'text', text: b.text };
    return images ? { type: 'image', mimeType: b.mimeType, data: b.data } : { type: 'text', text: `(The image ${b.name} was attached, and this agent does not take images.)` };
  });
}

export function acpTurns(o: AcpTurnOptions): TurnRunner {
  const connect = o.connect ?? spawnAgent;
  return (c) => turn(o, connect, c);
}

async function turn(o: AcpTurnOptions, connect: Connect, c: TurnCall): Promise<TurnEnd> {
  const vars: Vars = { cwd: c.cwd, instructions: c.instructions?.via === 'meta' ? c.instructions.text : '' };
  const words = new Translator();
  let sessionId: string | undefined;
  let replaying = false;

  const app = client({ name: 'flowbench-assistant' })
    .onNotification(methods.client.session.update, ({ params }) => {
      if (replaying || params.sessionId !== sessionId) return;
      for (const u of words.take(params.update)) c.report(u);
    })
    .onRequest(methods.client.session.requestPermission, async ({ params }) => {
      const call = params.toolCall;
      const detail = detailOf(call.rawInput);
      const choice = await c.ask({
        title: (call.title ?? 'A tool').slice(0, 2000),
        ...(detail !== undefined ? { detail: detail.slice(0, 2000) } : {}),
        options: params.options.slice(0, 20).map((op) => ({ id: op.optionId, label: op.name.slice(0, 2000) || op.optionId, kind: op.kind })),
      });
      return choice !== null && params.options.some((op) => op.optionId === choice) ? { outcome: { outcome: 'selected' as const, optionId: choice } } : { outcome: { outcome: 'cancelled' as const } };
    });

  const launch: Launch = {
    command: fillVars(o.agent.command, vars),
    args: o.agent.args.map((a) => fillVars(a, vars)),
    cwd: c.cwd,
    env: { ...definedOf(o.env), ...Object.fromEntries(Object.entries(o.agent.env).map(([k, v]) => [k, fillVars(v, vars)])) },
  };
  const conn = connect(app, launch);
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, conn.exited]);
  let stopped = false;
  const isStopped = (): boolean => stopped || c.signal.aborted;
  const onStop = (): void => {
    stopped = true;
    if (sessionId !== undefined) conn.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => undefined);
    setTimeout(() => {
      conn.close();
    }, STOP_GRACE_MS).unref();
  };
  c.signal.addEventListener('abort', onStop, { once: true });
  try {
    if (isStopped()) throw new Error('Stopped.');
    const init = await race(conn.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'flowbench-assistant', version: '0.1.0' } }));
    const caps = init.agentCapabilities ?? {};
    const meta = o.agent.meta === undefined ? undefined : Object.fromEntries(Object.entries(o.agent.meta).map(([k, v]) => [k, fillJson(v, vars)]));
    const base: NewSessionRequest = { cwd: c.cwd, mcpServers: mcpServers(c.servers, init), ...(meta !== undefined ? { _meta: meta } : {}) };

    let options: unknown;
    let resumed = false;
    if (c.session !== undefined) {
      try {
        if (caps.sessionCapabilities?.resume) {
          const r = await race(conn.agent.request(methods.agent.session.resume, { sessionId: c.session, ...base }));
          sessionId = c.session;
          options = r.configOptions;
          resumed = true;
        } else if (caps.loadSession === true) {
          // session/load replays the history as updates: the conversation's log has it already
          replaying = true;
          sessionId = c.session;
          const r = await race(conn.agent.request(methods.agent.session.load, { sessionId: c.session, ...base }));
          options = r.configOptions;
          resumed = true;
        } else {
          c.report({ kind: 'notice', text: 'This agent cannot continue a session, so it starts a new one and does not remember the turns before.' });
        }
      } catch (e) {
        if (isStopped()) throw e;
        sessionId = undefined;
        c.report({ kind: 'notice', text: `The agent could not continue its session (${message(e).slice(0, 1500)}), so it starts a new one and does not remember the turns before.` });
      } finally {
        replaying = false;
      }
    }
    if (sessionId === undefined) {
      const r = await race(conn.agent.request(methods.agent.session.new, base));
      sessionId = r.sessionId;
      options = r.configOptions;
      resumed = false;
    }
    const sid = sessionId;
    c.report({ kind: 'session', session: sid, resumed });
    // a new session is told the profile's instructions first, when they go in the prompt
    const lead: PromptBlock[] = !resumed && c.instructions?.via === 'prompt' ? [{ type: 'text', text: c.instructions.text }] : [];
    const prompt = contentOf([...lead, ...c.prompt], init.agentCapabilities?.promptCapabilities?.image === true);
    const done = await race(conn.agent.request(methods.agent.session.prompt, { sessionId: sid, prompt }));
    if (isStopped()) throw new Error('Stopped.');
    const tokens = tokensOf((done as { usage?: unknown }).usage);
    const model = modelOf(options);
    return { stopReason: done.stopReason, ...(tokens !== undefined ? { tokens } : {}), ...(model !== undefined ? { model } : {}) };
  } catch (e) {
    if (isStopped()) throw new Error('Stopped.', { cause: e });
    const why = await conn.explain(e);
    throw why instanceof Error ? why : new Error(message(why), { cause: e });
  } finally {
    c.signal.removeEventListener('abort', onStop);
    if (!isStopped()) conn.close();
  }
}

function definedOf(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  return out;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
