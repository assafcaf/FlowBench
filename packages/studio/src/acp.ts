/**
 * One turn of the panel as an Agent Client Protocol client. The local server starts the chosen
 * agent (agents.ts) over stdio, initializes it, opens or resumes a session with the flowbench
 * tools as an MCP server, sends the person's message, and maps the agent's updates to panel
 * events. Nothing here is specific to one agent.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { client, methods, ndJsonStream, PROTOCOL_VERSION, type ClientApp, type ClientContext, type ContentBlock, type InitializeResponse, type McpServer, type NewSessionRequest, type NewSessionResponse, type SessionConfigOption, type SessionNotification, type Stream, type ToolCallUpdate } from '@agentclientprotocol/sdk';
import type { AgentLaunch, AgentSpec } from './agents.js';
import type { StudioEvent } from './events.js';
import { folderOf, readGuard } from './paths.js';
import type { Tokens } from '@flowbench/schema';

export const BRIDGE = fileURLToPath(new URL('../bin/mcp-bridge.mjs', import.meta.url));

/** What a session was opened with; a stored session resumes only when all of it matches. */
export interface SessionKey {
  agent: string;
  model?: string;
  cwd: string;
  /** Hash of the instructions and the readable folders. */
  instructions: string;
}

export const sameKey = (a: SessionKey | undefined, b: SessionKey): boolean =>
  !!a && a.agent === b.agent && (a.model ?? '') === (b.model ?? '') && a.cwd === b.cwd && a.instructions === b.instructions;

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

export interface AcpTurn {
  agent: AgentSpec;
  /** Model value from the agent's own model option; default the agent's default. */
  model?: string;
  cwd: string;
  readDirs: string[];
  instructions: string;
  /** The message as ACP content (attachments first). */
  prompt: ContentBlock[];
  /** A session to continue (with what it was opened with). */
  resume?: { sessionId: string; key: SessionKey };
  /** Sent instead of `prompt` when the session could not be resumed and a new one was opened (it lacks the context `prompt` assumes). */
  freshPrompt?: ContentBlock[];
  /** Where the flowbench tools are served for this turn; absent = no MCP servers. */
  mcpUrl?: string;
  /** More MCP servers for this session (a run step's needs, runs/needs.ts), made once the agent said what it takes; a throw ends the turn with that message. */
  extraServers?: (init: InitializeResponse) => McpServer[];
  /** Added to the agent process's environment (a run: `agent.runEnv`). */
  env?: Record<string, string>;
  /** Replaces `agent.launch()` (a run's step: `agent.step(...)`); null = it is not installed. */
  launch?: AgentLaunch | null;
  /** Replaces `agent.sessionMeta(...)` for session/new and session/resume (a run: `agent.runMeta()`). */
  sessionMeta?: Record<string, unknown>;
  /** panel (default): flowbench tools and reads inside readDirs are answered here, the rest asks.
   *  ask: every permission request asks, with the tool's command or path as `detail`.
   *  reads: reads inside readDirs are answered here; the rest asks, with `detail` (a talk beside a run). */
  permissions?: 'panel' | 'ask' | 'reads';
  /** The panel: reads outside readDirs are asked in the panel (Allow once, Always allow the
   *  folder, Deny) instead of refused. `allowed` = folders the person always allowed (read each
   *  time), `files` = files the person named in the message (open without asking). */
  readAsk?: { allowed: () => string[]; files: string[]; remember: (dir: string) => void };
  emit: (e: StudioEvent) => void;
  /** Unique per turn; prefixes permission ids. */
  turnId?: string;
  /** Ask the person; resolves with the chosen optionId, or undefined (cancelled). */
  askPermission: (id: string) => Promise<string | undefined>;
  signal?: AbortSignal;
  /** For tests: an in-process agent instead of a process. */
  connect?: (app: ClientApp) => { agent: ClientContext; close: () => void };
  /**
   * Called with a way to reach the running turn once the session is open (when the agent can take
   * a message mid-turn: ACP `_session/steering`), and with undefined when the turn ends.
   */
  onSteer?: (steer: Steer | undefined) => void;
}

/** Put a message into the running turn: `injected`, or `idle` when no turn runs (the caller sends it as a turn). */
export type Steer = (text: string) => Promise<'injected' | 'idle'>;

/** The ACP extension request that adds a message to a running turn. */
export const STEER_METHOD = '_session/steering';

/** Whether the agent says it takes a message mid-turn. */
export const canSteer = (init: InitializeResponse): boolean => (init._meta as { steering?: { supported?: unknown } } | null | undefined)?.steering?.supported === true;

/** The agent process's environment: the server's, with `extra` on top. */
export const agentEnv = (extra?: Record<string, string>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => (extra ? { ...base, ...extra } : base);

/** Start the agent process and wrap its stdio as an ACP stream. */
export function startAgent(l: AgentLaunch, cwd: string, env?: Record<string, string>): { proc: ChildProcess; stream: Stream } {
  const proc = spawn(l.command, l.args, { cwd, shell: l.shell ?? false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: agentEnv(env) });
  const stream = ndJsonStream(Writable.toWeb(proc.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(proc.stdout!) as unknown as ReadableStream<Uint8Array>);
  return { proc, stream };
}

/** The model option an agent offers (category "model"), as {current, options}. */
export function modelOption(opts: SessionConfigOption[] | null | undefined): { id: string; current: string; options: Array<{ value: string; name: string; description?: string }> } | null {
  const o = (opts ?? []).find((x) => x.category === 'model' && x.type === 'select');
  if (!o || o.type !== 'select') return null;
  const flat: Array<{ value: string; name: string; description?: string }> = [];
  for (const item of o.options as Array<Record<string, unknown>>) {
    if (Array.isArray(item.options)) for (const g of item.options as Array<{ value: string; name: string; description?: string | null }>) flat.push({ value: g.value, name: g.name, ...(g.description ? { description: g.description } : {}) });
    else flat.push({ value: String(item.value), name: String(item.name), ...(item.description ? { description: String(item.description) } : {}) });
  }
  return { id: o.id, current: o.currentValue, options: flat };
}

const textOf = (c: unknown): string => {
  const b = c as { type?: string; text?: string };
  return b?.type === 'text' && typeof b.text === 'string' ? b.text : '';
};

/** Paths a tool call says it touches (ACP locations, or common raw input fields). */
function pathsOf(t: ToolCallUpdate): string[] {
  const out = (t.locations ?? []).map((l) => l.path);
  const raw = (t.rawInput ?? {}) as Record<string, unknown>;
  for (const k of ['file_path', 'path', 'absolute_path', 'dir_path']) if (typeof raw[k] === 'string') out.push(raw[k] as string);
  return [...new Set(out)];
}

/** The `permission` event, with the tool's command or path verbatim when permissions are 'ask'. */
export type PermissionEvent = Extract<StudioEvent, { type: 'permission' }> & { detail?: string };

/** What a tool call would run or touch, from its raw input (command, file_path or path). */
export function detailOf(t: ToolCallUpdate): string | undefined {
  const raw = (t.rawInput ?? {}) as Record<string, unknown>;
  for (const k of ['command', 'file_path', 'path']) if (typeof raw[k] === 'string' && raw[k]) return raw[k] as string;
  return undefined;
}

/** Titles the agent sends before it knows the input (Bash streams its command later), or for no tool in particular. */
const PLACEHOLDER = new Set(['Terminal', 'Tool', 'Unknown Tool', 'Task', '']);

/**
 * A tool line's words: the agent's title when it says what the call did; else what it ran or
 * touched ("Ran npm test", "Read a.md"); else the tool's own name ("TodoWrite"); never a bare "Tool"
 * when anything better is known.
 */
export function callName(seen: { title?: string; kind?: string; detail?: string; tool?: string }): string {
  const t = seen.title?.trim() ?? '';
  if (!PLACEHOLDER.has(t)) return t;
  if (seen.detail) return seen.kind === 'execute' || seen.tool === 'Bash' || seen.tool === 'PowerShell' ? `Ran ${seen.detail}` : toolTitle(seen.kind, seen.detail);
  if (seen.tool && !/^mcp__/.test(seen.tool)) return seen.tool;
  return t || toolTitle(seen.kind);
}

/** A tool line's words when the agent gave no title: its ACP kind plus the command or path. */
export function toolTitle(kind?: string, detail?: string): string {
  const k = kind && kind !== 'other' ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'Tool';
  return detail ? `${k} ${detail}` : k;
}

/**
 * A call of the flowbench MCP tools (by tool name: `mcp__flowbench__…`, or a title naming the
 * flowbench MCP server), never a call that merely mentions "flowbench": reading
 * `.flowbench/jobs/…` or running `.flowbench/bin/fb.sh` is ordinary work, shown and asked like any.
 */
export const isFlowbench = (t: ToolCallUpdate): boolean => {
  const tool = (t._meta as { claudeCode?: { toolName?: unknown } } | undefined)?.claudeCode?.toolName;
  const name = (t as { name?: string }).name;
  return [tool, name, t.title].some((x) => typeof x === 'string' && (/^mcp__flowbench__/.test(x) || /\(flowbench MCP Server\)$/i.test(x)));
};

export function friendlyError(e: unknown, agent: AgentSpec): string {
  const err = e as { code?: number; message?: string; data?: unknown };
  const msg = String(err?.message ?? e);
  if (err?.code === -32000 || /auth|login|sign in|credential|api key|unauthor/i.test(msg)) {
    return `${agent.name} is not signed in. Run \`${agent.login}\` in a terminal (or set ${agent.apiKeyEnv.join(' or ')}), then try again. (${msg})`;
  }
  if (/ENOENT|not recognized|cannot find/i.test(msg)) return `${agent.name} could not be started. Install it with: ${agent.install}`;
  return msg;
}

/** Initialize; returns the agent's capabilities. */
async function initialize(agent: ClientContext): Promise<InitializeResponse> {
  return agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'flowbench-editor', version: '0.2.0' },
  });
}

/** The flowbench tools as the agent can take them: HTTP if it can, else the stdio bridge. */
export function mcpServerFor(init: InitializeResponse, url: string): McpServer {
  if (init.agentCapabilities?.mcpCapabilities?.http) return { type: 'http', name: 'flowbench', url, headers: [] };
  return { name: 'flowbench', command: process.execPath, args: [BRIDGE, url], env: [] };
}

/** The input of an Agent (Task) tool call: it has a prompt and a subagent type or a description. */
function agentInput(raw: unknown): { type?: string; name?: string; description?: string; prompt?: string; background?: boolean } | undefined {
  const r = (raw ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === 'string' && r[k] ? (r[k] as string) : undefined);
  const prompt = str('prompt');
  if (!prompt || (!str('subagent_type') && !str('description'))) return undefined;
  const type = str('subagent_type');
  const name = str('name');
  const description = str('description');
  return { prompt, ...(type ? { type } : {}), ...(name ? { name } : {}), ...(description ? { description } : {}), ...(r.run_in_background === true ? { background: true } : {}) };
}

/**
 * The REPORT line in a call's input, when an agent hands its report back through a tool (the
 * text of any string field, e.g. SubagentHandback's `message`): the full line, `REPORT <name> <WORD> …`.
 */
export function reportInInput(raw: unknown): string | undefined {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).message : undefined;
  if (typeof v !== 'string' || !v.includes('REPORT ')) return undefined;
  const lines = v.split(/\r?\n/).map((l) => l.replace(/^[\s>*-]*`*/, '').replace(/`*\s*$/, ''));
  for (let i = lines.length - 1; i >= 0; i--) if (/^REPORT \S+ \S+/.test(lines[i]!)) return lines[i];
  return undefined;
}

/** The tool an agent hands its report back with (Claude Code's SubagentHandback), by its own name, else its title. */
export const isHandback = (seen: { tool?: string; title?: string }): boolean => (seen.tool ?? seen.title) === 'SubagentHandback';

/** The text of a finished call's content blocks. */
function outputText(c: ToolCallUpdate): string | undefined {
  const parts = (c.content ?? []).flatMap((b) => {
    const x = b as { type?: string; content?: { type?: string; text?: string } };
    return x.type === 'content' && x.content?.type === 'text' && x.content.text ? [x.content.text] : [];
  });
  return parts.length ? parts.join('\n') : undefined;
}

/** Why a call failed, in its own words: the last non-empty lines of its output (an exit code, an error), at most 300 characters. */
export function errorOf(c: ToolCallUpdate): string | undefined {
  const t = outputText(c)?.replace(/<\/?tool_use_error>/g, '').trim();
  if (!t) return undefined;
  const lines = t.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const tail = lines.slice(-3).join('\n');
  return tail.length > 300 ? `…${tail.slice(-299)}` : tail;
}

/** Run one turn. Resolves after the `done` event. */
export async function runAcpTurn(t: AcpTurn): Promise<void> {
  const { emit } = t;
  const launch = t.connect ? null : t.launch !== undefined ? t.launch : t.agent.launch();
  if (!t.connect && !launch) {
    emit({ type: 'done', ok: false, error: `${t.agent.name} is not installed on this machine. Install it with: ${t.agent.install}` });
    return;
  }
  const guardNow = () => readGuard([...t.readDirs, ...(t.readAsk?.allowed() ?? [])], t.cwd, t.readAsk?.files ?? []);
  /** Folders allowed once in this turn (Allow once covers the rest of the turn's reads there). */
  const onceDirs: string[] = [];
  let readQueue: Promise<void> = Promise.resolve();
  const readTurnstile = (): Promise<() => void> => {
    let done!: () => void;
    const mine = new Promise<void>((r) => (done = r));
    const before = readQueue;
    readQueue = readQueue.then(() => mine);
    return before.then(() => done);
  };
  let sessionId: string | undefined;
  let replaying = false;
  let permN = 0;
  let lastCost: number | undefined;
  const toolLines = new Map<string, { title?: string; kind?: string; detail?: string; tool?: string; agent?: ReturnType<typeof agentInput>; parent?: string; status?: 'running' | 'completed' | 'failed'; report?: string; paths?: string[] }>();
  /** Every call as it goes, with the Agent call that owns it (claude-agent-acp's `_meta.claudeCode.parentToolUseId`). */
  const emitCall = (c: ToolCallUpdate, seen: { title?: string; kind?: string; detail?: string; tool?: string; agent?: ReturnType<typeof agentInput>; parent?: string; status?: 'running' | 'completed' | 'failed'; report?: string }) => {
    const meta = (c._meta as { claudeCode?: { parentToolUseId?: unknown } } | undefined)?.claudeCode;
    if (typeof meta?.parentToolUseId === 'string') seen.parent = meta.parentToolUseId;
    const had = !!seen.agent;
    seen.agent ??= agentInput(c.rawInput);
    // A REPORT line an agent hands back through SubagentHandback (its message), not in the Agent result. Only
    // that tool: a REPORT line in a file it writes or a command it runs is text, not its report.
    if (isHandback(seen)) seen.report ??= reportInInput(c.rawInput);
    // An update with no status keeps the last one; late updates after the end (hook results, progress beats) say nothing new.
    const status: 'running' | 'completed' | 'failed' = c.status === 'completed' ? 'completed' : c.status === 'failed' ? 'failed' : c.status ? 'running' : ((seen.status as 'running' | 'completed' | 'failed' | undefined) ?? 'running');
    if (seen.status === status && (had || !seen.agent)) return;
    if (seen.status === 'completed' || seen.status === 'failed') return;
    seen.status = status;
    const output = status === 'running' ? undefined : outputText(c);
    emit({ type: 'call', id: c.toolCallId, ...(seen.parent ? { parent: seen.parent } : {}), title: callName(seen), status, ...(seen.agent ? { agent: seen.agent } : {}), ...(output ? { output } : {}), ...(seen.report ? { report: seen.report } : {}) });
  };

  const app = client({ name: 'flowbench-editor' })
    .onNotification(methods.client.session.update, ({ params }: { params: SessionNotification }) => {
      if (replaying || params.sessionId !== sessionId) return;
      const u = params.update as Record<string, unknown> & { sessionUpdate: string };
      switch (u.sessionUpdate) {
        case 'agent_message_chunk':
          if (textOf(u.content)) {
            const p = (u._meta as { claudeCode?: { parentToolUseId?: unknown } } | undefined)?.claudeCode?.parentToolUseId;
            emit({ type: 'text', text: textOf(u.content), ...(typeof p === 'string' ? { parent: p } : {}) });
          }
          break;
        case 'agent_thought_chunk':
          if (textOf(u.content)) {
            const p = (u._meta as { claudeCode?: { parentToolUseId?: unknown } } | undefined)?.claudeCode?.parentToolUseId;
            emit({ type: 'thought', text: textOf(u.content), ...(typeof p === 'string' ? { parent: p } : {}) });
          }
          break;
        case 'plan': {
          const entries = Array.isArray(u.entries) ? (u.entries as Array<{ content?: unknown; status?: unknown }>) : [];
          emit({
            type: 'plan',
            entries: entries
              .filter((e) => typeof e.content === 'string' && e.content.trim())
              .map((e) => ({ text: (e.content as string).trim(), state: e.status === 'completed' ? 'done' : e.status === 'in_progress' ? 'running' : 'pending' })),
          });
          break;
        }
        case 'tool_call':
        case 'tool_call_update': {
          const c = u as unknown as ToolCallUpdate;
          if (isFlowbench(c)) break; // the flowbench tools report themselves, with their checks
          const seen = toolLines.get(c.toolCallId) ?? {};
          if (c.title) seen.title = c.title;
          if (c.kind) seen.kind = c.kind;
          const detail = detailOf(c);
          if (detail) seen.detail = detail;
          const tool = (c._meta as { claudeCode?: { toolName?: unknown } } | undefined)?.claudeCode?.toolName;
          if (typeof tool === 'string' && tool) seen.tool = tool;
          const touched = pathsOf(c);
          if (touched.length) seen.paths = [...new Set([...(seen.paths ?? []), ...touched])];
          toolLines.set(c.toolCallId, seen);
          const ended = seen.status === 'completed' || seen.status === 'failed';
          emitCall(c, seen);
          // One line per call: a late repeat of its end (a hook result) is not a second line.
          if (!ended && (c.status === 'completed' || c.status === 'failed')) {
            // No title from the agent: its kind and what it ran or touched, never a bare "tool".
            const name = callName(seen);
            emit({ type: 'tool', id: `a-${c.toolCallId}`, name, ok: c.status === 'completed', ...(seen.parent ? { parent: seen.parent } : {}), ...(seen.kind ? { kind: seen.kind } : {}), ...(seen.tool ? { tool: seen.tool } : {}), ...(seen.paths?.length ? { paths: seen.paths } : {}), ...(c.status === 'completed' ? { did: name } : { error: errorOf(c) ?? 'failed' }) });
          }
          break;
        }
        case 'usage_update': {
          const cost = (u.cost as { amount?: number; currency?: string } | undefined) ?? undefined;
          if (cost?.amount !== undefined && (cost.currency ?? 'USD') === 'USD') {
            lastCost = cost.amount;
          }
          emit({ type: 'usage', ...(lastCost !== undefined ? { costUsd: lastCost } : {}), ...(typeof u.used === 'number' ? { used: u.used } : {}), ...(typeof u.size === 'number' ? { size: u.size } : {}) });
          break;
        }
        case 'notice':
          if (typeof u.message === 'string') emit({ type: 'notice', text: u.message });
          break;
        default:
          break;
      }
    })
    .onRequest(methods.client.session.requestPermission, async ({ params }) => {
      const call = params.toolCall;
      const allow = params.options.find((o) => o.kind === 'allow_once') ?? params.options.find((o) => o.kind.startsWith('allow'));
      const reject = params.options.find((o) => o.kind === 'reject_once') ?? params.options.find((o) => o.kind.startsWith('reject'));
      const panel = t.permissions === undefined || t.permissions === 'panel';
      const reads = panel || t.permissions === 'reads';
      // The flowbench tools only touch the open workflow (and Undo takes them back).
      if (panel && isFlowbench(call) && allow) return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } };
      // Reads: inside the open folders only.
      if (reads && (call.kind === 'read' || call.kind === 'search') && reject) {
        const paths = pathsOf(call);
        // One read question at a time (the panel shows one per answer): a second read waits for the
        // first answer, which may already open its folder.
        const release = await readTurnstile();
        try {
          const open = readGuard([...guardNow().dirs, ...onceDirs], t.cwd, t.readAsk?.files ?? []);
          const outside = paths.filter((p) => open.check('Read', { file_path: p }).behavior !== 'allow');
          const ok = paths.length > 0 && outside.length === 0;
          if (ok && allow) return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } };
          if (!ok && t.readAsk && allow && outside.length) {
            // Outside the open folders: the person decides, once or for good, for the folder it is in.
            const dir = folderOf(outside[0]!);
            const id = `${t.turnId ?? 't'}-${++permN}`;
            const shown = outside.length === 1 ? outside[0]! : outside.join(', ');
            emit({ type: 'permission', id, title: `read ${shown}`, kind: 'read', detail: shown, folder: dir, options: [{ optionId: 'once', name: 'Allow this time', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow this folder', kind: 'allow_always' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
            const choice = await t.askPermission(id);
            emit({ type: 'permission-done', id, ...(choice ? { optionId: choice } : {}) });
            if (choice === 'always') for (const p of outside) t.readAsk.remember(folderOf(p));
            if (choice === 'once') for (const p of outside) onceDirs.push(folderOf(p));
            if (choice === 'once' || choice === 'always') return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } };
            return reject ? { outcome: { outcome: 'selected' as const, optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' as const } };
          }
          if (!ok) {
            emit({ type: 'notice', text: `Refused a read outside the open folders${paths.length ? `: ${paths.join(', ')}` : ''}.` });
            return { outcome: { outcome: 'selected' as const, optionId: reject.optionId } };
          }
        } finally {
          release();
        }
      }
      // Anything else: the person decides in the panel.
      const id = `${t.turnId ?? 't'}-${++permN}`;
      const detail = panel ? undefined : detailOf(call);
      const ev: PermissionEvent = { type: 'permission', id, title: call.title ?? 'A tool', ...(call.kind ? { kind: call.kind } : {}), options: params.options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })), ...(detail ? { detail } : {}) };
      emit(ev);
      const choice = await t.askPermission(id);
      emit({ type: 'permission-done', id, ...(choice ? { optionId: choice } : {}) });
      return choice ? { outcome: { outcome: 'selected' as const, optionId: choice } } : { outcome: { outcome: 'cancelled' as const } };
    });

  let proc: ChildProcess | undefined;
  let stderr = '';
  let close: () => void;
  let agentCx: ClientContext;
  if (t.connect) {
    const c = t.connect(app);
    agentCx = c.agent;
    close = c.close;
  } else {
    const started = startAgent(launch!, t.cwd, t.env);
    proc = started.proc;
    proc.stderr!.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString('utf8')).slice(-4000);
    });
    const conn = app.connect(started.stream);
    agentCx = conn.agent;
    close = () => {
      conn.close();
      proc?.kill();
    };
  }

  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
    if (sessionId) void agentCx.request(methods.agent.session.cancel as never, { sessionId } as never).catch(() => undefined);
    setTimeout(close, 1500);
  };
  t.signal?.addEventListener('abort', onAbort);
  const exited = new Promise<never>((_, reject) => proc?.on('exit', (code) => reject(new Error(`${t.agent.name} stopped (exit ${code}).${stderr.trim() ? ` ${stderr.trim().split('\n').slice(-3).join(' ')}` : ''}`))));
  const race = <T,>(p: Promise<T>) => (proc ? Promise.race([p, exited]) : p);

  try {
    const init = await race(initialize(agentCx));
    const caps = init.agentCapabilities ?? {};
    const mcpServers = [...(t.mcpUrl ? [mcpServerFor(init, t.mcpUrl)] : []), ...(t.extraServers?.(init) ?? [])];
    const meta = t.sessionMeta ?? t.agent.sessionMeta?.({ readDirs: t.readDirs, ...(t.readAsk ? { read: true } : {}) });
    const extraDirs = t.readDirs.filter((d) => d !== t.cwd);
    // no instructions (a run's agent step): the session gets nothing of ours
    const systemPrompt = t.instructions && caps.sessionCapabilities?.systemPrompt ? { mode: 'append', content: [{ type: 'text' as const, text: t.instructions }] } : undefined;
    const key: SessionKey = { agent: t.agent.id, ...(t.model ? { model: t.model } : {}), cwd: t.cwd, instructions: hashOf(t.instructions + '\n' + t.readDirs.join('\n')) };
    const base = { cwd: t.cwd, mcpServers, ...(extraDirs.length ? { additionalDirectories: extraDirs } : {}), ...(systemPrompt ? { systemPrompt } : {}), ...(meta ? { _meta: meta } : {}) };

    let configOptions: SessionConfigOption[] | null | undefined;
    let resumed = false;
    if (t.resume && sameKey(t.resume.key, key)) {
      try {
        if (caps.sessionCapabilities?.resume) {
          const r = await race(agentCx.request(methods.agent.session.resume, { sessionId: t.resume.sessionId, ...base }));
          sessionId = t.resume.sessionId;
          configOptions = (r as { configOptions?: SessionConfigOption[] | null }).configOptions;
          resumed = true;
        } else if (caps.loadSession) {
          replaying = true; // session/load replays the history as updates: the panel has it already
          sessionId = t.resume.sessionId;
          const r = await race(agentCx.request(methods.agent.session.load, { sessionId: t.resume.sessionId, ...base }));
          configOptions = (r as { configOptions?: SessionConfigOption[] | null } | undefined)?.configOptions;
          resumed = true;
        }
      } catch {
        sessionId = undefined; // fall back to a fresh session, once
      } finally {
        replaying = false;
      }
    }
    if (!resumed) {
      const r = (await race(agentCx.request(methods.agent.session.new, base as NewSessionRequest))) as NewSessionResponse;
      sessionId = r.sessionId;
      configOptions = r.configOptions;
    }
    const model = modelOption(configOptions);
    if (t.model && model && model.current !== t.model && model.options.some((o) => o.value === t.model)) {
      await race(agentCx.request(methods.agent.session.setConfigOption, { sessionId: sessionId!, configId: model.id, value: t.model }));
    }
    emit({ type: 'session', id: sessionId!, agent: t.agent.id, ...(t.model ? { model: t.model } : {}), cwd: t.cwd, instructions: key.instructions, resumed });

    // Agents without a system prompt option get the instructions with the first message.
    const asked = !resumed && t.resume && t.freshPrompt ? t.freshPrompt : t.prompt;
    const given = caps.promptCapabilities?.image ? asked : asked.map((b): ContentBlock => (b.type === 'image' ? { type: 'text', text: '(An image was attached, but this agent does not take images.)' } : b));
    const prompt: ContentBlock[] = t.instructions && !systemPrompt && !resumed ? [{ type: 'text', text: `<instructions>\n${t.instructions}\n</instructions>` }, ...given] : given;
    if (t.onSteer && canSteer(init)) {
      const sid = sessionId!;
      t.onSteer(async (text) => {
        const r = await agentCx.request<{ outcome?: string }>(STEER_METHOD, { sessionId: sid, prompt: [{ type: 'text', text }], _meta: { steering: { idleBehavior: 'promptRequired' } } });
        return r?.outcome === 'injected' ? 'injected' : 'idle';
      });
    }
    const done = await race(agentCx.request(methods.agent.session.prompt, { sessionId: sessionId!, prompt }));
    // One prompt per agent process: its cost total is this turn's, a resumed session included
    // (claude-agent-acp reports the process's total, measured 2026-12-01: a resumed session starts again from 0).
    const turnCost = lastCost;
    const ok = done.stopReason === 'end_turn' || done.stopReason === 'max_tokens' || done.stopReason === 'max_turn_requests';
    emit({
      type: 'done',
      ok: ok && !cancelled,
      stopReason: done.stopReason,
      ...(turnCost !== undefined ? { costUsd: turnCost } : {}),
      ...(tokensOf((done as { usage?: unknown }).usage) ? { tokens: tokensOf((done as { usage?: unknown }).usage)! } : {}),
      ...(cancelled || done.stopReason === 'cancelled' ? { error: 'Stopped.' } : done.stopReason === 'refusal' ? { error: 'The agent declined this request.' } : {}),
    });
  } catch (e) {
    emit({ type: 'done', ok: false, error: cancelled ? 'Stopped.' : friendlyError(e, t.agent) });
  } finally {
    t.onSteer?.(undefined);
    t.signal?.removeEventListener('abort', onAbort);
    close();
  }
}

/** Start the agent, open a session, read its sign-in and models, close it. Spends no tokens. */
export async function probeAgent(agent: AgentSpec, cwd: string, connect?: AcpTurn['connect']): Promise<{ ok: true; version?: string; models: ReturnType<typeof modelOption>; authMethods: string[] } | { ok: false; error: string }> {
  const launch = connect ? null : agent.launch();
  if (!connect && !launch) return { ok: false, error: `${agent.name} is not installed. Install it with: ${agent.install}` };
  const app = client({ name: 'flowbench-editor' }).onNotification(methods.client.session.update, () => undefined);
  let proc: ChildProcess | undefined;
  let close: () => void;
  let cx: ClientContext;
  if (connect) {
    const c = connect(app);
    cx = c.agent;
    close = c.close;
  } else {
    const s = startAgent(launch!, cwd);
    proc = s.proc;
    const conn = app.connect(s.stream);
    cx = conn.agent;
    close = () => {
      conn.close();
      proc?.kill();
    };
  }
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${agent.name} did not answer within 60 seconds.`)), 60_000));
  try {
    const init = await Promise.race([initialize(cx), timeout]);
    const r = await Promise.race([cx.request(methods.agent.session.new, { cwd, mcpServers: [], ...(agent.sessionMeta ? { _meta: agent.sessionMeta({ readDirs: [] }) } : {}) }), timeout]);
    const models = modelOption(r.configOptions);
    const v = init.agentInfo?.version;
    return { ok: true, ...(v ? { version: v } : {}), models, authMethods: (init.authMethods ?? []).map((m) => m.name) };
  } catch (e) {
    return { ok: false, error: friendlyError(e, agent) };
  } finally {
    close();
  }
}

/** A turn's token usage as ACP reports it on the prompt response (`usage`), in the app's shape. */
export function tokensOf(u: unknown): Tokens | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const o = u as Record<string, unknown>;
  const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const input = n(o.inputTokens);
  const output = n(o.outputTokens);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = n(o.cachedReadTokens);
  const cacheWrite = n(o.cachedWriteTokens);
  const total = n(o.totalTokens) ?? input + output + (cacheRead ?? 0) + (cacheWrite ?? 0);
  return { input, output, ...(cacheRead ? { cacheRead } : {}), ...(cacheWrite ? { cacheWrite } : {}), total };
}

/** Two usages added up. */
export function addTokens(a: Tokens | undefined, b: Tokens): Tokens {
  if (!a) return { ...b };
  const cacheRead = (a.cacheRead ?? 0) + (b.cacheRead ?? 0);
  const cacheWrite = (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0);
  return { input: a.input + b.input, output: a.output + b.output, ...(cacheRead ? { cacheRead } : {}), ...(cacheWrite ? { cacheWrite } : {}), total: a.total + b.total };
}
