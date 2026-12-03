// A real ACP agent process for the Assistant's process test: it answers over stdio and says where
// it runs and what it was told, then ends its turn.
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk';

const app = agent({ name: 'fixture' })
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }))
  .onRequest(methods.agent.session.new, () => ({ sessionId: 'p1' }))
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const said = params.prompt.map((b) => (b.type === 'text' ? b.text : '')).join(' | ');
    await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Fixture heard: ${said}` } } });
    return { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } };
  });
app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
