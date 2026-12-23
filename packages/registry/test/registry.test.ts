/** The Registry's commands and queries, end to end over its SQLite store (docs/registry-spec.md §3, §4). */
import { RegistryEvent, checkRunPlan } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { hashText } from '../src/index.js';
import { changed, doc, hashOf, rig } from './support.js';

const create = (r: ReturnType<typeof rig>, project = 'mini', d = doc()) => r.must('project.create', { project, name: project === 'mini' ? 'Mini' : `Mini ${project}`, doc: d, note: 'Starting point' }, { person: 'assaf' });

describe('a project', () => {
  it('is made with v1 holding its document and a draft that starts there (REG1)', async () => {
    const r = rig();
    const p = await create(r);
    expect(p).toEqual({ project: 'mini', name: 'Mini', revision: 1, latest: 1, basedOn: 1, draftChanged: false, branch: 'main', createdAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T09:00:00.000Z' });
    const v1 = await r.must('version.get', { project: 'mini', version: 1 });
    expect(v1).toMatchObject({ version: 1, note: 'Starting point', by: 'assaf', runnable: true, hash: hashOf(doc()), problems: [] });
    expect(v1.doc).toEqual(doc());
    const draft = await r.must('draft.get', { project: 'mini' });
    expect(draft).toMatchObject({ revision: 1, basedOn: 1, hash: v1.hash });
    expect(draft.doc).toEqual(doc());
  });

  it('gives back each document with every value as sent; the outer five fields first, then the rest in their order (REG2)', async () => {
    const r = rig();
    const d = doc();
    const reordered = { params: d['params'], extra: { b: 1, a: 2 }, root: d.root, workflows: d.workflows, library: d.library, harness: d.harness, format: d.format };
    await create(r, 'mini', reordered);
    const back = await r.must('draft.get', { project: 'mini' });
    expect(back.doc).toEqual(reordered);
    expect(Object.keys(back.doc)).toEqual(['format', 'harness', 'library', 'workflows', 'root', 'params', 'extra']);
    expect(JSON.stringify(back.doc['extra'])).toBe('{"b":1,"a":2}');
    expect(back.hash).toBe(hashOf(reordered));
    expect(back.hash).not.toBe(hashOf(d));
  });

  it('is renamed, and lists in id order a page at a time (REG3)', async () => {
    const r = rig();
    for (const id of ['c', 'a', 'b']) await create(r, id);
    await r.must('project.rename', { project: 'b', expectedRevision: 1, name: 'Bee' });
    const first = await r.must('project.list', { limit: 2 });
    expect(first.items.map((p) => [p.project, p.name])).toEqual([
      ['a', 'Mini a'],
      ['b', 'Bee'],
    ]);
    expect(first.next).toBe('b');
    const second = await r.must('project.list', { after: 'b', limit: 2 });
    expect(second.items.map((p) => p.project)).toEqual(['c']);
    expect(second.next).toBeUndefined();
    expect((await r.must('project.list', {})).items).toHaveLength(3);
  });

  it('when deleted, leaves every list and answers not_found, and its versions are kept (REG4)', async () => {
    const r = rig();
    await create(r, 'a');
    await create(r, 'b');
    expect(await r.must('project.delete', { project: 'a', expectedRevision: 1 })).toEqual({ project: 'a', revision: 2 });
    expect((await r.must('project.list', {})).items.map((p) => p.project)).toEqual(['b']);
    expect((await r.must('catalog.list', {})).items.map((p) => p.project)).toEqual(['b']);
    for (const [type, body] of [
      ['project.get', { project: 'a' }],
      ['draft.get', { project: 'a' }],
      ['version.list', { project: 'a' }],
      ['version.get', { project: 'a', version: 1 }],
      ['version.plan', { project: 'a', version: 1 }],
    ] as const) {
      const g = await r.send(type, body);
      expect(g.ok ? 'ok' : g.error.code, type).toBe('not_found');
      if (!g.ok) expect(g.error.message).toContain('was deleted');
    }
    expect((await r.store.version('a', 1))?.hash).toBe(hashOf(doc()));
  });
});

describe('the draft', () => {
  it('saves only from the revision it was read at, and every save adds one (REG5)', async () => {
    const r = rig();
    await create(r);
    const s = await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'one') });
    expect(s).toMatchObject({ revision: 2, latest: 1, basedOn: 1, draftChanged: true });
    const again = await r.send('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'two') });
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.error).toMatchObject({ code: 'conflict', retryable: false, details: { revision: 2 } });
      expect(again.error.message).toContain('you read revision 1, it is now at 2');
    }
    expect((await r.must('draft.get', { project: 'mini' })).doc.harness['description']).toBe('one');
  });

  it('a save that changes nothing writes nothing (REG6, G14)', async () => {
    const r = rig();
    await create(r);
    const before = await r.must('events.read', { after: 0 });
    const s = await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: doc() });
    expect(s.revision).toBe(1);
    expect((await r.must('events.read', { after: 0 })).items).toEqual(before.items);
  });

  it('resets to any version: discard, or start again from an earlier one (REG7)', async () => {
    const r = rig();
    await create(r);
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'two') });
    await r.must('version.publish', { project: 'mini', expectedRevision: 2, note: 'v2' });
    await r.must('draft.save', { project: 'mini', expectedRevision: 3, doc: changed(doc(), 'scratch') });
    const back = await r.must('draft.reset', { project: 'mini', expectedRevision: 4, version: 1 });
    expect(back).toMatchObject({ revision: 5, latest: 2, basedOn: 1, draftChanged: true });
    expect((await r.must('draft.get', { project: 'mini' })).doc).toEqual(doc());
    const discard = await r.must('draft.reset', { project: 'mini', expectedRevision: 5, version: 2 });
    expect(discard).toMatchObject({ basedOn: 2, draftChanged: false });
  });
});

describe('a version', () => {
  it('freezes the draft as the next number, with who and why (REG8)', async () => {
    const r = rig();
    await create(r);
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'two') });
    const v2 = await r.must('version.publish', { project: 'mini', expectedRevision: 2, note: 'Second' }, { person: 'dana' });
    expect(v2).toMatchObject({ project: 'mini', version: 2, note: 'Second', by: 'dana', runnable: true, hash: hashOf(changed(doc(), 'two')), compiler: r.definitions.compiler });
    expect(await r.must('project.get', { project: 'mini' })).toMatchObject({ revision: 3, latest: 2, basedOn: 2, draftChanged: false });
    // the draft moving on never changes a version
    await r.must('draft.save', { project: 'mini', expectedRevision: 3, doc: changed(doc(), 'three') });
    expect((await r.must('version.get', { project: 'mini', version: 2 })).doc.harness['description']).toBe('two');
    const list = await r.must('version.list', { project: 'mini' });
    expect(list.items.map((v) => v.version)).toEqual([2, 1]);
  });

  it('that does not compile is kept, not runnable, with its problems; Run gets a refusal (REG9, assaf 2026-12-02)', async () => {
    const r = rig();
    await create(r);
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'broken on purpose') });
    const v2 = await r.must('version.publish', { project: 'mini', expectedRevision: 2, note: 'WIP' });
    expect(v2.runnable).toBe(false);
    expect((await r.must('version.get', { project: 'mini', version: 2 })).problems).toEqual([{ message: 'Block Plan has no agent.', where: 'main.plan' }]);
    const plan = await r.send('version.plan', { project: 'mini', version: 2 });
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.error.code).toBe('refused');
      expect(plan.error.message).toBe('v2 of mini does not compile, so it cannot run. The first problem: Block Plan has no agent. Fix the draft and publish a new version.');
      expect(plan.error.details).toEqual({ problems: [{ message: 'Block Plan has no agent.', where: 'main.plan' }] });
    }
    const catalog = await r.must('catalog.list', {});
    expect(catalog.items[0]).toMatchObject({ project: 'mini', version: 2, runnable: false });
  });

  it('gives a run its plan, proven, with the hash and the root it pins (REG10)', async () => {
    const r = rig();
    await create(r, 'f', doc('feature'));
    const p = await r.must('version.plan', { project: 'f', version: 1 });
    expect(p).toMatchObject({ project: 'f', version: 1, hash: hashOf(doc('feature')), harness: hashText(`harness of feature by ${r.definitions.compiler}`), root: doc('feature').root });
    expect(checkRunPlan(p.plan, p.root).ok).toBe(true);
  });

  it('is refused when the draft equals the newest version (REG11, G11)', async () => {
    const r = rig();
    await create(r);
    const same = await r.send('version.publish', { project: 'mini', expectedRevision: 1, note: 'again' });
    expect(same.ok ? 'ok' : same.error.code).toBe('refused');
    if (!same.ok) expect(same.error.message).toContain('v1 of mini already holds this draft');
  });

  it('lists newest first a page at a time, and names the newest when a number is missing (REG12)', async () => {
    const r = rig();
    await create(r);
    for (let i = 2; i <= 5; i++) {
      await r.must('draft.save', { project: 'mini', expectedRevision: 2 * i - 3, doc: changed(doc(), `v${String(i)}`) });
      await r.must('version.publish', { project: 'mini', expectedRevision: 2 * i - 2, note: `v${String(i)}` });
    }
    const a = await r.must('version.list', { project: 'mini', limit: 2 });
    expect(a.items.map((v) => v.version)).toEqual([5, 4]);
    expect(a.next).toBe(4);
    const b = await r.must('version.list', { project: 'mini', before: 4, limit: 3 });
    expect(b.items.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(b.next).toBeUndefined();
    for (const type of ['version.get', 'version.plan'] as const) {
      const g = await r.send(type, { project: 'mini', version: 9 });
      expect(g.ok ? '' : g.error.message).toBe('mini has no v9; its newest is v5.');
    }
    const reset = await r.send('draft.reset', { project: 'mini', expectedRevision: 9, version: 9 });
    expect(reset.ok ? '' : reset.error.code).toBe('not_found');
  });
});

describe('import (the old app\'s browser storage, once)', () => {
  it('keeps each version\'s number, time and note, and the draft (REG13)', async () => {
    const r = rig();
    const p = await r.must('project.import', {
      project: 'old',
      name: 'Old',
      versions: [
        { version: 12, at: '2026-11-20T10:00:00.000Z', note: 'kept from v12', doc: doc() },
        { version: 14, at: '2026-11-21T10:00:00.000Z', note: 'broken one', doc: changed(doc(), 'broken') },
      ],
      draft: changed(doc(), 'unsaved'),
    });
    expect(p).toMatchObject({ revision: 1, latest: 14, basedOn: 14, draftChanged: true });
    const list = await r.must('version.list', { project: 'old' });
    expect(list.items.map((v) => [v.version, v.publishedAt, v.note, v.runnable])).toEqual([
      [14, '2026-11-21T10:00:00.000Z', 'broken one', false],
      [12, '2026-11-20T10:00:00.000Z', 'kept from v12', true],
    ]);
    const next = await r.must('version.publish', { project: 'old', expectedRevision: 1, note: 'first here' });
    expect(next.version).toBe(15);
  });

  it('is refused when numbers do not rise, and when the id is taken (REG14)', async () => {
    const r = rig();
    const bad = await r.send('project.import', { project: 'x', name: 'X', versions: [{ version: 3, at: '2026-11-20T10:00:00.000Z', note: '', doc: doc() }, { version: 3, at: '2026-11-20T10:00:00.000Z', note: '', doc: doc() }], draft: doc() });
    expect(bad.ok ? '' : bad.error.message).toBe('project.import: versions must rise strictly; v3 comes after v3.');
    await create(r, 'x');
    const taken = await r.send('project.import', { project: 'x', name: 'X', versions: [{ version: 1, at: '2026-11-20T10:00:00.000Z', note: '', doc: doc() }], draft: doc() });
    expect(taken.ok ? '' : taken.error.code).toBe('refused');
  });
});

describe('the catalog', () => {
  it('is every live project at its newest version, never the draft; nothing writes it (REG15)', async () => {
    const r = rig();
    await create(r, 'm', doc('mini'));
    await create(r, 'f', doc('feature'));
    await r.must('draft.save', { project: 'm', expectedRevision: 1, doc: changed(doc('mini'), 'draft only') });
    const c = await r.must('catalog.list', { limit: 1 });
    expect(c.items.map((e) => [e.project, e.version])).toEqual([['f', 1]]);
    expect(c.next).toBe('f');
    const rest = await r.must('catalog.list', { after: 'f' });
    expect(rest.items[0]?.doc).toEqual(doc('mini'));
  });
});

describe('events', () => {
  it('one stream, seq 1, 2, 3 … with no gaps, each one a contract event (REG16)', async () => {
    const r = rig();
    await create(r);
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'x') });
    await r.must('version.publish', { project: 'mini', expectedRevision: 2, note: '' });
    await r.must('draft.reset', { project: 'mini', expectedRevision: 3, version: 1 });
    await r.must('project.rename', { project: 'mini', expectedRevision: 4, name: 'M' });
    await r.must('project.delete', { project: 'mini', expectedRevision: 5 });
    await r.must('project.import', { project: 'old', name: 'Old', versions: [{ version: 1, at: '2026-11-20T10:00:00.000Z', note: '', doc: doc() }], draft: doc() });
    const all = await r.must('events.read', { after: 0 });
    expect(all.items.map((e) => [e.seq, e.type, e.body.revision])).toEqual([
      [1, 'ProjectCreated', 1],
      [2, 'DraftSaved', 2],
      [3, 'VersionPublished', 3],
      [4, 'DraftReset', 4],
      [5, 'ProjectRenamed', 5],
      [6, 'ProjectDeleted', 6],
      [7, 'ProjectImported', 1],
    ]);
    for (const e of all.items) expect(RegistryEvent.safeParse(e).success).toBe(true);
    expect(all.last).toBe(7);
    const tail = await r.must('events.read', { after: 5, limit: 1 });
    expect(tail.items.map((e) => e.seq)).toEqual([6]);
    expect(tail.last).toBe(6);
    expect((await r.must('events.read', { after: 7 })).last).toBe(7);
  });

  it('every page names the head, where a reader of what comes next starts (G13, FLOW-120)', async () => {
    const r = rig();
    expect(await r.must('events.read', { after: 0, limit: 1 })).toEqual({ items: [], last: 0, head: 0 });
    await create(r);
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'x') });
    const first = await r.must('events.read', { after: 0, limit: 1 });
    expect([first.items.map((e) => e.seq), first.last, first.head]).toEqual([[1], 1, 2]);
    expect(await r.must('events.read', { after: 2 })).toEqual({ items: [], last: 2, head: 2 });
  });
});
