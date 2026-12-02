// An ACP agent process for the engine's process test, written against the wire format itself
// (newline-delimited JSON-RPC 2.0), no SDK: for agent `a-<step>` it writes `<step>.md` where it
// works, says so, and ends its turn.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const step = (process.argv[2] ?? 'a-x').replace(/^a-/, '');
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return; // a notification (cancel): nothing to answer
  switch (m.method) {
    case 'initialize':
      return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    case 'session/new':
      return send({ id: m.id, result: { sessionId: 'p1' } });
    case 'session/prompt':
      writeFileSync(`${step}.md`, `${step}\n`);
      send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Wrote ${step}.md.` } } } });
      return send({ id: m.id, result: { stopReason: 'end_turn' } });
    default:
      return send({ id: m.id, error: { code: -32601, message: `No method ${m.method}` } });
  }
});
