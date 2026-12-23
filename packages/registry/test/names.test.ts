/**
 * Names the old publish overwrote (tech lead, 2026-12-06): before registry/1.2 the web app renamed a
 * project after its harness name right after each publish. `restoreNames` gives back the name it
 * had before, once per store, and never touches a name a person set (REG63, G19).
 */
import { describe, expect, it } from 'vitest';
import { RESTORE_NAMES, SqliteRegistryStore, nameRestoreLine } from '../src/index.js';
import { changed, doc, rig, type Rig } from './support.js';

/** The old app's publish: save the draft, publish it, then rename the project to the version's harness name. */
async function oldPublish(r: Rig, project: string, text: string): Promise<void> {
  const p = await r.must('project.get', { project });
  const d = changed(doc(), text);
  const s = await r.must('draft.save', { project, expectedRevision: p.revision, doc: d });
  await r.must('version.publish', { project, expectedRevision: s.revision, note: text });
  await r.must('project.rename', { project, expectedRevision: s.revision + 1, name: d.harness.name.trim() });
}

const nameOf = async (r: Rig, project: string): Promise<string> => (await r.must('project.get', { project })).name;
const eventCount = async (r: Rig): Promise<number> => (await r.must('events.read', { after: 0, limit: 100 })).items.length;

describe('names an old publish overwrote (REG63)', () => {
  it('are given back once, as a rename caused by the one it undoes, and said (REG63)', async () => {
    const r = rig();
    await r.must('project.create', { project: 'spec-to-deployed-tracked', name: 'spec to deployed tracked', doc: doc(), note: 'Starting point' });
    await oldPublish(r, 'spec-to-deployed-tracked', 'two');
    expect(await nameOf(r, 'spec-to-deployed-tracked')).toBe('mini');

    const done = await r.registry.restoreNames();
    expect(done).toEqual([{ project: 'spec-to-deployed-tracked', from: 'mini', to: 'spec to deployed tracked', outcome: 'restored' }]);
    expect(await nameOf(r, 'spec-to-deployed-tracked')).toBe('spec to deployed tracked');
    const events = (await r.must('events.read', { after: 0, limit: 100 })).items;
    const undone = events.findLast((e) => e.type === 'ProjectRenamed' && e.body.name === 'mini');
    expect(events.at(-1)).toMatchObject({ type: 'ProjectRenamed', causation: undone?.id, body: { name: 'spec to deployed tracked' } });
    expect(done.map(nameRestoreLine)).toEqual(['Registry: restored project spec-to-deployed-tracked: "mini" was its harness name, set by an old publish; its name before was "spec to deployed tracked".']);

    // Once: recorded in the store, so the next start reads nothing and writes nothing.
    expect(JSON.parse((await r.store.fixDone(RESTORE_NAMES)) ?? '{}')).toMatchObject({ names: done });
    const before = await eventCount(r);
    expect(await r.registry.restoreNames()).toEqual([]);
    expect(await eventCount(r)).toBe(before);
  });

  it('see through a result recorded between a publish and its rename: a result is not a change to the design', async () => {
    const r = rig();
    await r.must('project.create', { project: 'p', name: 'person named', doc: doc(), note: 'Starting point' });
    const p = await r.must('project.get', { project: 'p' });
    const d = changed(doc(), 'two');
    const s = await r.must('draft.save', { project: 'p', expectedRevision: p.revision, doc: d });
    await r.must('version.publish', { project: 'p', expectedRevision: s.revision, note: 'two' });
    await r.must('result.record', { project: 'p', version: 2, task: 't', trials: 1, successes: 1 });
    await r.must('project.rename', { project: 'p', expectedRevision: s.revision + 1, name: d.harness.name.trim() });
    expect(await r.registry.restoreNames()).toEqual([expect.objectContaining({ project: 'p', to: 'person named', outcome: 'restored' })]);
  });

  it('go back over publish-renames in a row to the name before the first', async () => {
    const r = rig();
    await r.must('project.create', { project: 'p', name: 'Mine', doc: doc(), note: 'Starting point' });
    await oldPublish(r, 'p', 'two');
    // A second old publish whose harness name changed meanwhile: a publish-rename again.
    const p = await r.must('project.get', { project: 'p' });
    const d = { ...changed(doc(), 'three'), harness: { ...doc().harness, name: 'ship' } };
    const s = await r.must('draft.save', { project: 'p', expectedRevision: p.revision, doc: d });
    await r.must('version.publish', { project: 'p', expectedRevision: s.revision, note: 'three' });
    await r.must('project.rename', { project: 'p', expectedRevision: s.revision + 1, name: 'ship' });

    expect(await r.registry.restoreNames()).toEqual([{ project: 'p', from: 'ship', to: 'Mine', outcome: 'restored' }]);
    expect(await nameOf(r, 'p')).toBe('Mine');
  });

  it('never touch a name a person set: a rename after the publish-rename, or one that follows no publish', async () => {
    const r = rig();
    await r.must('project.create', { project: 'later', name: 'Mine', doc: doc(), note: 'Starting point' });
    await oldPublish(r, 'later', 'two');
    const l = await r.must('project.get', { project: 'later' });
    await r.must('project.rename', { project: 'later', expectedRevision: l.revision, name: 'WorkoutTracker' });

    // The person typed the harness name in Project settings: their draft was saved first, so no publish comes just before.
    await r.must('project.create', { project: 'typed', name: 'Theirs', doc: doc(), note: 'Starting point' });
    const t = await r.must('draft.save', { project: 'typed', expectedRevision: 1, doc: changed(doc(), 'edit') });
    await r.must('project.rename', { project: 'typed', expectedRevision: t.revision, name: 'mini' });

    const before = await eventCount(r);
    expect(await r.registry.restoreNames()).toEqual([]);
    expect(await eventCount(r)).toBe(before);
    expect([await nameOf(r, 'later'), await nameOf(r, 'typed')]).toEqual(['WorkoutTracker', 'mini']);
  });

  it('keep the name when another live project uses the old one now, and leave duplicates as they are', async () => {
    const r = rig();
    await r.must('project.create', { project: 'a', name: 'ship', doc: doc(), note: 'Starting point' });
    await oldPublish(r, 'a', 'two'); // a: "ship" → "mini"
    await r.must('project.create', { project: 'b', name: 'Ship', doc: doc(), note: 'Starting point' });

    const done = await r.registry.restoreNames();
    expect(done).toEqual([{ project: 'a', from: 'mini', to: 'ship', outcome: 'inUse' }]);
    expect(nameRestoreLine(done[0] ?? { project: '', from: '', to: '', outcome: 'changed' })).toContain('another project uses now. Rename one in Project settings.');
    expect([await nameOf(r, 'a'), await nameOf(r, 'b')]).toEqual(['mini', 'Ship']);
  });

  it('leave a deleted project, and a project with no rename, as they are', async () => {
    const r = rig();
    await r.must('project.create', { project: 'gone', name: 'Gone', doc: doc(), note: 'Starting point' });
    await oldPublish(r, 'gone', 'two');
    const g = await r.must('project.get', { project: 'gone' });
    await r.must('project.delete', { project: 'gone', expectedRevision: g.revision });
    await r.must('project.create', { project: 'plain', name: 'Plain', doc: doc(), note: 'Starting point' });
    await oldPublish(r, 'plain', 'x'); // makes "mini"
    const p = await r.must('project.get', { project: 'plain' });
    await r.must('project.rename', { project: 'plain', expectedRevision: p.revision, name: 'Plain' });

    const before = await eventCount(r);
    expect(await r.registry.restoreNames()).toEqual([]);
    expect(await eventCount(r)).toBe(before);
  });

  it('opening a store writes no name: an upgrade never renames a project', async () => {
    const store = new SqliteRegistryStore(':memory:');
    const r = rig({ store });
    await r.must('project.create', { project: 'p', name: 'Mine', doc: doc(), note: 'Starting point' });
    await r.must('project.rename', { project: 'p', expectedRevision: 1, name: 'mini' }); // follows no publish
    expect(await r.registry.restoreNames()).toEqual([]);
    expect(await nameOf(r, 'p')).toBe('mini');
    const events = (await r.must('events.read', { after: 0, limit: 100 })).items;
    expect(events.map((e) => e.type)).toEqual(['ProjectCreated', 'ProjectRenamed']);
  });
});
