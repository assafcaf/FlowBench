#!/usr/bin/env node
/* global setTimeout, clearTimeout, AbortController */
/**
 * A mock ACP agent: a real process that speaks the Agent Client Protocol over stdio (JSON-RPC 2.0,
 * one JSON message per line), so the agent worker, the app and the CLI can be tested end to end
 * without a model and at no cost. It never calls a network.
 *
 * What it does on each prompt comes from a behaviour script (JSON), given by the path in
 * FB_MOCK_SCRIPT or as the first argument:
 *
 *   {
 *     "record": "/tmp/x/transcript.jsonl",        // every message it gets, one JSON per line
 *     "rules": [                                   // first rule whose `match` finds the first prompt
 *       { "match": "Write note", "turns": [ {…turn…}, {…turn…} ] },
 *       { "match": "Write note", "times": 1, … }  // serves at most this many sessions, then the next rule does
 *     ],
 *     "default": [ { "write": "outputs" } ],       // turns when no rule matches
 *     "models": ["default", "fast"]               // a model option it offers (the first is current); none when absent
 *   }
 *
 * A session's n-th prompt plays turn n (the last turn repeats), also across processes: a session
 * resumed by a new process (session/load) goes on from its last turn, as a real agent's does. A turn:
 *
 *   say        text it streams as agent_message_chunk (default "Done.")
 *   write      "outputs" = every path in the brief's "Writes:" list; or [{ "path", "text" }]
 *   text       what "outputs" writes in each file (default: a line naming the turn, then a two-item list)
 *   ask        a question: streams it, writes it to the brief's "Asking:" file when there is one, and
 *              ends the turn without writing its outputs
 *   stop       stop reason: end_turn (default), max_tokens, max_turn_requests, refusal, cancelled
 *   usage      { inputTokens, outputTokens, … } on the prompt response, plus a usage_update
 *   context    { used, size } sent as usage_update mid-turn
 *   permission a tool title: asks session/request_permission first and records the outcome
 *   delayMs    waits before answering (Stop and cancel cut it short)
 *   hang       never answers until cancelled (then stopReason "cancelled")
 *   crash      exits the process with this code in the middle of the turn
 *   error      answers the prompt with a JSON-RPC error with this message
 *   tool       emits a tool_call with this title (and its completion)
 *   run        shell commands, as the agent's Bash tool runs them: each with `bash -c` in the session's
 *              folder and the agent process's environment, in order; the first that fails ends the
 *              turn there (its words say what failed) without writing its outputs. What the agent read
 *              in its prompt is in FB_MOCK_PROMPT, as a real agent knows its job (a run id, a path)
 *              only from its prompt
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

const scriptPath = process.env.FB_MOCK_SCRIPT ?? process.argv[2];
const script = scriptPath ? JSON.parse(readFileSync(scriptPath, 'utf8')) : {};
const sessions = new Map();
const pending = new Map();
let nextId = 1;
let sessionN = 0;

/**
 * Sessions outlive the process, as a real agent's do: kept beside the record (when there is one),
 * one file per session (only the process that holds a session writes it), so agent processes that
 * run at once never write over each other's state.
 */
const sessionsDir = script.record ? `${script.record}.sessions` : undefined;
const sessionFile = (id) => join(sessionsDir, `${encodeURIComponent(id)}.json`);
const storedSession = (id) => {
  if (!sessionsDir) return {};
  try {
    const v = JSON.parse(readFileSync(sessionFile(id), 'utf8'));
    return v && typeof v.n === 'number' ? { n: v.n, first: v.first, rule: v.rule } : {};
  } catch {
    return {};
  }
};
const saveSession = (id, s) => {
  if (!sessionsDir) return;
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(sessionFile(id), JSON.stringify({ n: s.n, first: s.first, rule: s.rule }));
};
/**
 * Takes one of the `times` sessions rule `i` may serve, across processes: each use is a file made
 * with O_EXCL, so two processes that ask at once never both get the last one.
 */
const takeUse = (i, times) => {
  if (!sessionsDir) return true;
  mkdirSync(sessionsDir, { recursive: true });
  for (let k = 0; k < times; k++) {
    try {
      writeFileSync(join(sessionsDir, `rule-${i}-${k}`), '', { flag: 'wx' });
      return true;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
    }
  }
  return false;
};
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const record = (entry) => {
  if (!script.record) return;
  mkdirSync(dirname(script.record), { recursive: true });
  appendFileSync(script.record, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...entry })}\n`);
};
const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = `m${nextId++}`;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const text = (prompt) => (Array.isArray(prompt) ? prompt.map((b) => (b?.type === 'text' ? b.text : '')).join('\n') : String(prompt ?? ''));

/** Where a brief says the agent writes a question for the person ("Asking: … write your question to `path` …"), or undefined. */
export function questionPathOf(brief) {
  const line = brief.split('\n').find((l) => /^\s*Asking:/.test(l));
  return line ? /`([^`]+)`/.exec(line)?.[1] : undefined;
}

/** Paths a brief asks to be written: the code spans on the lines under "Writes:". */
export function outputsOf(brief) {
  const out = [];
  let inWrites = false;
  for (const line of brief.split('\n')) {
    if (/^\s*Writes:\s*$/.test(line)) {
      inWrites = true;
      continue;
    }
    if (inWrites && /^\S/.test(line) && !line.startsWith('-')) inWrites = false;
    if (inWrites && line.trim().startsWith('-')) {
      const spans = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
      const path = spans.reverse().find((s) => /[/.]/.test(s) && !s.startsWith('^'));
      if (path && !path.includes('*')) out.push(path);
    }
  }
  return out;
}

/**
 * The rule a new session plays: the first whose `match` finds its first prompt and whose `times`
 * (how many sessions it may serve, counted across processes) is not used up; -1 = `default`.
 */
function ruleFor(first) {
  const rules = script.rules ?? [];
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (!new RegExp(r.match, 's').test(first)) continue;
    if (r.times !== undefined && !takeUse(i, r.times)) continue;
    return i;
  }
  return -1;
}

const turnsOf = (rule) => (rule >= 0 ? script.rules[rule].turns : (script.default ?? [{ write: 'outputs' }]));

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

async function prompt(id, params) {
  const s = sessions.get(params.sessionId);
  if (!s) return send({ id, error: { code: -32602, message: `no session ${params.sessionId}` } });
  const body = text(params.prompt);
  s.n++;
  if (s.n === 1) {
    s.first = body;
    s.rule = ruleFor(body);
  }
  saveSession(params.sessionId, s);
  const turns = turnsOf(s.rule ?? -1);
  const t = turns[Math.min(s.n - 1, turns.length - 1)] ?? {};
  const ctl = new AbortController();
  s.ctl = ctl;
  record({ kind: 'prompt', sessionId: params.sessionId, n: s.n, cwd: s.cwd, prompt: body, meta: s.meta ?? null, mcpServers: s.mcpServers ?? [] });

  if (t.crash !== undefined) {
    update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working…' } });
    setTimeout(() => process.exit(t.crash), 5);
    return;
  }
  if (t.error) return send({ id, error: { code: -32603, message: t.error } });
  if (t.context) update(params.sessionId, { sessionUpdate: 'usage_update', used: t.context.used, size: t.context.size });
  if (t.tool) {
    update(params.sessionId, { sessionUpdate: 'tool_call', toolCallId: `t${s.n}`, title: t.tool, kind: 'other', status: 'in_progress' });
    update(params.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: `t${s.n}`, status: 'completed' });
  }
  if (t.permission) {
    try {
      const r = await request('session/request_permission', {
        sessionId: params.sessionId,
        toolCall: { toolCallId: `p${s.n}`, title: t.permission, kind: 'execute', status: 'pending' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      record({ kind: 'permission', sessionId: params.sessionId, outcome: r?.outcome ?? null });
    } catch (e) {
      record({ kind: 'permission', sessionId: params.sessionId, error: String(e?.message ?? e) });
    }
  }
  if (t.delayMs) await sleep(t.delayMs, ctl.signal);
  if (t.hang && !ctl.signal.aborted) await new Promise((resolve) => ctl.signal.addEventListener('abort', resolve, { once: true }));
  if (ctl.signal.aborted) {
    record({ kind: 'cancelled', sessionId: params.sessionId, n: s.n });
    return send({ id, result: { stopReason: 'cancelled' } });
  }

  // what the agent runs itself, as a real agent's Bash tool does: a failure is the agent's, said in its words
  let failed;
  for (const cmd of t.run ?? []) {
    const r = spawnSync(process.env.FB_MOCK_BASH ?? 'bash', ['-c', cmd], { cwd: s.cwd ?? process.cwd(), encoding: 'utf8', env: { ...process.env, FB_MOCK_PROMPT: body } });
    record({ kind: 'ran', sessionId: params.sessionId, cmd, code: r.status, stdout: r.stdout, stderr: r.stderr });
    if (r.status !== 0) {
      failed = `\`${cmd}\` failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim()}`;
      break;
    }
  }
  if (failed !== undefined) {
    update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: failed } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }

  const words = t.ask ?? t.say ?? 'Done.';
  update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } });
  // a question goes where the brief says, when it names a place, as a real agent following it does
  const asking = t.ask ? questionPathOf(s.first ?? '') : undefined;
  if (asking) {
    const q = isAbsolute(asking) ? asking : join(s.cwd ?? process.cwd(), asking);
    mkdirSync(dirname(q), { recursive: true });
    writeFileSync(q, `${t.ask}\n`);
    record({ kind: 'wrote', sessionId: params.sessionId, files: [asking] });
  }
  if (!t.ask) {
    const files = t.write === 'outputs' || t.write === undefined ? outputsOf(s.first).map((p) => ({ path: p, text: t.text ?? `written by the mock agent, turn ${s.n}\n- item one\n- item two\n` })) : t.write === false ? [] : t.write;
    for (const f of files) {
      const p = isAbsolute(f.path) ? f.path : join(s.cwd ?? process.cwd(), f.path);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, f.text ?? '');
    }
    if (files.length) record({ kind: 'wrote', sessionId: params.sessionId, files: files.map((f) => f.path) });
  }
  if (t.usage) update(params.sessionId, { sessionUpdate: 'usage_update', used: (t.usage.inputTokens ?? 0) + (t.usage.outputTokens ?? 0), size: 200000 });
  send({ id, result: { stopReason: t.stop ?? 'end_turn', ...(t.usage ? { usage: { totalTokens: (t.usage.inputTokens ?? 0) + (t.usage.outputTokens ?? 0), ...t.usage } } : {}) } });
}

/** The model option a session offers (`script.models`, the first current), or none; `set_config_option` records the choice. */
const modelOptions = (current) =>
  Array.isArray(script.models) && script.models.length
    ? [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current ?? script.models[0], options: script.models.map((m) => ({ value: m, name: m })) }]
    : [];

const handlers = {
  initialize: (p) => ({ protocolVersion: p?.protocolVersion ?? 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true }, mcpCapabilities: { http: true, sse: false } }, agentInfo: { name: 'flowbench-mock-agent', version: '1.0.0' }, authMethods: [] }),
  authenticate: () => ({}),
  'session/new': (p) => {
    const sessionId = `mock-${process.pid}-${++sessionN}`;
    sessions.set(sessionId, { n: 0, cwd: p?.cwd, meta: p?._meta, mcpServers: p?.mcpServers });
    record({ kind: 'session', sessionId, cwd: p?.cwd ?? null, dirs: p?.additionalDirectories ?? [], meta: p?._meta ?? null, mcpServers: p?.mcpServers ?? [] });
    return { sessionId, configOptions: modelOptions() };
  },
  'session/load': (p) => {
    // a real agent keeps its sessions on disk, so a new process resumes where the last one was
    if (!sessions.has(p.sessionId)) sessions.set(p.sessionId, { n: 0, cwd: p?.cwd, meta: p?._meta, mcpServers: p?.mcpServers, ...storedSession(p.sessionId) });
    return {};
  },
  'session/resume': (p) => handlers['session/load'](p),
  'session/set_config_option': (p) => {
    record({ kind: 'set', sessionId: p?.sessionId ?? null, configId: p?.configId ?? null, value: p?.value ?? null });
    return { configOptions: modelOptions(typeof p?.value === 'string' ? p.value : undefined) };
  },
  'session/set_mode': () => ({}),
};

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.method === undefined && m.id !== undefined) {
    const w = pending.get(m.id);
    pending.delete(m.id);
    if (w && m.error) w.reject(new Error(m.error.message));
    else if (w) w.resolve(m.result);
    return;
  }
  if (m.method === 'session/prompt') return void prompt(m.id, m.params);
  if (m.method === 'session/cancel') {
    sessions.get(m.params?.sessionId)?.ctl?.abort();
    return;
  }
  const h = handlers[m.method];
  if (m.id === undefined) return;
  if (!h) return send({ id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
  try {
    send({ id: m.id, result: h(m.params) });
  } catch (e) {
    send({ id: m.id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
});
process.stdin.on('end', () => process.exit(0));
