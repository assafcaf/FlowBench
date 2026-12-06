/**
 * Whether a tool server can serve (PC QA P7-3): connected to as an MCP client, exactly as an agent
 * would be given it (the filled ACP `McpServer`), asked `initialize` and `tools/list`, and nothing
 * else: no tool is called and no model either. A server that answers HTTP 401 or 403 needs a
 * sign-in; one that cannot be reached, exits, or does not answer in time is unreachable. Checks are
 * kept for a while and shared while they run (`ToolChecks`); a result older than the window counts
 * as not known, so a server is checked again before a step that needs it. See docs/assumptions.md AC23.
 */
import { createHash } from 'node:crypto';
import type { McpServer } from '@agentclientprotocol/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { ToolServerState } from '@flowbench/contracts';

/** A tool server as an agent is given it (ACP `McpServer`, values filled): what a check connects to. */
export type ToolServerSpec = McpServer;

/** How long one check may take: start or reach the server, `initialize`, `tools/list`. */
export const TOOL_CHECK_DEADLINE_MS = 10_000;
/** How long a check is kept: an older one is made again before a step that needs the server. */
export const TOOL_CHECK_KEEP_MS = 10 * 60_000;

/** What one check found. */
export interface ToolCheck {
  /** `unchecked`: a server FlowBench has no client for (SSE, deprecated by MCP), so it is given as it is. */
  state: ToolServerState;
  /** How many tools it lists, when it answered. */
  tools?: number;
  /** Why it cannot serve, in people's words. */
  reason?: string;
  /** When it was checked (ms since the epoch). */
  at: number;
}

/** Connects to a server and lists its tools; never throws. `env` is the environment a stdio server starts with besides its own. */
export type CheckServer = (spec: McpServer, o: { cwd: string; env: Readonly<Record<string, string>>; deadlineMs: number }) => Promise<Omit<ToolCheck, 'at'>>;

/** `CheckServer` with the MCP SDK's own client transports. */
export const checkServer: CheckServer = async (spec, o) => {
  if ('type' in spec && spec.type === 'sse') return { state: 'unchecked', reason: 'this server\'s transport can\'t be checked (SSE, which MCP replaced with Streamable HTTP); it is given to the step as it is' };
  let transport: Transport | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    transport = transportOf(spec, o);
    const t = transport;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`it did not answer within ${o.deadlineMs < 1000 ? `${String(o.deadlineMs)} ms` : `${String(Math.round(o.deadlineMs / 1000))} s`}`));
      }, o.deadlineMs);
    });
    const client = new Client({ name: 'flowbench-engine', version: '0.1.0' });
    await Promise.race([client.connect(t), late]);
    const listed = await Promise.race([client.listTools(), late]);
    return { state: 'reachable', tools: listed.tools.length };
  } catch (e) {
    const code = e instanceof StreamableHTTPError ? e.code : undefined;
    if (code === 401 || code === 403) return { state: 'needs-sign-in', reason: `it answers HTTP ${String(code)} without a sign-in it takes` };
    return { state: 'unreachable', reason: e instanceof Error ? e.message : String(e) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await transport?.close().catch(() => undefined);
  }
};

function transportOf(spec: McpServer, o: { cwd: string; env: Readonly<Record<string, string>> }): Transport {
  if ('type' in spec && spec.type === 'http') return new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: Object.fromEntries(spec.headers.map((h) => [h.name, h.value])) } });
  if ('command' in spec) return new StdioClientTransport({ command: spec.command, args: spec.args, cwd: o.cwd, env: { ...o.env, ...Object.fromEntries(spec.env.map((v) => [v.name, v.value])) }, stderr: 'ignore' });
  throw new Error('it is reached by a transport FlowBench cannot check');
}

/** The key a check is kept under: the server exactly as it is given (values included, hashed, never kept). */
export function checkKey(spec: McpServer): string {
  return createHash('sha256').update(JSON.stringify(spec)).digest('hex');
}

/** Checks kept per server as given, shared while they run. */
export class ToolChecks {
  private readonly kept = new Map<string, ToolCheck>();
  private readonly running = new Map<string, Promise<ToolCheck>>();

  constructor(private readonly o: { check: CheckServer; now: () => number; cwd: string; env: Readonly<Record<string, string>>; deadlineMs?: number; keepMs?: number }) {}

  /** The kept check, when there is one younger than the window. */
  keptFor(spec: McpServer): ToolCheck | undefined {
    const k = this.kept.get(checkKey(spec));
    return k !== undefined && this.o.now() - k.at <= (this.o.keepMs ?? TOOL_CHECK_KEEP_MS) ? k : undefined;
  }

  /** A check young enough, else one made now (`fresh`: always now). */
  async check(spec: McpServer, fresh = false): Promise<ToolCheck> {
    const key = checkKey(spec);
    const young = fresh ? undefined : this.keptFor(spec);
    if (young !== undefined) return young;
    const running = this.running.get(key);
    if (running !== undefined) return running;
    const p = this.o
      .check(spec, { cwd: this.o.cwd, env: this.o.env, deadlineMs: this.o.deadlineMs ?? TOOL_CHECK_DEADLINE_MS })
      .then((r): ToolCheck => {
        const c = { ...r, at: this.o.now() };
        this.kept.set(key, c);
        return c;
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }
}

/** A step's failure before its turn, naming the server and why (P7-3). */
export function unusable(server: string, c: ToolCheck & { state: 'needs-sign-in' | 'unreachable' }): Error {
  return new Error(`The tool server "${server}" isn't usable: ${c.state === 'needs-sign-in' ? 'it needs a sign-in' : 'it cannot be reached'} (${c.reason ?? 'no reason given'}). ${c.state === 'needs-sign-in' ? "Set its token in Settings › Runs (a server that signs in another way, such as OAuth, can't be used by runs yet)" : 'Check that it runs and its address'}, then Retry.`);
}
