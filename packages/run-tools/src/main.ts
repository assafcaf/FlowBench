/**
 * The composition root of the run talk's tools (ADR-0060): stdio, handed to `startRunTools`.
 * Wiring only: every rule it relies on is proven in this package's tests.
 *
 * stdout carries the MCP protocol alone; log lines go to stderr as JSON. Exit codes: 78
 * (`EX_CONFIG`) when the runtime or the configuration is not valid, named by variable; 70
 * (`EX_SOFTWARE`) when the server could not start; 0 when the client closes stdin.
 *
 *   FLOWBENCH_TOOLS_GATEWAY_URL=… tsx packages/run-tools/src/main.ts --run <ref> --grant-file <path>
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { startRunTools } from './server.js';

const EX_CONFIG = 78;
const EX_SOFTWARE = 70;

function log(level: 'info' | 'error', what: string): void {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level, what })}\n`);
}

async function main(): Promise<void> {
  const started = await startRunTools({ env: process.env, argv: process.argv.slice(2), nodeVersion: process.versions.node, platform: process.platform }, new StdioServerTransport());
  if (!started.ok) {
    log('error', started.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  log('info', `pacing run ${started.value.run}`);
}

main().catch((e: unknown) => {
  log('error', `The run tools could not start: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = EX_SOFTWARE;
});
