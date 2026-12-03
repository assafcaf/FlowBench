/**
 * The Gateway in front of the Assistant (docs/assistant-spec.md §6): a real Assistant service with
 * a turn runner the test drives, reached only through the Gateway as the signed-in person.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAssistant, type RunningAssistant, type TurnCall, type TurnEnd } from '@flowbench/assistant';
import { afterEach, describe, expect, it } from 'vitest';
import { newKey, reported, world, type World } from './support.js';

const A_TOKEN = 'the-assistant-service-token-0123456789';
const up: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  for (const x of up.splice(0).reverse()) await x.close();
});

/** Turns end as soon as they start, saying what they heard. */
function runner(calls: TurnCall[]) {
  return (c: TurnCall): Promise<TurnEnd> => {
    calls.push(c);
    c.report({ kind: 'say', text: `Heard: ${c.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('')}`, thought: false });
    return Promise.resolve({ stopReason: 'end_turn' });
  };
}

async function both(token = A_TOKEN): Promise<{ w: World; a: RunningAssistant; calls: TurnCall[] }> {
  const calls: TurnCall[] = [];
  let n = 0;
  const a = await startAssistant(
    {
      dataDir: mkdtempSync(join(tmpdir(), 'fb-gw-as-')),
      host: '127.0.0.1',
      port: 0,
      tokenFile: '/unused',
      agent: { command: 'agent', args: [], env: {} },
      servers: {},
      profiles: { ask: { description: 'Ask anything.', via: 'prompt', servers: [], needsRef: false } },
      maxTurns: 4,
      turnDeadlineMs: 60_000,
      questionDeadlineMs: 60_000,
      shutdownMs: 1000,
    },
    { token: A_TOKEN, runner: runner(calls), runnerReady: () => Promise.resolve({ name: 'runner', ok: true }), now: () => Date.UTC(2026, 11, 2, 10), id: () => `id${String(++n)}`, after: () => () => undefined, report: (what, error) => reported.push({ what, error }) },
  );
  up.push(a);
  const w = await world({ gateway: { assistant: { url: a.url, tokenFile: '/unused' } }, assistantToken: token });
  up.push(w);
  return { w, a, calls };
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
    expect(await w.call('/v1/assistant/profiles', { session: assaf })).toMatchObject({ status: 200, body: { profiles: [{ name: 'ask' }] } });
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

  it('proves what it passes on, and names what it cannot reach', async () => {
    const { w } = await both();
    const s = await w.signIn('assaf');
    expect(await w.call('/v1/assistant/nothing', { session: s })).toMatchObject({ status: 404 });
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
