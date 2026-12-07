#!/usr/bin/env node
/**
 * A mock MCP tool server for tests (P7-3): it answers `initialize` and `tools/list` with one tool,
 * and nothing else is needed of it. Not a real server: it speaks just enough of the protocol for
 * a client to connect and list tools.
 *
 *   node mock-server.mjs                          stdio (newline-delimited JSON-RPC)
 *   node mock-server.mjs --exit                   stdio, exits at once with code 3
 *   node mock-server.mjs --http <port> [--token T] Streamable HTTP on 127.0.0.1:<port>/mcp; with a
 *                                                 token, a request without "Authorization: Bearer T"
 *                                                 is answered 401. Prints "listening <port>" once up.
 */
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';

const TOOLS = [{ name: 'find_ticket', description: 'Finds a ticket.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }];

/** The answer to one JSON-RPC message; undefined for a notification. */
function answer(m) {
  if (m.id === undefined) return undefined;
  if (m.method === 'initialize') return { jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mock-tools', version: '0.1.0' } } };
  if (m.method === 'tools/list') return { jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } };
  if (m.method === 'ping') return { jsonrpc: '2.0', id: m.id, result: {} };
  return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no method ${String(m.method)}` } };
}

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args.includes('--exit')) process.exit(3);

const port = flag('--http');
if (port === undefined) {
  const lines = createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    if (line.trim() === '') return;
    const a = answer(JSON.parse(line));
    if (a !== undefined) process.stdout.write(`${JSON.stringify(a)}\n`);
  });
} else {
  const token = flag('--token');
  const server = createServer((req, res) => {
    if (token !== undefined && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (req.method !== 'POST') {
      // no server-sent stream and no session to end: the client goes on without them
      res.writeHead(405).end();
      return;
    }
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const a = answer(JSON.parse(body));
      if (a === undefined) res.writeHead(202).end();
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(a));
    });
  });
  server.listen(Number(port), '127.0.0.1', () => {
    const address = server.address();
    process.stdout.write(`listening ${typeof address === 'object' && address !== null ? String(address.port) : port}\n`);
  });
}
