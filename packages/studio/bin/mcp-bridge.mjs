#!/usr/bin/env node
// stdio ↔ Streamable HTTP relay for the flowbench MCP tools, for agents that only start stdio
// MCP servers. Usage: node mcp-bridge.mjs <url>. Each JSON-RPC line on stdin is POSTed to the
// URL; each JSON-RPC message in the answer (plain JSON or SSE) is written to stdout as a line.
/* global fetch */
import { createInterface } from 'node:readline';

const url = process.argv[2];
if (!url) {
  process.stderr.write('usage: mcp-bridge.mjs <url>\n');
  process.exit(2);
}

const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
let chain = Promise.resolve();

async function relay(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(msg),
    });
    const text = await r.text();
    if (!text.trim()) return;
    if ((r.headers.get('content-type') ?? '').includes('text/event-stream')) {
      for (const block of text.split(/\r?\n\r?\n/)) {
        const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
        if (data) out(JSON.parse(data));
      }
    } else {
      const v = JSON.parse(text);
      for (const m of Array.isArray(v) ? v : [v]) out(m);
    }
  } catch (e) {
    if (msg && msg.id !== undefined) out({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `flowbench bridge: ${e.message}` } });
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  chain = chain.then(() => relay(line));
});
