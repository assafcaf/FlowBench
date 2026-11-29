/** The MCP server: every tool of tools.ts registered on an McpServer (any transport). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TOOLS, callTool, type Ctx } from './tools.js';

export const SERVER_NAME = 'flowbench';
export const SERVER_VERSION = '0.1.0';

const INSTRUCTIONS =
  'Build and edit FlowBench workflow files (flowbench.workflow/v1). Start with describe (or new_workflow), ' +
  'add Library entries before the blocks that use them, connect blocks, then validate and compile_preview. ' +
  'Every edit returns the checks; errors are fine while building, the goal is valid: true.';

export function createServer(ctx: Ctx = { cwd: process.cwd() }): McpServer {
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
  return server;
}
