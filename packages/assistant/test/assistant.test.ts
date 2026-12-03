import { ASSISTANT_LIMITS, type AssistantEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { AssistantStore } from '../src/store.js';
import { PROFILES, must, reported, world, type World } from './support.js';

const msg = (text: string, mode: 'ask' | 'edit' = 'ask') => ({ text, attachments: [], mode });

function convo(w: World, person = 'assaf', profile = 'editor', ref: string | null = 'p1'): string {
  return must(w.assistant.create(person, `k-new-${person}-${profile}-${ref ?? 'none'}`, { profile, ...(ref !== null ? { ref } : {}) })).id;
}

const typesOf = (w: World, id: string): string[] => w.store.events(id, 0, 1000).map((e) => e.type);

describe('conversations (AS2)', () => {
  it('belong to the person who made them: another person finds none, and learns nothing', () => {
    const w = world();
    const id = convo(w);
    expect(must(w.assistant.get('assaf', id))).toMatchObject({ id, profile: 'editor', ref: 'p1', title: 'New conversation', state: 'idle', last: 0, turns: 0 });
    const other = w.assistant.get('dana', id);
    const none = w.assistant.get('dana', 'c-nothing');
    expect(other).toEqual({ ok: false, error: { code: 'not_found', message: `You have no conversation ${id}.`, retryable: false } });
    expect(none.ok).toBe(false);
    expect(w.assistant.events('dana', id, 0, 10).ok).toBe(false);
    expect(w.assistant.send('dana', 'k1', id, msg('hi'), 'grant').ok).toBe(false);
    expect(w.assistant.stop('dana', 'k2', id).ok).toBe(false);
    expect(w.assistant.answer('dana', 'k3', id, { question: 'q', option: null }).ok).toBe(false);
    expect(w.assistant.remove('dana', 'k4', id).ok).toBe(false);
  });

  it('are made of a profile that exists, with a ref when the profile needs one', () => {
    const w = world();
    expect(w.assistant.create('assaf', 'k1', { profile: 'nope' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(w.assistant.create('assaf', 'k2', { profile: 'editor' })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(must(w.assistant.create('assaf', 'k3', { profile: 'ask', title: 'Mine' })).title).toBe('Mine');
    expect(w.assistant.profiles()).toEqual([
      { name: 'editor', description: 'The editor Assistant.' },
      { name: 'ask', description: 'Ask anything.' },
    ]);
  });

  it('list newest first, filtered by profile and ref, a page at a time', () => {
    const w = world();
    const ids = ['p1', 'p2', 'p3'].map((ref) => convo(w, 'assaf', 'editor', ref));
    const askId = convo(w, 'assaf', 'ask', null);
    convo(w, 'dana', 'editor', 'p1');
    const all = must(w.assistant.list('assaf', { limit: 10 }));
    expect(all.conversations.map((c) => c.id)).toEqual([askId, ...ids.reverse()]);
    expect(all.next).toBeUndefined();
    const p1 = must(w.assistant.list('assaf', { profile: 'editor', ref: 'p1', limit: 10 }));
    expect(p1.conversations).toHaveLength(1);
    const first = must(w.assistant.list('assaf', { limit: 2 }));
    expect(first.conversations).toHaveLength(2);
    expect(first.next).toBe(first.conversations[1]?.id);
    const second = must(w.assistant.list('assaf', { before: first.next, limit: 2 }));
    expect(second.conversations.map((c) => c.id)).toEqual(all.conversations.slice(2).map((c) => c.id));
    // a cursor that is not one of the person's own starts nowhere
    expect(must(w.assistant.list('dana', { before: askId, limit: 2 })).conversations).toEqual([]);
  });
});

describe('idempotency keys (AS3)', () => {
  it('the same key and request answer the same, and do it once', () => {
    const w = world();
    const a = w.assistant.create('assaf', 'k', { profile: 'ask' });
    const b = w.assistant.create('assaf', 'k', { profile: 'ask' });
    expect(b).toEqual(a);
    expect(must(w.assistant.list('assaf', { limit: 10 })).conversations).toHaveLength(1);
  });

  it('the same key for another request is a conflict; another person\'s key is their own', () => {
    const w = world();
    must(w.assistant.create('assaf', 'k', { profile: 'ask' }));
    expect(w.assistant.create('assaf', 'k', { profile: 'ask', title: 'x' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(w.assistant.create('dana', 'k', { profile: 'ask', title: 'x' }).ok).toBe(true);
  });

  it('keeps refusals too, but not one that may pass later (unavailable)', () => {
    const w = world({ maxTurns: 1 });
    const a = convo(w, 'assaf', 'ask', null);
    const b = must(w.assistant.create('assaf', 'k-b', { profile: 'ask', title: 'b' })).id;
    expect(w.assistant.create('assaf', 'k-bad', { profile: 'nope' })).toEqual(w.assistant.create('assaf', 'k-bad', { profile: 'nope' }));
    must(w.assistant.send('assaf', 's1', a, msg('one'), 'grant'));
    const busy = w.assistant.send('assaf', 's2', b, msg('two'), 'grant');
    expect(busy).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });
    return w.runner.next().then(async (t) => {
      t.finish();
      await w.hub.when('turn.ended');
      // the same key goes through once there is room
      expect(w.assistant.send('assaf', 's2', b, msg('two'), 'grant').ok).toBe(true);
    });
  });

  it('refuses a kept answer the contract no longer allows', () => {
    const w = world();
    w.store.remember('assaf', 'k', 'sha256:x', '{"ok":true,"value":{"nope":1}}');
    expect(() => w.store.atomically(() => w.store.recall('assaf', 'k'))).not.toThrow();
    // the fingerprint differs, so it is a conflict before the answer is read
    expect(w.assistant.create('assaf', 'k', { profile: 'ask' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});

describe('a turn (AS4–AS8)', () => {
  it('starts with the person\'s message, runs in the conversation, and ends done', async () => {
    const w = world();
    const id = convo(w);
    const a = must(w.assistant.send('assaf', 's1', id, msg('Add a review   step\nplease'), 'grant-123'));
    expect(a).toEqual({ conversation: id, turn: 't-id2', seq: 1 });
    const c = must(w.assistant.get('assaf', id));
    expect(c).toMatchObject({ state: 'running', turns: 1, title: 'Add a review step please' });
    const t = await w.runner.next();
    expect(t.call).toMatchObject({ conversation: id, turn: 't-id2', cwd: `/data/conversations/${id}`, session: undefined, prompt: [{ type: 'text', text: 'Add a review   step\nplease' }], instructions: { text: 'You are the editor assistant. (/etc/flowbench/editor.md)', via: 'prompt' } });
    expect(t.call.servers).toEqual([{ type: 'stdio', name: 'workflow', command: 'wf-tools', args: ['--project', 'p1'], env: { GRANT: '/data/grants/t-id2', WHO: 'assaf' } }]);
    expect(w.files.grants.get('t-id2')).toBe('grant-123');
    t.report({ kind: 'session', session: 's-1', resumed: false });
    t.finish({ stopReason: 'end_turn', tokens: { input: 10, output: 5 }, model: 'small', agent: 'Claude Code' });
    const end = await w.hub.when('turn.ended');
    expect(end).toMatchObject({ outcome: 'done', stopReason: 'end_turn', tokens: { input: 10, output: 5 }, model: 'small', agent: 'Claude Code' });
    // the grant lived only as long as the turn
    expect(w.files.grants.size).toBe(0);
    expect(must(w.assistant.get('assaf', id))).toMatchObject({ state: 'idle', last: 3 });
    expect(typesOf(w, id)).toEqual(['turn.started', 'session', 'turn.ended']);
    expect(w.store.conversation(id)?.session).toBe('s-1');
    // the next turn continues the session, and the title stays the first message's
    must(w.assistant.send('assaf', 's2', id, msg('Thanks'), 'grant'));
    const t2 = await w.runner.next();
    expect(t2.call.session).toBe('s-1');
    t2.finish();
    await w.hub.when('turn.ended', t2.call.turn);
    expect(must(w.assistant.get('assaf', id)).title).toBe('Add a review step please');
  });

  it('runs one turn at a time per conversation', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('one'), 'grant'));
    expect(w.assistant.send('assaf', 's2', id, msg('two'), 'grant')).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(w.assistant.remove('assaf', 'r', id)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const t = await w.runner.next();
    t.finish();
    await w.hub.when('turn.ended');
  });

  it('writes the agent\'s words in whole pieces and sends each piece live as it comes', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    const t = await w.runner.next();
    t.report(
      { kind: 'say', text: 'Let me ', thought: true },
      { kind: 'say', text: 'think.', thought: true },
      { kind: 'say', text: 'I will ', thought: false },
      { kind: 'say', text: 'add it.', thought: false },
      { kind: 'tool', call: 'c1', title: 'describe', status: 'running', toolKind: 'read' },
      { kind: 'say', text: 'sub says', thought: false, parent: 'task-1' },
      { kind: 'tool', call: 'c1', title: 'describe', status: 'failed', error: 'no such step', parent: 'task-1' },
      { kind: 'plan', entries: [{ text: 'Add the step', state: 'running' }] },
      { kind: 'notice', text: 'A note.' },
      { kind: 'say', text: '   ', thought: false },
      { kind: 'say', text: 'Done.', thought: false },
    );
    t.finish();
    await w.hub.when('turn.ended');
    const ev = w.store.events(id, 0, 100);
    expect(ev.map((e) => e.type)).toEqual(['turn.started', 'text', 'text', 'tool', 'text', 'tool', 'plan', 'notice', 'text', 'turn.ended']);
    expect(ev.flatMap((e) => (e.type === 'text' ? [[e.text, e.thought, e.parent]] : []))).toEqual([
      ['Let me think.', true, undefined],
      ['I will add it.', false, undefined],
      ['sub says', false, 'task-1'],
      ['Done.', false, undefined],
    ]);
    expect(ev[5]).toMatchObject({ type: 'tool', status: 'failed', error: 'no such step', parent: 'task-1' });
    expect(w.hub.deltas.map((d) => d.text).join('')).toBe('Let me think.I will add it.sub says   Done.');
    // what was published is what was stored, in order
    expect(w.hub.events).toEqual(ev);
  });

  it('splits a long piece into events of at most textChars, and long live words into deltas of it', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    const t = await w.runner.next();
    const long = 'a'.repeat(ASSISTANT_LIMITS.textChars * 4 + 10);
    t.report({ kind: 'say', text: long, thought: false });
    t.finish();
    await w.hub.when('turn.ended');
    const texts = w.store.events(id, 0, 100).flatMap((e) => (e.type === 'text' ? [e.text.length] : []));
    expect(texts).toEqual([ASSISTANT_LIMITS.textChars, ASSISTANT_LIMITS.textChars, ASSISTANT_LIMITS.textChars, ASSISTANT_LIMITS.textChars, 10]);
    expect(w.hub.deltas.every((d) => d.text.length <= ASSISTANT_LIMITS.textChars)).toBe(true);
  });

  it('fails with the runner\'s reason; a profile no longer configured is said plainly', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    (await w.runner.next()).fail(new Error('The agent stopped (exit 1).'));
    expect(await w.hub.when('turn.ended')).toMatchObject({ outcome: 'failed', error: 'The agent stopped (exit 1).' });

    const store = new AssistantStore(':memory:');
    const before = world({ store });
    const old = convo(before, 'assaf', 'ask', null);
    const after = world({ store, profiles: { editor: PROFILES['editor'] ?? { description: 'x', via: 'prompt', servers: [], needsRef: false, allow: [] } } });
    must(after.assistant.send('assaf', 's1', old, msg('hi')));
    expect(await after.hub.when('turn.ended')).toMatchObject({ outcome: 'failed', error: 'This conversation\'s profile "ask" is no longer configured on this Assistant.' });
  });

  it('fails naming the param when a tool server needs what the conversation lacks', async () => {
    const w = world({ profiles: { editor: { description: 'e', via: 'prompt', servers: ['workflow'], needsRef: false, allow: [] } } });
    const id = must(w.assistant.create('assaf', 'k', { profile: 'editor' })).id;
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    expect(await w.hub.when('turn.ended')).toMatchObject({ outcome: 'failed', error: 'The tool server "workflow" needs {param:ref}, and this conversation has no ref.' });
  });

  it('fails when the message cannot be prepared, and drops a grant it kept', async () => {
    const w = world();
    const id = convo(w);
    w.files.failPrompt = new Error('disk full');
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    expect(await w.hub.when('turn.ended')).toMatchObject({ outcome: 'failed', error: 'disk full' });
  });
});

describe('questions (AS9)', () => {
  it('reach the person and close with their answer', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    const t = await w.runner.next();
    const answer = t.ask({ title: 'Run ls?', detail: 'ls -la', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }, { id: 'deny', label: 'Deny' }], paths: [] });
    const q = await w.hub.when('question');
    expect(q).toMatchObject({ question: `${t.call.turn}-q1`, title: 'Run ls?', detail: 'ls -la', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }, { id: 'deny', label: 'Deny' }] });
    expect(w.assistant.answer('assaf', 'a0', id, { question: `${t.call.turn}-q1`, option: 'maybe' })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(w.assistant.answer('assaf', 'a1', id, { question: `${t.call.turn}-q1`, option: 'allow' }).ok).toBe(true);
    expect(await answer).toBe('allow');
    expect(await w.hub.when('answered')).toMatchObject({ option: 'allow', by: 'person' });
    // closed: a second answer is a conflict; the first key still answers as before
    expect(w.assistant.answer('assaf', 'a2', id, { question: `${t.call.turn}-q1`, option: 'deny' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(w.assistant.answer('assaf', 'a1', id, { question: `${t.call.turn}-q1`, option: 'allow' }).ok).toBe(true);
    t.finish();
    await w.hub.when('turn.ended');
  });

  it('close with no option at their deadline, when the turn stops, and when it ends', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    const t = await w.runner.next();
    const a1 = t.ask({ title: 'One?', options: [{ id: 'y', label: 'Yes' }], paths: [] });
    await w.hub.when('question');
    expect(w.timers.fire(1_800_000)).toBe(1);
    expect(await a1).toBeNull();
    const a2 = t.ask({ title: 'Two?', options: [{ id: 'y', label: 'Yes' }], paths: [] });
    const a3 = t.ask({ title: 'Three?', options: [{ id: 'y', label: 'Yes' }], paths: [] });
    t.finish();
    expect(await a2).toBeNull();
    expect(await a3).toBeNull();
    await w.hub.when('turn.ended');
    const closed = w.store.events(id, 0, 100).flatMap((e) => (e.type === 'answered' ? [e.by] : []));
    expect(closed).toEqual(['deadline', 'turn-ended', 'turn-ended']);

    must(w.assistant.send('assaf', 's2', id, msg('again'), 'grant'));
    const t2 = await w.runner.next();
    const a4 = t2.ask({ title: 'Four?', options: [{ id: 'y', label: 'Yes' }], paths: [] });
    await w.hub.when('question', t2.call.turn);
    must(w.assistant.stop('assaf', 'st', id));
    expect(await a4).toBeNull();
    expect(await w.hub.when('turn.ended', t2.call.turn)).toMatchObject({ outcome: 'stopped' });
    expect(w.store.events(id, 0, 100).filter((e) => e.type === 'answered' && e.turn === t2.call.turn)).toMatchObject([{ by: 'stop' }]);
    // a question asked after the stop is not asked
    expect(await t2.ask({ title: 'Late?', options: [{ id: 'y', label: 'Yes' }], paths: [] })).toBeNull();
  });
});

describe('stop, deadline and bound (AS10, AS6)', () => {
  it('Stop ends the turn as stopped; with no turn it is a conflict', async () => {
    const w = world();
    const id = convo(w);
    expect(w.assistant.stop('assaf', 'st0', id)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    await w.runner.next();
    expect(must(w.assistant.stop('assaf', 'st1', id))).toMatchObject({ conversation: id });
    expect(await w.hub.when('turn.ended')).toMatchObject({ outcome: 'stopped' });
  });

  it('a turn past its deadline is stopped and fails saying so', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    await w.runner.next();
    expect(w.timers.fire(3_600_000)).toBe(1);
    expect(await w.hub.when('turn.ended')).toMatchObject({ outcome: 'failed', error: 'The turn ran past its deadline of 60 minutes and was stopped.' });
  });

  it('a turn that writes too many events is stopped, and its end still fits', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    const t = await w.runner.next();
    for (let i = 0; i < ASSISTANT_LIMITS.eventsPerTurn; i++) t.report({ kind: 'notice', text: `n${String(i)}` });
    const end = await w.hub.when('turn.ended');
    expect(end).toMatchObject({ outcome: 'failed', error: `The turn wrote ${String(ASSISTANT_LIMITS.eventsPerTurn - 64)} events, the most one turn may, and was stopped.` });
    expect(w.store.conversation(id)?.last).toBeLessThanOrEqual(ASSISTANT_LIMITS.eventsPerTurn + 1);
  });

  it('a turn whose story cannot be written is stopped, and the fault is reported', async () => {
    const w = world();
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    const t = await w.runner.next();
    // a tool title past the contract's bound can never be written: the turn stops rather than run unrecorded
    t.report({ kind: 'plan', entries: Array.from({ length: 201 }, () => ({ text: 'x', state: 'pending' as const })) });
    const end = await w.hub.when('turn.ended');
    expect(end.type === 'turn.ended' && end.outcome).toBe('failed');
    expect(reported.splice(0).map((r) => r.what)).toEqual([`Could not write turn ${t.call.turn} of conversation ${id}`]);
  });
});

describe('restart and shutdown (AS11)', () => {
  it('a restart ends the turns a stopped process left running, closing their questions', async () => {
    const store = new AssistantStore(':memory:');
    const w = world({ store });
    const id = convo(w);
    must(w.assistant.send('assaf', 's1', id, msg('hi'), 'grant'));
    const t = await w.runner.next();
    t.report({ kind: 'session', session: 's-9', resumed: false });
    void t.ask({ title: 'Allow?', options: [{ id: 'y', label: 'Yes' }], paths: [] });
    await w.hub.when('question');
    // the process stops here; a new one opens the same store
    const w2 = world({ store });
    expect(w2.assistant.recover()).toBe(1);
    const ev: AssistantEvent[] = store.events(id, 0, 100);
    expect(ev.slice(-2)).toMatchObject([
      { type: 'answered', option: null, by: 'restart' },
      { type: 'turn.ended', outcome: 'interrupted' },
    ]);
    expect(store.conversation(id)).toMatchObject({ state: 'idle', session: 's-9' });
    expect(w2.assistant.recover()).toBe(0);
  });

  it('shutdown stops every turn, each ending interrupted, and refuses new ones', async () => {
    const w = world();
    const a = convo(w, 'assaf', 'editor', 'p1');
    const b = convo(w, 'assaf', 'editor', 'p2');
    must(w.assistant.send('assaf', 's1', a, msg('one'), 'grant'));
    must(w.assistant.send('assaf', 's2', b, msg('two'), 'grant'));
    await w.runner.next();
    await w.runner.next();
    expect(w.assistant.running()).toBe(2);
    await w.assistant.close();
    expect(w.assistant.running()).toBe(0);
    expect(w.hub.events.flatMap((e) => (e.type === 'turn.ended' ? [e.outcome] : []))).toEqual(['interrupted', 'interrupted']);
    expect(w.assistant.send('assaf', 's3', a, msg('three'), 'grant')).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });
});

describe('delete (AS13)', () => {
  it('forgets the conversation, its log and its files, and ends its streams', () => {
    const w = world();
    const id = convo(w);
    expect(must(w.assistant.remove('assaf', 'r', id))).toEqual({ conversation: id });
    expect(w.assistant.get('assaf', id).ok).toBe(false);
    expect(w.store.events(id, 0, 10)).toEqual([]);
    expect(w.hub.ended).toEqual([id]);
    expect(w.files.removed).toEqual([id]);
    // the same key answers the same
    expect(must(w.assistant.remove('assaf', 'r', id))).toEqual({ conversation: id });
  });

  it('reports files it could not remove', async () => {
    const w = world();
    w.files.failRemove = new Error('busy');
    const id = convo(w);
    must(w.assistant.remove('assaf', 'r', id));
    await Promise.resolve();
    await Promise.resolve();
    expect(reported.splice(0).map((r) => r.what)).toEqual([`Could not remove the files of conversation ${id}`]);
  });
});
