// A real ACP agent process for the runner's process tests: it answers over stdio, says what its
// environment and arguments were, and ends as its first argument says ("ok", "crash", "loud" (more stderr than a turn keeps) or "quiet":
// it says on stderr why it did nothing, as Pi does with no credits, and ends its turn as a success).
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk';

const how = process.argv[2] ?? 'ok';
const app = agent({ name: 'fixture' })
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }))
  .onRequest(methods.agent.session.new, () => ({ sessionId: 'p1' }))
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    if (how === 'quiet') {
      process.stderr.write('banner line\nYou have no credits remaining.\n');
      return { stopReason: 'end_turn' };
    }
    if (how === 'loud') {
      // more than a turn keeps, with a secret where the kept end starts: the runner keeps 8 192
      // characters, so the cut falls 12 characters in, inside "s3cr3t-value"
      process.stderr.write(`token s3cr3t-value\n${`${'x'.repeat(99)}\n`.repeat(81)}${'x'.repeat(84)}\n`);
      return { stopReason: 'end_turn' };
    }
    if (how === 'crash') {
      process.stderr.write('something broke\nout of memory\n');
      process.exit(3);
    }
    await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `I am ${process.env.WHO} in ${process.cwd()}` } } });
    return { stopReason: 'end_turn' };
  });
app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
