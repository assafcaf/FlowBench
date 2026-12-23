/** The MCP server: every tool of tools.ts registered on an McpServer (any transport). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TOOLS, callTool, type Ctx } from './tools.js';
import { RUN_TOOLS, callRunTool, createClient, type Client } from './runs.js';

export const SERVER_NAME = 'flowbench';
export const SERVER_VERSION = '0.1.0';

const INSTRUCTIONS =
  'Build and edit FlowBench workflow files (flowbench.workflow/v1). Start with describe (or new_workflow), ' +
  'add Library entries before the blocks that use them, connect blocks, then validate and compile_preview. ' +
  'Every edit returns the checks; errors are fine while building, the goal is valid: true. ' +
  'Run tools (find_workflow, list_repos, start_run, get_run, list_needs, answer_need, wait_for_run, message_run, stop/resume/restart/abandon_run) drive runs in the FlowBench app running on this machine: ' +
  'find_workflow to pick a workflow for a use case, list_repos, then start_run, then wait_for_run until it needs someone, answer_need, and wait again. The app shows the same runs. ' +
  'record_result and get_results keep and read what a published version achieved on each task, from runs here or anywhere else.';

export function createServer(ctx: Ctx = { cwd: process.cwd() }, o: { runs?: Client | false } = {}): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  for (const t of TOOLS) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: t.input,
        annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !t.readOnly && /^(remove|disconnect|new_)/.test(t.name), openWorldHint: false },
      },
      (args: Record<string, unknown>) => {
        const r = callTool(ctx, t.name, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(r, null, 2) }], ...(r.ok ? {} : { isError: true }) };
      },
    );
  }
  if (o.runs === false) return server;
  const client = o.runs ?? createClient({ cwd: ctx.cwd });
  for (const t of RUN_TOOLS) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: t.input,
        annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, idempotentHint: !!t.idempotent || t.readOnly, openWorldHint: false },
      },
      async (args: Record<string, unknown>, extra) => {
        const token = extra._meta?.progressToken;
        const progress = token === undefined ? undefined : (p: number, message: string) => void extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: p, message } }).catch(() => undefined);
        const r = await callRunTool(client, { cwd: ctx.cwd }, t.name, args, { signal: extra.signal, ...(progress ? { progress } : {}) });
        return { content: [{ type: 'text' as const, text: JSON.stringify(r, null, 2) }], ...(r.ok ? {} : { isError: true }) };
      },
    );
  }
  return server;
}
