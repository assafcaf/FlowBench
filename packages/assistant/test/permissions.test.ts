/** A profile's permissions in a turn (AS14–AS16): edit mode, reads, allowed servers, and what is kept. */
import { describe, expect, it } from 'vitest';
import type { Profiles } from '../src/config.js';
import { READ_GRANTS_MAX } from '../src/store.js';
import { T0, must, world, type World } from './support.js';

const msg = (text: string, mode: 'ask' | 'edit' = 'ask') => ({ text, attachments: [], mode });
const OPTIONS = [
  { id: 'a', label: 'Allow', kind: 'allow_once' },
  { id: 'r', label: 'Reject', kind: 'reject_once' },
];
const PROFILES: Profiles = {
  editor: { description: 'Edits a workflow.', via: 'prompt', servers: ['flowbench'], needsRef: true, allow: [], reads: { folders: ['/repos'], ask: true }, gate: { server: 'flowbench', reads: ['describe'] }, meta: { claudeCode: { options: { tools: ['Read'] } } } },
};
const SERVERS = { flowbench: { type: 'stdio' as const, command: 'fb', args: ['--project', '{param:ref}', '--mode-file', '{param:modeFile}'], env: {} } };
const setup = (): { w: World; id: string } => {
  const w = world({ profiles: PROFILES, servers: SERVERS });
  return { w, id: must(w.assistant.create('assaf', 'k', { profile: 'editor', ref: 'p1' })).id };
};

describe('a profile\'s permissions in a turn', () => {
  it('lists what a client needs to know of a profile, never the rest', () => {
    const { w } = setup();
    expect(w.assistant.profiles()).toEqual([{ name: 'editor', description: 'Edits a workflow.', reads: { folders: ['/repos'], asks: true }, modes: true }]);
  });

  it('starts an ask turn read-only, asks once to open edit mode, and goes on in edit mode on yes (AS14)', async () => {
    const { w, id } = setup();
    must(w.assistant.send('assaf', 's1', id, msg('add a step')));
    const t = await w.runner.next();
    expect(t.call.servers[0]).toMatchObject({ args: ['--project', 'p1', '--mode-file', `/data/modes/${t.call.turn}`] });
    expect(t.call.meta).toEqual({ claudeCode: { options: { tools: ['Read'] } } });
    expect(w.files.modes.get(t.call.turn)).toBe('ask');
    // a read tool of the gated server runs at once
    expect(await t.ask({ title: 'describe', options: OPTIONS, paths: [], server: 'flowbench', tool: 'describe' })).toBe('a');
    // two changes at once: one question
    const one = t.ask({ title: 'add_step', options: OPTIONS, paths: [], server: 'flowbench', tool: 'add_step' });
    const two = t.ask({ title: 'connect', options: OPTIONS, paths: [], server: 'flowbench', tool: 'connect' });
    const q = await w.hub.when('question');
    expect(q).toMatchObject({ kind: 'edit-mode', options: [{ id: 'open' }, { id: 'keep' }] });
    if (q.type !== 'question') throw new Error('not a question');
    must(w.assistant.answer('assaf', 'a1', id, { question: q.question, option: 'open' }));
    expect([await one, await two]).toEqual(['a', 'a']);
    expect(await w.hub.when('mode')).toMatchObject({ mode: 'edit' });
    expect(w.files.modes.get(t.call.turn)).toBe('edit');
    expect(w.hub.types().filter((x) => x === 'question')).toHaveLength(1);
    t.finish();
    await w.hub.when('turn.ended');
    expect(w.files.modes.has(t.call.turn)).toBe(false);
    expect(w.store.events(id, 0, 10)[0]).toMatchObject({ type: 'turn.started', mode: 'ask' });
  });

  it('keeps the turn read-only when the person says so, and an edit turn needs no question', async () => {
    const { w, id } = setup();
    must(w.assistant.send('assaf', 's1', id, msg('add a step')));
    const t = await w.runner.next();
    const a = t.ask({ title: 'add_step', options: OPTIONS, paths: [], server: 'flowbench', tool: 'add_step' });
    const q = await w.hub.when('question');
    if (q.type !== 'question') throw new Error('not a question');
    must(w.assistant.answer('assaf', 'a1', id, { question: q.question, option: 'keep' }));
    expect(await a).toBe('r');
    // asked once per turn: the next change is refused without a second question
    expect(await t.ask({ title: 'add_step', options: OPTIONS, paths: [], server: 'flowbench', tool: 'add_step' })).toBe('r');
    t.finish();
    await w.hub.when('turn.ended');

    must(w.assistant.send('assaf', 's2', id, msg('now change it', 'edit')));
    const e = await w.runner.next();
    expect(w.files.modes.get(e.call.turn)).toBe('edit');
    expect(await e.ask({ title: 'add_step', options: OPTIONS, paths: [], server: 'flowbench', tool: 'add_step' })).toBe('a');
    e.finish();
    await w.hub.when('turn.ended', e.call.turn);
  });

  it('reads in the open folders run; elsewhere the person decides, once or always for its folder (AS15, AS16)', async () => {
    const { w, id } = setup();
    w.files.links.set('/link', '/repos/real');
    must(w.assistant.send('assaf', 's1', id, msg('build it from /home/assaf/notes.md')));
    const t = await w.runner.next();
    // inside the profile's folders (through a link), the conversation's own, and a file the message named
    expect(await t.ask({ title: 'Read', options: OPTIONS, paths: ['/link/a.md', 'attachments/x.txt', '/home/assaf/notes.md'], toolKind: 'read' })).toBe('a');
    const once = t.ask({ title: 'Read', options: OPTIONS, paths: ['/srv/docs/a.md'], toolKind: 'read' });
    const q1 = await w.hub.when('question');
    expect(q1).toMatchObject({ kind: 'read', folder: '/srv/docs', title: 'Read /srv/docs/a.md', options: [{ id: 'once' }, { id: 'always' }, { id: 'deny' }] });
    if (q1.type !== 'question') throw new Error('not a question');
    must(w.assistant.answer('assaf', 'a1', id, { question: q1.question, option: 'once' }));
    expect(await once).toBe('a');
    // "once" lasts the turn
    expect(await t.ask({ title: 'Read', options: OPTIONS, paths: ['/srv/docs/b.md'], toolKind: 'read' })).toBe('a');
    const always = t.ask({ title: 'Grep', options: OPTIONS, paths: ['/opt/specs'], toolKind: 'search' });
    const q2 = await w.hub.nth('question', 2);
    if (q2.type !== 'question') throw new Error('no second question');
    expect(q2.folder).toBe('/opt/specs');
    must(w.assistant.answer('assaf', 'a2', id, { question: q2.question, option: 'always' }));
    expect(await always).toBe('a');
    const deny = t.ask({ title: 'Read', options: OPTIONS, paths: ['/etc/shadow'], toolKind: 'read' });
    const q3 = await w.hub.nth('question', 3);
    if (q3.type !== 'question') throw new Error('no third question');
    must(w.assistant.answer('assaf', 'a3', id, { question: q3.question, option: 'deny' }));
    expect(await deny).toBe('r');
    t.finish();
    await w.hub.when('turn.ended');
    expect(must(w.assistant.readGrants('assaf'))).toEqual({ folders: ['/opt/specs'] });
    expect(must(w.assistant.readGrants('dana'))).toEqual({ folders: [] });

    // always lasts: the next turn reads there at once; forgetting it asks again
    must(w.assistant.send('assaf', 's2', id, msg('again')));
    const n = await w.runner.next();
    expect(await n.ask({ title: 'Read', options: OPTIONS, paths: ['/opt/specs/x.md'], toolKind: 'read' })).toBe('a');
    expect(must(w.assistant.forgetRead('assaf', '/opt/specs'))).toEqual({ folders: [] });
    expect(must(w.assistant.forgetRead('assaf', '/never'))).toEqual({ folders: [] });
    n.finish();
    await w.hub.when('turn.ended', n.call.turn);
    expect(w.clock.t).toBe(T0);
  });

  it('keeps always for the turn only, saying so, once the person allows as many folders as kept (AS16)', async () => {
    const { w, id } = setup();
    for (let i = 0; i < READ_GRANTS_MAX; i++) expect(w.store.grantRead('assaf', `/f/${String(i)}`, T0)).toBe(true);
    // a folder already kept is kept again
    expect(w.store.grantRead('assaf', '/f/0', T0)).toBe(true);
    must(w.assistant.send('assaf', 's1', id, msg('look')));
    const t = await w.runner.next();
    const read = t.ask({ title: 'Read', options: OPTIONS, paths: ['/full/a.md'], toolKind: 'read' });
    const q = await w.hub.when('question');
    if (q.type !== 'question') throw new Error('not a question');
    must(w.assistant.answer('assaf', 'a1', id, { question: q.question, option: 'always' }));
    expect(await read).toBe('a');
    expect(await w.hub.when('notice')).toMatchObject({ text: expect.stringContaining('/full is allowed for this turn only') as unknown });
    expect(await t.ask({ title: 'Read', options: OPTIONS, paths: ['/full/b.md'], toolKind: 'read' })).toBe('a');
    t.finish();
    await w.hub.when('turn.ended');
    expect(must(w.assistant.readGrants('assaf')).folders).toHaveLength(READ_GRANTS_MAX);
  });

  it('refuses a read outside the open folders, saying so, when the profile does not ask', async () => {
    const w = world({ profiles: { look: { description: 'Looks.', via: 'prompt', servers: [], needsRef: false, allow: [], reads: { folders: [], ask: false } } } });
    const id = must(w.assistant.create('assaf', 'k', { profile: 'look' })).id;
    must(w.assistant.send('assaf', 's1', id, msg('read /etc')));
    const t = await w.runner.next();
    expect(await t.ask({ title: 'Read', options: OPTIONS, paths: ['/var/log/x'], toolKind: 'read' })).toBe('r');
    expect(await w.hub.when('notice')).toMatchObject({ text: 'Refused a read outside the open folders: /var/log/x.' });
    t.finish();
    await w.hub.when('turn.ended');
  });

  it('keeps a tool server\'s calls with their server, tool and answer', async () => {
    const { w, id } = setup();
    must(w.assistant.send('assaf', 's1', id, msg('describe it')));
    const t = await w.runner.next();
    t.report({ kind: 'tool', call: 'c1', title: 'describe', status: 'completed', server: 'flowbench', tool: 'describe', result: '{"ok":true}' });
    expect(await w.hub.when('tool')).toMatchObject({ server: 'flowbench', tool: 'describe', result: '{"ok":true}' });
    t.finish();
    await w.hub.when('turn.ended');
  });
});
