import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASSISTANT_CONTRACT, ASSISTANT_LIMITS, CONTRACT_HEADER, GRANT_HEADER, IDEMPOTENCY_HEADER, PERSON_HEADER, REASONS, UPDATE_PENDING, type Probe } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssistantConfig } from '../src/config.js';
import { startAssistant, type RunningAssistant } from '../src/server.js';
import { Checks, Driven, MemoryFiles, PROFILES, T0, Timers, report, reported } from './support.js';

const TOKEN = 'the-assistant-service-token-0123456789';
const open: RunningAssistant[] = [];
afterEach(async () => {
  for (const a of open.splice(0)) await a.close();
});

interface Up {
  a: RunningAssistant;
  runner: Driven;
  files: MemoryFiles;
  timers: Timers;
  ready: { probe: Probe };
  checks: Checks;
  call: (method: string, path: string, o?: { body?: unknown; key?: string; person?: string | null; headers?: Record<string, string>; token?: string; raw?: string }) => Promise<{ status: number; json: unknown }>;
}

async function up(dataDir = mkdtempSync(join(tmpdir(), 'fb-as-http-')), heartbeatMs?: number, pending?: () => string | undefined): Promise<Up> {
  const runner = new Driven();
  const files = new MemoryFiles();
  const timers = new Timers();
  const ready = { probe: { name: 'runner', ok: true } as Probe };
  const checks = new Checks();
  let n = 0;
  const cfg: AssistantConfig = {
    dataDir,
    host: '127.0.0.1',
    port: 0,
    tokenFile: '/unused',
    agent: { command: 'agent', args: [], env: {} },
    servers: { workflow: { type: 'stdio', command: 'wf', args: ['{param:ref}'], env: {} } },
    profiles: PROFILES,
    maxTurns: 4,
    turnDeadlineMs: 3_600_000,
    questionDeadlineMs: 1_800_000,
    shutdownMs: 1000,
  };
  const a = await startAssistant(cfg, { token: TOKEN, runner: runner.run, check: checks.check, runnerReady: () => Promise.resolve(ready.probe), now: () => T0, id: () => `id${String(++n)}`, after: timers.after, report, files, ...(heartbeatMs !== undefined ? { heartbeatMs } : {}), ...(pending !== undefined ? { pending } : {}) });
  open.push(a);
  const call: Up['call'] = async (method, path, o = {}) => {
    const headers: Record<string, string> = { authorization: `Bearer ${o.token ?? TOKEN}`, [CONTRACT_HEADER]: ASSISTANT_CONTRACT, 'content-type': 'application/json', ...o.headers };
    if (o.person !== null) headers[PERSON_HEADER] = o.person ?? 'assaf';
    if (o.key !== undefined) headers[IDEMPOTENCY_HEADER] = o.key;
    const r = await fetch(`${a.url}${path}`, { method, headers, ...(o.raw !== undefined ? { body: o.raw } : o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) });
    const text = await r.text();
    return { status: r.status, json: text === '' ? undefined : (JSON.parse(text) as unknown) };
  };
  return { a, runner, files, timers, ready, checks, call };
}

/** Frames of an SSE stream, read until `until` holds of what was read. */
async function frames(url: string, headers: Record<string, string>, until: (f: Array<{ event: string; id?: string; data: unknown }>) => boolean): Promise<Array<{ event: string; id?: string; data: unknown }>> {
  const ctl = new AbortController();
  const r = await fetch(url, { headers, signal: ctl.signal });
  expect(r.status).toBe(200);
  const body = r.body;
  if (body === null) throw new Error('no body');
  const out: Array<{ event: string; id?: string; data: unknown }> = [];
  let buf = '';
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    const parts = buf.split('\n\n');
    buf = parts.pop() ?? '';
    for (const p of parts) {
      const lines = p.split('\n').filter((l) => !l.startsWith(':'));
      if (lines.length === 0) continue;
      const get = (k: string): string | undefined => lines.find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
      const id = get('id');
      out.push({ event: get('event') ?? '', ...(id !== undefined ? { id } : {}), data: JSON.parse(get('data') ?? 'null') as unknown });
    }
    if (until(out)) break;
  }
  ctl.abort();
  return out;
}

const hdr = (o: Record<string, string> = {}) => ({ authorization: `Bearer ${TOKEN}`, [CONTRACT_HEADER]: ASSISTANT_CONTRACT, [PERSON_HEADER]: 'assaf', ...o });
const idOf = (j: unknown): string => {
  const v = (j as { id?: unknown }).id;
  if (typeof v !== 'string') throw new Error('no id');
  return v;
};

describe('the Assistant over HTTP', () => {
  it('answers its probes with no token, and reports a runner that is not there', async () => {
    const u = await up();
    expect(await fetch(`${u.a.url}/livez`).then((r) => r.status)).toBe(200);
    const ready = await fetch(`${u.a.url}/readyz`);
    // ADR-0055: every answer names the contract it is in
    expect(ready.headers.get('flowbench-contract')).toBe(ASSISTANT_CONTRACT);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({ service: 'assistant', ready: true, checks: [{ name: 'store', ok: true }, { name: 'runner', ok: true }] });
    u.ready.probe = { name: 'runner', ok: false, reason: 'not installed' };
    expect(await fetch(`${u.a.url}/readyz`).then((r) => r.status)).toBe(503);
  });

  it('answers only the Gateway, in its contract, for a named person', async () => {
    const u = await up();
    expect(await u.call('GET', '/v1/profiles', { token: 'wrong' })).toMatchObject({ status: 401 });
    const noContract = await fetch(`${u.a.url}/v1/profiles`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(noContract.status).toBe(400);
    expect(await u.call('GET', '/v1/profiles', { headers: { [CONTRACT_HEADER]: 'assistant-api/2.0' } })).toMatchObject({ status: 400, json: { code: 'incompatible' } });
    expect(await u.call('GET', '/v1/profiles', { person: null })).toMatchObject({ status: 200, json: { profiles: [{ name: 'editor' }, { name: 'ask' }] } });
    expect(await u.call('GET', '/v1/conversations', { person: null })).toMatchObject({ status: 400, json: { code: 'invalid' } });
    expect(await u.call('GET', '/v1/conversations', { person: 'Not A Person' })).toMatchObject({ status: 400 });
    expect(await u.call('POST', '/v1/hello', { body: { service: 'assistant-api', contract: 'assistant-api/1.0', client: 'gateway' } })).toMatchObject({ status: 200, json: { ok: true } });
    expect(await u.call('POST', '/v1/hello', { body: { service: 'assistant-api', contract: 'assistant-api/1.9', client: 'gateway' } })).toMatchObject({ status: 400, json: { ok: false } });
    expect(await u.call('POST', '/v1/hello', { body: { nope: 1 } })).toMatchObject({ status: 400 });
    expect(await u.call('POST', '/v1/hello', { raw: '{' })).toMatchObject({ status: 400 });
    expect(await u.call('GET', '/v1/hello')).toMatchObject({ status: 405 });
    expect(await u.call('POST', '/v1/profiles')).toMatchObject({ status: 405 });
  });

  it('checks the agent, and keeps the person\'s model with a key (1.3)', async () => {
    const u = await up();
    expect(await u.call('GET', '/v1/agent')).toEqual({ status: 200, json: { ...u.checks.found, checkedAt: new Date(T0).toISOString() } });
    expect(await u.call('POST', '/v1/agent')).toMatchObject({ status: 405 });
    expect(await u.call('GET', '/v1/settings')).toEqual({ status: 200, json: { model: null } });
    expect(await u.call('PUT', '/v1/settings', { body: { model: 'fast' } })).toMatchObject({ status: 400, json: { code: 'invalid' } });
    expect(await u.call('PUT', '/v1/settings', { body: { model: 'fast', extra: 1 }, key: 'k0' })).toMatchObject({ status: 400 });
    expect(await u.call('PUT', '/v1/settings', { body: { model: '' }, key: 'k0' })).toMatchObject({ status: 400 });
    expect(await u.call('PUT', '/v1/settings', { body: { model: 'fast' }, key: 'k1' })).toEqual({ status: 200, json: { model: 'fast' } });
    expect(await u.call('GET', '/v1/settings')).toEqual({ status: 200, json: { model: 'fast' } });
    expect(await u.call('GET', '/v1/settings', { person: 'dana' })).toEqual({ status: 200, json: { model: null } });
    expect(await u.call('GET', '/v1/settings', { person: null })).toMatchObject({ status: 400 });
    expect(await u.call('POST', '/v1/settings')).toMatchObject({ status: 405 });
  });

  it('lists and forgets the folders a person let the Assistant read', async () => {
    const u = await up();
    expect(await u.call('GET', '/v1/read-grants')).toEqual({ status: 200, json: { folders: [] } });
    expect(await u.call('DELETE', '/v1/read-grants?folder=%2Frepos%2Fa')).toEqual({ status: 200, json: { folders: [] } });
    expect(await u.call('DELETE', '/v1/read-grants')).toMatchObject({ status: 400 });
    expect(await u.call('POST', '/v1/read-grants')).toMatchObject({ status: 405 });
    expect(await u.call('GET', '/v1/read-grants', { person: null })).toMatchObject({ status: 400 });
  });

  it('makes, lists, reads and deletes conversations, each with a key', async () => {
    const u = await up();
    expect(await u.call('POST', '/v1/conversations', { body: { profile: 'ask' } })).toMatchObject({ status: 400, json: { code: 'invalid' } });
    expect(await u.call('POST', '/v1/conversations', { body: { profile: 'ask', x: 1 }, key: 'k0' })).toMatchObject({ status: 400 });
    const made = await u.call('POST', '/v1/conversations', { body: { profile: 'ask', title: 'Hi' }, key: 'k1' });
    expect(made).toMatchObject({ status: 200, json: { profile: 'ask', title: 'Hi', state: 'idle' } });
    const id = idOf(made.json);
    expect(await u.call('POST', '/v1/conversations', { body: { profile: 'ask', title: 'Hi' }, key: 'k1' })).toEqual(made);
    expect(await u.call('GET', '/v1/conversations?limit=10')).toMatchObject({ status: 200, json: { conversations: [{ id }] } });
    expect(await u.call('GET', '/v1/conversations?limit=0')).toMatchObject({ status: 400 });
    expect(await u.call('GET', `/v1/conversations/${id}`)).toMatchObject({ status: 200, json: { id } });
    expect(await u.call('GET', `/v1/conversations/${id}`, { person: 'dana' })).toMatchObject({ status: 404 });
    expect(await u.call('GET', '/v1/conversations/bad%20id')).toMatchObject({ status: 400 });
    expect(await u.call('GET', '/v1/elsewhere')).toMatchObject({ status: 404 });
    expect(await u.call('PUT', '/v1/conversations')).toMatchObject({ status: 405 });
    expect(await u.call('PUT', `/v1/conversations/${id}`)).toMatchObject({ status: 405 });
    expect(await u.call('DELETE', `/v1/conversations/${id}`)).toMatchObject({ status: 400 });
    expect(await u.call('DELETE', `/v1/conversations/${id}`, { key: 'd1' })).toMatchObject({ status: 200, json: { conversation: id } });
    expect(await u.call('GET', `/v1/conversations/${id}`)).toMatchObject({ status: 404 });
  });

  it('while an update waits it keeps conversations readable, starts no turn, and says why (QA P16-1)', async () => {
    let pending: string | undefined = 'deployment 2, this code needs 3';
    const u = await up(undefined, undefined, () => pending);
    expect(await (await fetch(`${u.a.url}/readyz`)).json()).toMatchObject({ ready: true, pending: UPDATE_PENDING });
    const id = idOf((await u.call('POST', '/v1/conversations', { body: { profile: 'ask' }, key: 'k1' })).json);
    expect(await u.call('GET', `/v1/conversations/${id}`)).toMatchObject({ status: 200 });
    const refused = { status: 503, json: { code: 'unavailable', message: UPDATE_PENDING, retryable: false, reason: REASONS.deploymentPending } };
    expect(await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'hi' }, key: 's1' })).toEqual(refused);
    expect(await u.call('POST', `/v1/conversations/${id}/answers`, { body: { question: 'q1', option: 'y' }, key: 'a1' })).toEqual(refused);
    pending = undefined;
    expect(await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'hi' }, key: 's2' })).toMatchObject({ status: 200 });
  });

  it('runs a turn: the message, its grant, its events, a question answered, and the stream', async () => {
    const u = await up();
    const id = idOf((await u.call('POST', '/v1/conversations', { body: { profile: 'editor', ref: 'p1' }, key: 'k1' })).json);
    expect(await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'hi' } })).toMatchObject({ status: 400 });
    expect(await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'hi' }, key: 's0', headers: { [GRANT_HEADER]: 'has space' } })).toMatchObject({ status: 400 });
    expect(await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: '' }, key: 's0' })).toMatchObject({ status: 400 });
    const sent = await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'Add a step' }, key: 's1', headers: { [GRANT_HEADER]: 'grant-abc' } });
    expect(sent).toMatchObject({ status: 200, json: { conversation: id, seq: 1 } });
    const t = await u.runner.next();
    expect(u.files.grants.get(t.call.turn)).toBe('grant-abc');
    expect(t.call.servers).toEqual([{ type: 'stdio', name: 'workflow', command: 'wf', args: ['p1'], env: {} }]);
    const asked = t.ask({ title: 'Allow?', options: [{ id: 'y', label: 'Yes' }], paths: [] });
    const live = frames(`${u.a.url}/v1/conversations/${id}/stream`, hdr({ 'last-event-id': '0' }), (f) => f.some((x) => x.event === 'assistant' && (x.data as { type?: string }).type === 'turn.ended'));
    // the question is stored: answer it
    for (;;) {
      const page = await u.call('GET', `/v1/conversations/${id}/events?after=0`);
      if (JSON.stringify(page.json).includes('"question"')) break;
    }
    expect(await u.call('POST', `/v1/conversations/${id}/answers`, { body: { question: `${t.call.turn}-q1`, option: 'y' }, key: 'a1' })).toMatchObject({ status: 200 });
    expect(await u.call('POST', `/v1/conversations/${id}/answers`, { body: { question: 'q' }, key: 'a2' })).toMatchObject({ status: 400 });
    expect(await asked).toBe('y');
    t.report({ kind: 'say', text: 'Adding.', thought: false });
    t.finish();
    const got = await live;
    const stored = got.filter((x) => x.event === 'assistant');
    expect(stored.map((x) => (x.data as { type: string }).type)).toEqual(['turn.started', 'question', 'answered', 'text', 'turn.ended']);
    expect(stored.map((x) => x.id)).toEqual(['1', '2', '3', '4', '5']);
    // a stream from seq 3 replays only what is after it
    const tail = await frames(`${u.a.url}/v1/conversations/${id}/stream?after=3`, hdr(), (f) => f.length >= 2);
    expect(tail.map((x) => x.id)).toEqual(['4', '5']);
    expect(await u.call('GET', `/v1/conversations/${id}/events?after=4`)).toMatchObject({ status: 200, json: { last: 5, events: [{ seq: 5, type: 'turn.ended' }] } });
    expect(await u.call('GET', `/v1/conversations/${id}/events?after=-1`)).toMatchObject({ status: 400 });
    expect(await u.call('POST', `/v1/conversations/${id}/events`)).toMatchObject({ status: 405 });
    expect(await u.call('GET', `/v1/conversations/${id}/turns`)).toMatchObject({ status: 405 });
  });

  it('streams live words as deltas to a client that is following', async () => {
    const u = await up();
    const id = idOf((await u.call('POST', '/v1/conversations', { body: { profile: 'ask' }, key: 'k1' })).json);
    await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'hi' }, key: 's1' });
    const t = await u.runner.next();
    let saw = false;
    const live = frames(`${u.a.url}/v1/conversations/${id}/stream`, hdr({ 'last-event-id': '1' }), (f) => {
      // once following, the agent speaks
      if (!saw) {
        saw = true;
        t.report({ kind: 'say', text: 'Hel', thought: false }, { kind: 'say', text: 'lo', thought: false });
        t.finish();
      }
      return f.some((x) => (x.data as { type?: string }).type === 'turn.ended');
    });
    // the stream's first frame arrives only once something is sent: the replay sends nothing after seq 1, so speak via the notice
    t.report({ kind: 'notice', text: 'Starting.' });
    const got = await live;
    expect(got.filter((x) => x.event === 'delta').map((x) => (x.data as { text: string }).text).join('')).toBe('Hello');
    expect(got.filter((x) => x.event === 'delta').every((x) => x.id === undefined)).toBe(true);
  });

  it('stops a turn, refuses a stream of another\'s conversation, and bounds streams per conversation', async () => {
    const u = await up();
    const id = idOf((await u.call('POST', '/v1/conversations', { body: { profile: 'ask' }, key: 'k1' })).json);
    expect(await u.call('POST', `/v1/conversations/${id}/stop`)).toMatchObject({ status: 400 });
    expect(await u.call('POST', `/v1/conversations/${id}/stop`, { key: 'st0' })).toMatchObject({ status: 409 });
    await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'hi' }, key: 's1' });
    await u.runner.next();
    expect(await u.call('POST', `/v1/conversations/${id}/stop`, { key: 'st1' })).toMatchObject({ status: 200 });
    const other = await fetch(`${u.a.url}/v1/conversations/${id}/stream`, { headers: hdr({ [PERSON_HEADER]: 'dana' }) });
    expect(other.status).toBe(404);
    const bad = await fetch(`${u.a.url}/v1/conversations/${id}/stream`, { headers: hdr({ 'last-event-id': 'x' }) });
    expect(bad.status).toBe(400);
    const ctl = new AbortController();
    const streams: Response[] = [];
    for (let i = 0; i < ASSISTANT_LIMITS.streamsPerConversation; i++) streams.push(await fetch(`${u.a.url}/v1/conversations/${id}/stream`, { headers: hdr(), signal: ctl.signal }));
    expect(streams.every((s) => s.status === 200)).toBe(true);
    const over = await fetch(`${u.a.url}/v1/conversations/${id}/stream`, { headers: hdr() });
    expect(over.status).toBe(503);
    ctl.abort();
  });

  it('refuses a body past its bound, and a server failure is a 500 that is reported', async () => {
    const u = await up();
    const id = idOf((await u.call('POST', '/v1/conversations', { body: { profile: 'ask' }, key: 'k1' })).json);
    const big = await fetch(`${u.a.url}/v1/conversations/${id}/answers`, { method: 'POST', headers: { ...hdr(), [IDEMPOTENCY_HEADER]: 'a1', 'content-type': 'application/json' }, body: 'x'.repeat(70 * 1024) });
    expect(big.status).toBe(413);
    u.a.store.close();
    const broken = await u.call('GET', `/v1/conversations/${id}`);
    expect(broken.status).toBe(500);
    expect(reported.splice(0).length).toBe(1);
    const r = await fetch(`${u.a.url}/readyz`);
    expect(r.status).toBe(503);
    // the store is closed: close the rest without it
    open.splice(open.indexOf(u.a), 1);
  });

  it('a restart ends the turn a stopped process left running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-as-http-'));
    const u = await up(dir);
    const id = idOf((await u.call('POST', '/v1/conversations', { body: { profile: 'ask' }, key: 'k1' })).json);
    await u.call('POST', `/v1/conversations/${id}/turns`, { body: { text: 'hi' }, key: 's1' });
    await u.runner.next();
    // a crash: the database is left as it is (closing the store without ending the turn)
    open.splice(open.indexOf(u.a), 1);
    u.a.store.close();
    const again = await up(dir);
    expect(again.a.recovered).toBe(1);
    expect(await again.call('GET', `/v1/conversations/${id}`)).toMatchObject({ json: { state: 'idle' } });
  });

  it('keeps idle streams open with a heartbeat, and ends every stream on shutdown', async () => {
    const u = await up(undefined, 5);
    const id = idOf((await u.call('POST', '/v1/conversations', { body: { profile: 'ask' }, key: 'k1' })).json);
    const r = await fetch(`${u.a.url}/v1/conversations/${id}/stream`, { headers: hdr() });
    const body = r.body;
    if (body === null) throw new Error('no body');
    const reader = body.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    while (!text.includes('keep-alive')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += value;
    }
    expect(text).toContain(': keep-alive');
    open.splice(open.indexOf(u.a), 1);
    await u.a.close();
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
  });
});
