/**
 * What the Assistant settings page reads and changes (assistant-api/1.3): the configured agent,
 * checked on demand (AS18), and each person's model (AS17), kept by the service and given to
 * every turn of theirs.
 */
import { describe, expect, it } from 'vitest';
import { AssistantStore } from '../src/store.js';
import { T0, must, world } from './support.js';

const msg = (text: string) => ({ text, attachments: [], mode: 'ask' as const });

describe('the agent check', () => {
  it('answers what the agent offers, timed by the service clock', async () => {
    const w = world();
    expect(must(await w.assistant.agent())).toEqual({ ...w.checks.found, checkedAt: new Date(T0).toISOString() });
  });

  it('shares one check among everyone who asks while it runs, and starts a new one after', async () => {
    const w = world();
    w.checks.hold();
    const a = w.assistant.agent();
    const b = w.assistant.agent();
    expect(w.checks.started).toBe(1);
    w.checks.release();
    expect(await a).toEqual(await b);
    await w.assistant.agent();
    expect(w.checks.started).toBe(2);
  });

  it('passes a failed check on as an answer', async () => {
    const w = world();
    w.checks.found = { ok: false, error: 'claude-agent-acp is not signed in.' };
    expect(must(await w.assistant.agent())).toEqual({ ok: false, error: 'claude-agent-acp is not signed in.', checkedAt: new Date(T0).toISOString() });
  });
});

describe('a person\'s settings', () => {
  it('start with the agent\'s own model, and keep each person\'s choice apart', () => {
    const w = world();
    expect(must(w.assistant.settings('assaf'))).toEqual({ model: null });
    expect(must(w.assistant.saveSettings('assaf', 'k1', { model: 'fast' }))).toEqual({ model: 'fast' });
    expect(must(w.assistant.settings('assaf'))).toEqual({ model: 'fast' });
    expect(must(w.assistant.settings('dana'))).toEqual({ model: null });
    expect(must(w.assistant.saveSettings('assaf', 'k2', { model: null }))).toEqual({ model: null });
    expect(must(w.assistant.settings('assaf'))).toEqual({ model: null });
  });

  it('answer a retry with its first answer, and refuse a key used for another choice', () => {
    const w = world();
    must(w.assistant.saveSettings('assaf', 'k1', { model: 'fast' }));
    must(w.assistant.saveSettings('assaf', 'k2', { model: 'default' }));
    expect(must(w.assistant.saveSettings('assaf', 'k1', { model: 'fast' }))).toEqual({ model: 'fast' });
    expect(must(w.assistant.settings('assaf'))).toEqual({ model: 'default' });
    expect(w.assistant.saveSettings('assaf', 'k1', { model: 'slow' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('give each turn the person\'s model, from their next turn on', async () => {
    const w = world();
    const id = must(w.assistant.create('assaf', 'c1', { profile: 'ask' })).id;
    must(w.assistant.send('assaf', 's1', id, msg('one')));
    const first = await w.runner.next();
    expect(first.call.model).toBeUndefined();
    first.finish();
    await w.hub.when('turn.ended', first.call.turn);
    must(w.assistant.saveSettings('assaf', 'k1', { model: 'fast' }));
    must(w.assistant.send('assaf', 's2', id, msg('two')));
    const second = await w.runner.next();
    expect(second.call.model).toBe('fast');
    second.finish();
    await w.hub.when('turn.ended', second.call.turn);
  });

  it('last across a restart of the service (its own database)', () => {
    const store = new AssistantStore(':memory:');
    store.saveSettings('assaf', 'fast', T0);
    expect(world({ store }).assistant.settings('assaf')).toEqual({ ok: true, value: { model: 'fast' } });
  });
});
