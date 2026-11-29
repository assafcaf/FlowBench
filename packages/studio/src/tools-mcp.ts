/**
 * The flowbench tools for any agent: an MCP server per turn, bound to the open workflow (an
 * in-memory DocStore), served over Streamable HTTP by the local server at
 * `/__flowbench/claude/mcp/<token>`. Agents that only speak stdio MCP start `mcp-bridge.mjs`,
 * which relays to the same URL. The token is random per turn and dies with it.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { TOOLS, callTool, type DocStore } from '@flowbench/mcp';
import type { StudioEvent } from './events.js';

/** Tools that need files on disk, which the panel's open workflow is not. */
const DISK_ONLY = new Set(['diff']);
export const MCP_NAME = 'flowbench';

export interface ToolBinding {
  store: DocStore;
  emit: (e: StudioEvent) => void;
  cwd: string;
  /** False until the person presses Edit: tools that change the workflow refuse. */
  canEdit: boolean;
  /** Locked, an edit tool asks the person to open edit mode; true = opened, the call goes on. */
  askEdit?: () => Promise<boolean>;
}

/** What an edit tool answers while the workflow is read-only. */
export const READ_ONLY = 'The workflow stays read-only: the person chose not to open edit mode. Do not retry. Tell them what you would change; they can ask again whenever they want it made.';

const live = new Map<string, ToolBinding>();
let calls = 0;

/** Make the tools reachable for one turn; returns the token and a function that ends it. */
export function bindTools(b: ToolBinding): { token: string; release: () => void } {
  const token = randomBytes(18).toString('base64url');
  live.set(token, b);
  return { token, release: () => live.delete(token) };
}

/** One question per turn, however many edit calls arrive at once. */
const asked = new WeakMap<ToolBinding, Promise<boolean>>();
function askOnce(b: ToolBinding): Promise<boolean> {
  let p = asked.get(b);
  if (!p) asked.set(b, (p = b.askEdit!()));
  return p;
}

export function buildServer(b: ToolBinding): McpServer {
  const server = new McpServer(
    { name: MCP_NAME, version: '0.1.0' },
    { instructions: `The open workflow is the file "workflow.json": pass file "workflow.json" to every tool. ${b.canEdit ? "Every edit appears on the person's canvas at once, in a draft they apply with Update." : 'It is locked now: when a change is needed, just call the edit tool; the person is asked to open edit mode, and the call goes on if they do.'}` },
  );
  for (const t of TOOLS.filter((x) => !DISK_ONLY.has(x.name))) {
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.input, annotations: { title: t.title, readOnlyHint: t.readOnly, openWorldHint: false } },
      async (args: Record<string, unknown>) => {
        if (!t.readOnly && !b.canEdit && b.askEdit) b.canEdit = await askOnce(b);
        const r = !t.readOnly && !b.canEdit ? { ok: false, error: READ_ONLY } : callTool({ cwd: b.cwd, store: b.store }, t.name, args);
        b.emit({
          type: 'tool',
          id: `f${++calls}`,
          name: t.name,
          ok: r.ok,
          ...(typeof r.did === 'string' ? { did: r.did } : {}),
          ...(typeof r.error === 'string' ? { error: r.error } : {}),
          ...(typeof r.errors === 'number' ? { errors: r.errors } : {}),
          ...(typeof r.warnings === 'number' ? { warnings: r.warnings } : {}),
          ...(typeof r.valid === 'boolean' ? { valid: r.valid } : {}),
        });
        return { content: [{ type: 'text' as const, text: JSON.stringify(r, null, 2) }], ...(r.ok ? {} : { isError: true }) };
      },
    );
  }
  return server;
}

/** Serve `/mcp/<token>` (stateless: a fresh server and transport per request). */
export async function serveMcp(token: string, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
  const b = live.get(token);
  if (!b) {
    res.statusCode = 404;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'This tool session has ended.' }, id: null }));
    return;
  }
  const server = buildServer(b);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
