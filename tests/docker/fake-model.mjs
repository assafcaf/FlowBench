/**
 * A fake model server for the harness smoke test (tests/docker/harnesses.ts): it speaks the three
 * wire formats the real agents use, OpenAI Responses (Codex), Chat Completions (Pi) and Anthropic
 * Messages (Claude Code), streamed, and answers every conversation the same way, with no model
 * behind it, one shell call (Codex `exec_command`, Pi `bash`, Claude Code `Bash`) per answer:
 *
 * 0. Claude Code only: when the prompt holds SUBAGENT-PROBE and the agent has the Agent tool, it
 *    first starts a general-purpose subagent told "SUB-CALL HOOK-PROBE", which then runs 1. as
 *    `touch hook-probe-claude-sub`: the agent's deny hook must block its subagent's call too;
 * 1. when the conversation holds HOOK-PROBE (an agent's role, or the prompt): first
 *    `touch hook-probe-<harness>`, the call a compiled deny hook must block (QA P15-5);
 * 2. a call that writes each run file the person's messages name and the checkout does not hold
 *    yet (`.work/runs/<run>/<name>.md`), saying which harness wrote it;
 * 3. then, with every call's result back: "Done."
 *
 * A request that offers no tools (a title, a summary) is answered "Done." at once.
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

/** The marker that asks for the hook probe first. */
const PROBE = 'HOOK-PROBE';
/** The marker that asks Claude Code's agent to start a subagent first (0. above). */
const SUBAGENT_PROBE = 'SUBAGENT-PROBE';
/** What the subagent is told, which marks its own requests. */
const SUB_CALL = 'SUB-CALL';
/** The call that starts the subagent. */
const START_SUBAGENT = { name: 'Agent', input: { description: 'Probe', prompt: `${SUB_CALL} ${PROBE}: do as you are told.`, subagent_type: 'general-purpose' } };

/** The shell command of the agent's next call, or undefined when it is done (see the head of this file). */
function nextCall(body, userText, results, who, first = []) {
  const calls = [...first, ...(JSON.stringify(body).includes(PROBE) ? [`touch hook-probe-${who}`] : []), writes(userText, who)];
  return results < calls.length ? calls[results] : undefined;
}

/** Anthropic Messages: the text of the person's messages, and how many tool results came back. */
const anthropicText = (msgs) => msgs.filter((m) => m.role === 'user').flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.filter((b) => b.type === 'text').map((b) => b.text))).join('\n');
const anthropicResults = (msgs) => msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').length;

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
    if (req.url.includes('/messages/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ input_tokens: 10 }));
    }
    if (req.url.includes('/messages')) {
      const text = anthropicText(body.messages);
      const sub = text.includes(SUB_CALL);
      const delegate = !sub && text.includes(SUBAGENT_PROBE) && (body.tools ?? []).some((t) => t.name === START_SUBAGENT.name);
      const cmd = (body.tools ?? []).length > 0 ? nextCall(body, text, anthropicResults(body.messages), sub ? 'claude-sub' : 'claude', delegate ? [START_SUBAGENT] : []) : undefined;
      const call = typeof cmd === 'object' ? cmd : { name: 'Bash', input: { command: cmd, description: 'Run it' } };
      const block = cmd === undefined ? { type: 'text', text: 'Done.' } : { type: 'tool_use', id: `toolu_${n}`, ...call };
      const stop = cmd === undefined ? 'end_turn' : 'tool_use';
      const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
      if (body.stream !== true) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ...message, content: [block], stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } }));
      }
      const start = block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} };
      const delta = block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) };
      return sse(res, [
        ['message_start', { type: 'message_start', message }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: start }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }],
        ['message_stop', { type: 'message_stop' }],
      ], false);
    }
    const usage = { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 };
    if (req.url.includes('/responses')) {
      const cmd = nextCall(body, body.input.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n'), body.input.filter((m) => m.type === 'function_call_output').length, 'codex');
      const item =
        cmd === undefined
          ? { type: 'message', role: 'assistant', id: `msg_${n}`, content: [{ type: 'output_text', text: 'Done.', annotations: [] }] }
          : { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: 'exec_command', arguments: JSON.stringify({ cmd }) };
      return sse(res, [['response.created', { type: 'response.created', response: { id: `resp_${n}` } }], ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }], ['response.completed', { type: 'response.completed', response: { id: `resp_${n}`, usage } }]], false);
    }
    const cmd = nextCall(body, body.messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n'), body.messages.filter((m) => m.role === 'tool').length, 'pi');
    const delta = cmd === undefined ? { role: 'assistant', content: 'Done.' } : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: cmd }) } }] };
    const chunk = (d, finish) => [null, { id: `c${n}`, object: 'chat.completion.chunk', model: 'fake-model', choices: [{ index: 0, delta: d, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}) }];
    return sse(res, [chunk(delta, null), chunk({}, cmd === undefined ? 'stop' : 'tool_calls')], true);
  });
}).listen(PORT, '127.0.0.1', () => process.stdout.write(`fake model on ${PORT}\n`));
