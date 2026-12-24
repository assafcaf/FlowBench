/**
 * The MCP server (docs/workflow-tools-spec.md WT1, WT14): every draft tool, registered with its
 * own input schema and read-only hint, answered by the tool loop as JSON text (`isError` when the
 * answer is a refusal); and `startTools`, which proves the runtime and the configuration and
 * connects the server to the transport its composition root gives it (stdio in
 * `packages/mcp/src/draft-main.ts`).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkRuntime, type Result } from '@flowbench/contracts';
import { toolsConfig, withArgs } from './config.js';
import { gatewayDrafts, grantFromFile } from './gateway.js';
import { modeFromFile } from './mode.js';
import { DRAFT_FILE, draftTools, runTool, type ToolLoopOptions } from './tools.js';
import type { ToolSet } from './toolset.js';

export const SERVER_NAME = 'flowbench';
export const SERVER_VERSION = '0.1.0';

export function instructions(readOnly: boolean): string {
  const file = `The project's shared draft is the file "${DRAFT_FILE}": pass file "${DRAFT_FILE}" to every tool.`;
  return readOnly
    ? `${file} This conversation can only read it: edit tools refuse. Tell the person what you would change.`
    : `${file} Each edit is saved to the draft at once, where everyone on the project sees it. If a tool answers that the draft changed since you read it, run describe again before editing. Keep every part describe lists as protected as it is.`;
}

export function buildServer(o: ToolLoopOptions): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: instructions(o.readOnly) });
  for (const t of draftTools(o.tools)) {
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.input, annotations: { title: t.title, readOnlyHint: t.readOnly, openWorldHint: false } },
      async (args: Record<string, unknown>) => {
        const r = await runTool(o, t.name, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(r, null, 2) }], ...(r.ok ? {} : { isError: true }) };
      },
    );
  }
  return server;
}

/** What a composition root hands `startTools`: the machine, read once. */
export interface Machine {
  env: Readonly<Record<string, string | undefined>>;
  argv: readonly string[];
  nodeVersion: string;
  platform: string;
}

/** A started server: what it serves, and how to stop it. */
export interface Started {
  project: string;
  readOnly: boolean;
  close: () => Promise<void>;
}

/**
 * WT14: prove the runtime and the configuration, then serve the tools on `transport`. Any problem
 * is `invalid`, named by variable and never by value, before anything connects.
 */
export async function startTools(tools: ToolSet, machine: Machine, transport: Transport): Promise<Result<Started>> {
  const runtime = checkRuntime(machine.nodeVersion);
  if (!runtime.ok) return runtime;
  const env = withArgs(machine.env, machine.argv);
  if (!env.ok) return env;
  const c = toolsConfig(env.value);
  if (!c.ok) return c;
  const cfg = c.value;
  const drafts = gatewayDrafts({ url: cfg.gatewayUrl, grant: grantFromFile(cfg.grantFile, machine.platform !== 'win32'), timeoutMs: cfg.timeoutMs, ...(cfg.proposal !== undefined ? { proposal: cfg.proposal } : {}) });
  const server = buildServer({ tools, drafts, project: cfg.project, readOnly: cfg.readOnly, ...(cfg.modeFile !== undefined ? { editing: modeFromFile(cfg.modeFile) } : {}) });
  await server.connect(transport);
  return { ok: true, value: { project: cfg.project, readOnly: cfg.readOnly, close: () => server.close() } };
}
