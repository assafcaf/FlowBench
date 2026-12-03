/** What the Library keeps and answers (docs/library-spec.md §2–§3). */
import { describe, expect, it } from 'vitest';
import { changed, entity, hashOf, plugin, refused, rig } from './support.js';

const create = (r: ReturnType<typeof rig>, kind: 'agent' | 'rule' | 'plugin' | 'script' = 'agent', name = 'architect', note = 'first') =>
  r.must('entity.create', { kind, definition: kind === 'plugin' ? plugin(name) : entity(kind, name), note }, { person: 'assaf' });

describe('an entity', () => {
  it('is made with v1 holding its definition, at revision 1 (LIB1)', async () => {
    const r = rig();
    const s = await create(r);
    expect(s).toMatchObject({ kind: 'agent', name: 'architect', revision: 1, latest: 1, hash: hashOf(entity('agent', 'architect')), createdAt: '2026-12-02T09:00:00.000Z' });
    expect(s.description).toBe(entity('agent', 'architect')['description']);
    const v = await r.must('entity.version', { kind: 'agent', name: 'architect', version: 1 });
    expect(v).toMatchObject({ version: 1, note: 'first', by: 'assaf', judge: 'test judge 1.0' });
    expect(v.definition).toEqual(entity('agent', 'architect'));
    expect(await r.must('entity.get', { kind: 'agent', name: 'architect' })).toEqual({ ...s, definition: entity('agent', 'architect') });
  });

  it('comes back with every field as sent, in its order; its hash is over canonical JSON (LIB2)', async () => {
    const r = rig();
    const d = { name: 'odd', description: 'Keeps its fields', zeta: { b: 1, a: [true, null] }, alpha: 'x' };
    const s = await r.must('entity.create', { kind: 'script', definition: d, note: '' });
    const got = await r.must('entity.get', { kind: 'script', name: 'odd' });
    expect(Object.keys(got.definition)).toEqual(Object.keys(d));
    expect(got.definition).toEqual(d);
    expect(s.hash).toBe(hashOf({ alpha: 'x', description: 'Keeps its fields', name: 'odd', zeta: { a: [true, null], b: 1 } }));
  });

  it('shows its description, or a rule its text, on one line and cut to its bound (LIB3)', async () => {
    const r = rig();
    const rule = await create(r, 'rule', 'minimal-ui');
    expect(rule.description).toBe(entity('rule', 'minimal-ui')['text']);
    const long = await r.must('entity.create', { kind: 'script', definition: { name: 'long', description: `a\n  b ${'c'.repeat(600)}` }, note: '' });
    expect(long.description).toHaveLength(500);
    expect(long.description.startsWith('a b c')).toBe(true);
    expect(long.description.endsWith('…')).toBe(true);
    const none = await r.must('entity.create', { kind: 'script', definition: { name: 'bare' }, note: '' });
    expect(none.description).toBe('');
  });

  it('lists in name order, one kind at a time, a page at a time (LIB4)', async () => {
    const r = rig();
    for (const n of ['reviewer', 'architect', 'researcher', 'implementer']) await create(r, 'agent', n);
    await create(r, 'rule', 'minimal-ui');
    const first = await r.must('entity.list', { kind: 'agent', limit: 3 });
    expect(first.items.map((e) => e.name)).toEqual(['architect', 'implementer', 'researcher']);
    expect(first.next).toBe('researcher');
    const second = await r.must('entity.list', { kind: 'agent', after: first.next, limit: 3 });
    expect(second).toEqual({ items: [expect.objectContaining({ name: 'reviewer' })] });
    expect((await r.must('entity.list', { kind: 'rule' })).items.map((e) => e.name)).toEqual(['minimal-ui']);
    expect(await r.must('entity.list', { kind: 'skill' })).toEqual({ items: [] });
  });
});

describe('publish', () => {
  it('freezes the definition as the next number, with who and why; earlier versions never change (LIB5)', async () => {
    const r = rig();
    await create(r);
    const v2 = await r.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'Designs the change'), note: 'shorter' }, { person: 'dana' });
    expect(v2).toMatchObject({ version: 2, note: 'shorter', by: 'dana', hash: hashOf(changed(entity('agent', 'architect'), 'Designs the change')) });
    const now = await r.must('entity.get', { kind: 'agent', name: 'architect' });
    expect(now).toMatchObject({ revision: 2, latest: 2, description: 'Designs the change', hash: v2.hash });
    expect((await r.must('entity.version', { kind: 'agent', name: 'architect', version: 1 })).definition).toEqual(entity('agent', 'architect'));
    const by = await r.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 2, definition: entity('agent', 'architect'), note: 'back' });
    expect(by).toMatchObject({ version: 3, by: 'test' });
  });

  it('is refused when the definition equals the newest version (LIB6, L11)', async () => {
    const r = rig();
    await create(r);
    const e = await refused(r.send('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: { ...entity('agent', 'architect') }, note: '' }));
    expect(e).toMatchObject({ code: 'refused', message: 'v1 of the agent architect already holds this definition. Change something first.' });
  });

  it('never renames: the definition keeps the entity name (LIB7)', async () => {
    const r = rig();
    await create(r);
    const e = await refused(r.send('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: entity('agent', 'reviewer'), note: '' }));
    expect(e.code).toBe('invalid');
    expect(e.message).toContain('definition.name is "reviewer", but this publishes the agent "architect"');
  });

  it('lists versions newest first a page at a time, and names the newest when a number is missing (LIB8)', async () => {
    const r = rig();
    await create(r);
    for (let i = 2; i <= 4; i++) await r.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: i - 1, definition: changed(entity('agent', 'architect'), `v${String(i)}`), note: `v${String(i)}` });
    const first = await r.must('entity.versions', { kind: 'agent', name: 'architect', limit: 3 });
    expect(first.items.map((v) => v.version)).toEqual([4, 3, 2]);
    expect(first.next).toBe(2);
    expect((await r.must('entity.versions', { kind: 'agent', name: 'architect', before: 2 })).items.map((v) => v.version)).toEqual([1]);
    const e = await refused(r.send('entity.version', { kind: 'agent', name: 'architect', version: 9 }));
    expect(e).toMatchObject({ code: 'not_found', message: 'The agent architect has no v9; its newest is v4.' });
  });
});

describe('retire', () => {
  it('leaves every list and search, answers not_found, keeps its versions and its name (LIB9, L8)', async () => {
    const r = rig();
    await create(r);
    expect(await r.must('entity.retire', { kind: 'agent', name: 'architect', expectedRevision: 1 })).toEqual({ kind: 'agent', name: 'architect', revision: 2 });
    expect(await r.must('entity.list', { kind: 'agent' })).toEqual({ items: [] });
    expect(await r.must('find.entities', { query: 'architect' })).toEqual({ items: [] });
    const gone = await refused(r.send('entity.get', { kind: 'agent', name: 'architect' }));
    expect(gone.code).toBe('not_found');
    expect(gone.message).toMatch(/^The agent architect was retired on 2026-12-02T/);
    expect((await r.must('entity.version', { kind: 'agent', name: 'architect', version: 1 })).definition).toEqual(entity('agent', 'architect'));
    expect((await r.must('entity.versions', { kind: 'agent', name: 'architect' })).items).toHaveLength(1);
    const again = await refused(r.send('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' }));
    expect(again.code).toBe('refused');
    expect(again.message).toContain('names are never reused');
    const twice = await refused(r.send('entity.retire', { kind: 'agent', name: 'architect', expectedRevision: 2 }));
    expect(twice.code).toBe('not_found');
  });

  it('a name is one per kind: the same name in another kind is another entity (LIB10)', async () => {
    const r = rig();
    await r.must('entity.create', { kind: 'artifact', definition: { name: 'review', description: 'A review', format: 'markdown' }, note: '' });
    await r.must('entity.create', { kind: 'script', definition: { name: 'review', description: 'Runs a review', runtime: 'bash', body: 'true' }, note: '' });
    expect((await r.must('entity.get', { kind: 'artifact', name: 'review' })).description).toBe('A review');
    expect((await r.must('entity.get', { kind: 'script', name: 'review' })).description).toBe('Runs a review');
  });
});

describe('match', () => {
  it('says which version of the live entity holds a definition, if any (LIB11)', async () => {
    const r = rig();
    const a = entity('agent', 'architect');
    expect(await r.must('entity.match', { kind: 'agent', definition: a })).toEqual({ kind: 'agent', name: 'architect', hash: hashOf(a) });
    await create(r);
    expect(await r.must('entity.match', { kind: 'agent', definition: a })).toEqual({ kind: 'agent', name: 'architect', hash: hashOf(a), latest: 1, version: 1 });
    await r.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(a, 'newer'), note: '' });
    expect(await r.must('entity.match', { kind: 'agent', definition: a })).toMatchObject({ latest: 2, version: 1 });
    const local = changed(a, 'changed in a project');
    expect(await r.must('entity.match', { kind: 'agent', definition: local })).toEqual({ kind: 'agent', name: 'architect', hash: hashOf(local), latest: 2 });
    await r.must('entity.retire', { kind: 'agent', name: 'architect', expectedRevision: 2 });
    expect(await r.must('entity.match', { kind: 'agent', definition: a })).toEqual({ kind: 'agent', name: 'architect', hash: hashOf(a) });
  });

  it('proves the definition it is asked about (LIB12)', async () => {
    const r = rig();
    const e = await refused(r.send('entity.match', { kind: 'agent', definition: { name: 'x', deep: JSON.parse(`${'['.repeat(40)}${']'.repeat(40)}`) as unknown } }));
    expect(e.code).toBe('invalid');
    expect(e.message).toContain('entity.match: definition.deep');
  });
});

describe('the judge', () => {
  it('refuses a definition that is not a valid entity, naming its problems, and writes nothing (LIB13)', async () => {
    const r = rig();
    const e = await refused(r.send('entity.create', { kind: 'agent', definition: changed(entity('agent', 'architect'), 'broken model'), note: '' }));
    expect(e).toMatchObject({ code: 'invalid', message: 'entity.create: the agent architect is not valid. model: Problem 1.', details: { problems: [{ message: 'Problem 1.', where: 'model' }] } });
    expect(await r.must('events.read', { after: 0 })).toEqual({ items: [], last: 0 });
    await create(r);
    const p = await refused(r.send('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'broken'), note: '' }));
    expect(p.code).toBe('invalid');
    expect((await r.must('entity.get', { kind: 'agent', name: 'architect' })).revision).toBe(1);
  });

  it('names at most its bound of problems, and how many more there were (LIB14, L6)', async () => {
    const { testJudge } = await import('./support.js');
    const r = rig({ judge: testJudge(70) });
    const e = await refused(r.send('entity.create', { kind: 'skill', definition: { name: 's', description: 'broken' }, note: '' }));
    expect(e.message).toContain('(and 49 more)');
    const problems = e.details?.['problems'];
    expect(Array.isArray(problems) ? problems.length : 0).toBe(50);
    expect(Array.isArray(problems) ? problems.at(-1) : undefined).toEqual({ message: 'And 21 more problems.' });
    const two = await refused(rig({ judge: testJudge(2) }).send('entity.create', { kind: 'skill', definition: { name: 's', description: 'broken' }, note: '' }));
    expect(two.message).toBe('entity.create: the skill s is not valid. model: Problem 1. (and 1 more)');
  });

  it('is asked once per command, never by a query (LIB15)', async () => {
    const r = rig();
    await create(r);
    expect(r.judge.calls).toBe(1);
    await r.must('entity.match', { kind: 'agent', definition: entity('agent', 'architect') });
    await r.must('entity.get', { kind: 'agent', name: 'architect' });
    expect(r.judge.calls).toBe(1);
  });
});

describe('events', () => {
  it('one stream, seq 1, 2, 3 … with no gaps, each one a contract event (LIB16, L13)', async () => {
    const r = rig();
    await create(r);
    await create(r, 'plugin', 'jira');
    await r.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'x'), note: '' });
    await r.must('entity.retire', { kind: 'plugin', name: 'jira', expectedRevision: 1 });
    const all = await r.must('events.read', { after: 0 });
    expect(all.items.map((e) => [e.seq, e.type, e.body.kind, e.body.name, e.body.revision])).toEqual([
      [1, 'EntityCreated', 'agent', 'architect', 1],
      [2, 'EntityCreated', 'plugin', 'jira', 1],
      [3, 'EntityPublished', 'agent', 'architect', 2],
      [4, 'EntityRetired', 'plugin', 'jira', 2],
    ]);
    expect(all.last).toBe(4);
    expect(new Set(all.items.map((e) => e.id)).size).toBe(4);
    expect(await r.must('events.read', { after: 2, limit: 1 })).toEqual({ items: [all.items[2]], last: 3 });
    expect(await r.must('events.read', { after: 4 })).toEqual({ items: [], last: 4 });
  });
});
