/**
 * The composition root of the draft tools (docs/workflow-tools-spec.md WT14, ADR-0030): the real
 * tools, the machine, and stdio, handed to `startTools`. Wiring only: every rule it relies on is
 * proven in `@flowbench/workflow-tools`.
 *
 * stdout carries the MCP protocol alone; log lines go to stderr as JSON. Exit codes: 78
 * (`EX_CONFIG`) when the runtime or the configuration is not valid, named by variable; 70
 * (`EX_SOFTWARE`) when the server could not start; 0 when the client closes stdin.
 *
 *   FLOWBENCH_TOOLS_GATEWAY_URL=… FLOWBENCH_TOOLS_GRANT_FILE=… tsx packages/mcp/src/draft-main.ts --project <id> [--read-only]
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { startTools } from '@flowbench/workflow-tools';
import { DRAFT_TOOLSET } from './draft-tools.js';

const EX_CONFIG = 78;
const EX_SOFTWARE = 70;

function log(level: 'info' | 'error', what: string): void {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level, what })}\n`);
}

async function main(): Promise<void> {
  const started = await startTools(DRAFT_TOOLSET, { env: process.env, argv: process.argv.slice(2), nodeVersion: process.versions.node, platform: process.platform }, new StdioServerTransport());
  if (!started.ok) {
    log('error', started.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  log('info', `serving the draft of ${started.value.project}${started.value.readOnly ? ', read-only' : ''}`);
}

main().catch((e: unknown) => {
  log('error', `The workflow tools could not start: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = EX_SOFTWARE;
});
