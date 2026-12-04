/**
 * A fake model server for the harness smoke test (tests/docker/harnesses.ts): it speaks the two
 * wire formats the real agents use, OpenAI Responses (Codex) and Chat Completions (Pi), streamed,
 * and answers every conversation the same way, with no model behind it:
 *
 * 1. a request whose last message is the person's (the step's brief): a call of the shell tool
 *    (Codex `exec_command`, Pi `bash`) that writes each run file the brief names and the checkout
 *    does not hold yet (`.work/runs/<run>/<name>.md`), saying which harness wrote it;
 * 2. a request that ends with that tool's result: "Done."
 *
 * Every request body is appended to FAKE_LOG as one JSON line, so the test can read what each
 * agent was told (its role, its tools). Listens on 127.0.0.1:FAKE_PORT (default 18080).
 */
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const LOG = process.env.FAKE_LOG ?? '/tmp/fake-model.log';
const PORT = Number(process.env.FAKE_PORT ?? '18080');
const RUN_FILE = /\.work\/runs\/[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+\.md/g;

/** The shell command that writes every run file `text` names that is not there yet. */
function writes(text, who) {
  const paths = [...new Set(text.match(RUN_FILE) ?? [])];
  const one = (p) => `[ -e '${p}' ] || { mkdir -p "$(dirname '${p}')" && printf '%s\\n' 'Written by ${who}.' > '${p}'; }`;
  return paths.length ? paths.map(one).join('; ') : 'true';
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text ?? '').join('') : '');

function sse(res, events, done) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [ev, d] of events) res.write(`${ev ? `event: ${ev}\n` : ''}data: ${JSON.stringify(d)}\n\n`);
  if (done) res.write('data: [DONE]\n\n');
  res.end();
}

let n = 0;
createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    appendFileSync(LOG, `${JSON.stringify({ url: req.url, body })}\n`);
    n += 1;
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model', object: 'model' }], models: [] }));
    }
    const usage = { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 };
    if (req.url.includes('/responses')) {
      const last = body.input.at(-1);
      const item =
        last.type === 'function_call_output'
          ? { type: 'message', role: 'assistant', id: `msg_${n}`, content: [{ type: 'output_text', text: 'Done.', annotations: [] }] }
          : { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: 'exec_command', arguments: JSON.stringify({ cmd: writes(body.input.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n'), 'codex') }) };
      return sse(res, [['response.created', { type: 'response.created', response: { id: `resp_${n}` } }], ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }], ['response.completed', { type: 'response.completed', response: { id: `resp_${n}`, usage } }]], false);
    }
    const last = body.messages.at(-1);
    const delta =
      last.role === 'tool'
        ? { role: 'assistant', content: 'Done.' }
        : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: writes(body.messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n'), 'pi') }) } }] };
    const chunk = (d, finish) => [null, { id: `c${n}`, object: 'chat.completion.chunk', model: 'fake-model', choices: [{ index: 0, delta: d, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}) }];
    return sse(res, [chunk(delta, null), chunk({}, last.role === 'tool' ? 'stop' : 'tool_calls')], true);
  });
}).listen(PORT, '127.0.0.1', () => process.stdout.write(`fake model on ${PORT}\n`));
