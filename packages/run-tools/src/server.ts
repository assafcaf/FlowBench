/**
 * The MCP server of the run talk's tools: each tool registered with its own input schema and
 * read-only hint, answered as JSON text (`isError` when the answer is a refusal); and
 * `startRunTools`, which proves the runtime and the configuration, then connects the server to
 * the transport its composition root gives it (stdio in `src/main.ts`).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkRuntime, type Result } from '@flowbench/contracts';
import { grantFromFile } from '@flowbench/workflow-tools';
import { runToolsConfig, withArgs } from './config.js';
import { gatewayRuns } from './gateway.js';
import { OUTSIDE, TOOLS, runTool, type ToolOptions } from './tools.js';

export const SERVER_NAME = 'flowbench-run';
export const SERVER_VERSION = '0.1.0';

/** What the server tells the agent about itself (the run-ask profile's instructions say the rest). */
export const INSTRUCTIONS = `These tools pace the run this talk is about, as the person: read run_pace, then set or undo a control the moment the person asks; it is in force at once. ${OUTSIDE} Nothing you send reaches the run's agents.`;

export function buildServer(o: ToolOptions): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  for (const t of TOOLS) {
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

/** What a composition root hands `startRunTools`: the machine, read once. */
export interface Machine {
  env: Readonly<Record<string, string | undefined>>;
  argv: readonly string[];
  nodeVersion: string;
  platform: string;
}

export interface Started {
  run: string;
  close: () => Promise<void>;
}

/** Prove the runtime and the configuration, then serve the tools on `transport`. Any problem is named by variable, never by value. */
export async function startRunTools(machine: Machine, transport: Transport): Promise<Result<Started>> {
  const runtime = checkRuntime(machine.nodeVersion);
  if (!runtime.ok) return runtime;
  const env = withArgs(machine.env, machine.argv);
  if (!env.ok) return env;
  const c = runToolsConfig(env.value);
  if (!c.ok) return c;
  const cfg = c.value;
  const runs = gatewayRuns({ url: cfg.gatewayUrl, run: cfg.run, grant: grantFromFile(cfg.grantFile, machine.platform !== 'win32'), timeoutMs: cfg.timeoutMs });
  const server = buildServer({ runs });
  await server.connect(transport);
  return { ok: true, value: { run: cfg.run, close: () => server.close() } };
}
