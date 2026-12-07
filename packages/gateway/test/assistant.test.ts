/**
 * The Gateway in front of the Assistant (docs/assistant-spec.md §6): a real Assistant service with
 * a turn runner the test drives, reached only through the Gateway as the signed-in person.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAssistant, type RunningAssistant, type TurnCall, type TurnEnd } from '@flowbench/assistant';
import { afterEach, describe, expect, it } from 'vitest';
import { TableRegistry, newKey, reported, startOf, world, type World } from './support.js';

const A_TOKEN = 'the-assistant-service-token-0123456789';
const up: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  for (const x of up.splice(0).reverse()) await x.close();
});

/** The grants turns were given, and a way to wait until there are n (signalled, never polled: R8). */
class Grants {
  readonly seen: string[] = [];
  private waiting: Array<() => void> = [];
  add(g: string): void {
    this.seen.push(g);
    for (const w of this.waiting.splice(0)) w();
  }
  async count(n: number): Promise<string[]> {
    while (this.seen.length < n) await new Promise<void>((resolve) => this.waiting.push(resolve));
    return this.seen;
  }
}

/** Turns end as soon as they start, saying what they heard; a grant file a tool server was given is read while the turn lives. */
function runner(calls: TurnCall[], grants: Grants) {
  return (c: TurnCall): Promise<TurnEnd> => {
    calls.push(c);
    for (const sv of c.servers) if (sv.type === 'stdio' && sv.args[0] === '--grant-file' && sv.args[1] !== undefined) grants.add(readFileSync(sv.args[1], 'utf8'));
    c.report({ kind: 'say', text: `Heard: ${c.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('')}`, thought: false });
    return Promise.resolve({ stopReason: 'end_turn' });
  };
}

async function both(token = A_TOKEN, registry?: TableRegistry, hold = false): Promise<{ w: World; a: RunningAssistant; calls: TurnCall[]; grants: Grants }> {
  const calls: TurnCall[] = [];
  const grants = new Grants();
  let n = 0;
  const a = await startAssistant(
    {
      dataDir: mkdtempSync(join(tmpdir(), 'fb-gw-as-')),
      host: '127.0.0.1',
      port: 0,
      tokenFile: '/unused',
      agent: { command: 'agent', args: [], env: {} },
      servers: { tools: { type: 'stdio', command: 'tools', args: ['--grant-file', '{param:grantFile}'], env: {} } },
      profiles: { ask: { description: 'Ask anything.', via: 'prompt', servers: [], needsRef: false, allow: [] }, edit: { description: 'Edit the draft.', via: 'prompt', servers: ['tools'], needsRef: true, allow: [] }, 'run-ask': { description: 'Talk with the run.', via: 'prompt', servers: ['tools'], needsRef: true, allow: [] } },
      maxTurns: 4,
      turnDeadlineMs: 60_000,
      questionDeadlineMs: 60_000,
      shutdownMs: 1000,
    },
    { token: A_TOKEN, runner: runner(calls, grants), check: () => Promise.resolve({ ok: true, name: 'Mock agent', models: null, signIn: [] }), runnerReady: () => Promise.resolve({ name: 'runner', ok: true }), now: () => Date.UTC(2026, 11, 2, 10), id: () => `id${String(++n)}`, after: () => () => undefined, report: (what, error) => reported.push({ what, error }) },
  );
  up.push(a);
  const w = await world({ gateway: { assistant: { url: a.url, tokenFile: '/unused' } }, assistantToken: token, hold, ...(registry !== undefined ? { registry } : {}) });
  up.push(w);
  return { w, a, calls, grants };
}

const idOf = (b: unknown): string => {
  const v = (b as { id?: unknown }).id;
  if (typeof v !== 'string') throw new Error('no id');
  return v;
};

describe('the Assistant through the Gateway', () => {
  it('acts as the signed-in person: their conversations only, their turns, their stream', async () => {
    const { w, calls } = await both();
    const assaf = await w.signIn('assaf');
    const dana = await w.signIn('dana');
    expect(await w.call('/v1/assistant/profiles')).toMatchObject({ status: 401 });
    expect(await w.call('/v1/assistant/profiles', { session: assaf })).toMatchObject({ status: 200, body: { profiles: [{ name: 'ask' }, { name: 'edit' }, { name: 'run-ask' }] } });
    const made = await w.call('/v1/assistant/conversations', { method: 'POST', session: assaf, key: newKey(), body: { profile: 'ask' } });
    expect(made).toMatchObject({ status: 200, body: { profile: 'ask', state: 'idle' } });
    const id = idOf(made.body);
    // the person the Assistant sees is the session's, whatever the client sends
    expect(await w.call(`/v1/assistant/conversations/${id}`, { session: dana, headers: { 'flowbench-person': 'assaf' } })).toMatchObject({ status: 404 });
    expect(await w.call('/v1/assistant/conversations', { session: dana })).toMatchObject({ status: 200, body: { conversations: [] } });
    const sent = await w.call(`/v1/assistant/conversations/${id}/turns`, { method: 'POST', session: assaf, key: newKey(), body: { text: 'hello' } });
    expect(sent).toMatchObject({ status: 200, body: { conversation: id, seq: 1 } });
    // read the stream through the Gateway until the turn has ended
    const r = await fetch(`${gwUrl(w)}/v1/assistant/conversations/${id}/stream`, { headers: { authorization: `Bearer ${assaf}`, 'flowbench-contract': 'gateway/1.0', 'last-event-id': '0' } });
    expect(r.status).toBe(200);
    const body = r.body;
    if (body === null) throw new Error('no body');
    const reader = body.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    while (!text.includes('turn.ended')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += value;
    }
    await reader.cancel();
    expect(text).toContain('Heard: hello');
    expect(calls).toHaveLength(1);
    expect(await w.call(`/v1/assistant/conversations/${id}/events?after=0`, { session: assaf })).toMatchObject({ status: 200, body: { last: 3 } });
    expect(await w.call(`/v1/assistant/conversations/${id}/stop`, { method: 'POST', session: assaf, key: newKey() })).toMatchObject({ status: 409 });
    expect(await w.call(`/v1/assistant/conversations/${id}`, { method: 'DELETE', session: assaf, key: newKey() })).toMatchObject({ status: 200, body: { conversation: id } });
  });

  it('gives each turn a grant of the person\'s own, which reaches their draft and nothing else (GW13)', async () => {
    const registry = new TableRegistry();
    const { w, grants } = await both(A_TOKEN, registry);
    const assaf = await w.signIn('assaf');
    const turn = async (): Promise<unknown> => {
      const made = await w.call('/v1/assistant/conversations', { method: 'POST', session: assaf, key: newKey(), body: { profile: 'edit', ref: 'p1' } });
      // a grant the client names is never passed on: the Gateway mints its own
      return w.call(`/v1/assistant/conversations/${idOf(made.body)}/turns`, { method: 'POST', session: assaf, key: newKey(), body: { text: 'add a step' }, headers: { 'flowbench-grant': 'forged-grant' } });
    };
    expect(await turn()).toMatchObject({ status: 200 });
    expect(await turn()).toMatchObject({ status: 200 });
    const [g1, g2] = await grants.count(2);
    if (g1 === undefined || g2 === undefined) throw new Error('no grants');
    expect(g1).not.toBe('forged-grant');
    expect(g1).not.toBe(g2);
    await w.call('/v1/registry', { method: 'POST', session: g1, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } });
    expect(registry.requests.at(-1)).toMatchObject({ type: 'draft.get', by: { person: 'assaf' } });
    expect(await w.call('/v1/runs', { session: g1 })).toMatchObject({ status: 403 });
  });

  it('a run talk the person opens gets, on each turn, a grant for that run\'s controls only (GW21)', async () => {
    const { w, grants } = await both(A_TOKEN, undefined, true);
    const assaf = await w.signIn('assaf');
    const started = await w.call('/v1/runs', { method: 'POST', session: assaf, key: newKey(), body: startOf(w.base) });
    const runId = (started.body as { runId: string }).runId;
    const made = await w.call('/v1/assistant/conversations', { method: 'POST', session: assaf, key: newKey(), body: { profile: 'run-ask', ref: runId } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(await w.call(`/v1/assistant/conversations/${idOf(made.body)}/turns`, { method: 'POST', session: assaf, key: newKey(), body: { text: 'run two at a time' } })).toMatchObject({ status: 200 });
    const [g] = await grants.count(1);
    if (g === undefined) throw new Error('no grant');
    expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: g, key: newKey(), body: { type: 'control', body: { change: { what: 'pause', paused: true } } } })).toMatchObject({ status: 200 });
    expect(await w.call('/v1/registry', { method: 'POST', session: g, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject({ status: 403 });
  });

  it('proves what it passes on, and names what it cannot reach', async () => {
    const { w } = await both();
    const s = await w.signIn('assaf');
    expect(await w.call('/v1/assistant/nothing', { session: s })).toMatchObject({ status: 404 });
    expect(await w.call('/v1/assistant/read-grants', { session: s })).toMatchObject({ status: 200, body: { folders: [] } });
    expect(await w.call('/v1/assistant/read-grants?folder=%2Frepos', { method: 'DELETE', session: s })).toMatchObject({ status: 200, body: { folders: [] } });
    expect(await w.call('/v1/assistant/read-grants', { method: 'POST', session: s })).toMatchObject({ status: 405 });
    // 1.3: the agent check and the person's settings pass through, proven; PUT carries its body and key
    expect(await w.call('/v1/assistant/agent', { session: s })).toMatchObject({ status: 200, body: { ok: true, name: 'Mock agent', models: null, signIn: [] } });
    expect(await w.call('/v1/assistant/agent', { method: 'POST', session: s })).toMatchObject({ status: 405 });
    expect(await w.call('/v1/assistant/settings', { method: 'PUT', session: s, key: 'k-set', body: { model: 'fast' } })).toMatchObject({ status: 200, body: { model: 'fast' } });
    expect(await w.call('/v1/assistant/settings', { session: s })).toMatchObject({ status: 200, body: { model: 'fast' } });
    expect(await w.call('/v1/assistant/settings', { session: await w.signIn('dana') })).toMatchObject({ status: 200, body: { model: null } });
    expect(await w.call('/v1/assistant/settings', { method: 'DELETE', session: s })).toMatchObject({ status: 405 });
    expect(await w.call('/v1/assistant/profiles', { method: 'POST', session: s })).toMatchObject({ status: 405 });
    expect(await w.call('/v1/assistant/conversations', { method: 'POST', session: s, key: 'has space', body: {} })).toMatchObject({ status: 400 });
    expect(await w.call('/v1/assistant/conversations', { method: 'POST', session: s, body: { profile: 'ask' } })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    const ready = await fetch(`${gwUrl(w)}/readyz`);
    expect(await ready.json()).toMatchObject({ checks: expect.arrayContaining([{ name: 'assistant', ok: true }]) as unknown });
  });

  it('a token the Assistant refuses is the Gateway\'s setup, not the person\'s fault', async () => {
    const { w } = await both('a-different-token-of-thirty-two-chars');
    const s = await w.signIn('assaf');
    expect(await w.call('/v1/assistant/profiles', { session: s })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });

  it('a Gateway with no Assistant says so', async () => {
    const w = await world();
    up.push(w);
    const s = await w.signIn('assaf');
    expect(await w.call('/v1/assistant/profiles', { session: s })).toMatchObject({ status: 404, body: { message: 'This Gateway has no Assistant.' } });
  });
});

function gwUrl(w: World): string {
  return w.gw.url;
}
