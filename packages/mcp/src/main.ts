/** Entry point of dist/server.js (the `flowbench-mcp` bin): the server on stdio. */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

const server = createServer({ cwd: process.cwd() });
await server.connect(new StdioServerTransport());
