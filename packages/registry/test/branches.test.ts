/**
 * ADR-0065: a version names the version it came from (`parent`) and the branch it is on. Branching
 * is starting the draft from a version; numbers stay one sequence per project.
 */
import { REGISTRY_LIMITS } from '@flowbench/contracts';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteRegistryStore } from '../src/index.js';
import type { WorkflowDocument } from '@flowbench/contracts';
import { changed, doc, rig, type Rig } from './support.js';

/** The older format of these tests (as drafts-upgrade.test.ts): the harness carries `legacy`; the upgrade drops it. */
const older = (d: WorkflowDocument): WorkflowDocument => ({ ...d, harness: { ...d.harness, legacy: true } });
function upgrade(d: WorkflowDocument): { doc: WorkflowDocument; what: string } | undefined {
  if (!('legacy' in d.harness)) return undefined;
  const { legacy: _dropped, ...harness } = d.harness;
  return { doc: { ...d, harness }, what: 'legacy dropped' };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const rev = async (r: Rig): Promise<number> => (await r.must('project.get', { project: 'm' })).revision;
async function save(r: Rig, text: string): Promise<void> {
  await r.must('draft.save', { project: 'm', expectedRevision: await rev(r), doc: changed(doc(), text) });
}
async function publish(r: Rig): Promise<number> {
  return (await r.must('version.publish', { project: 'm', expectedRevision: await rev(r), note: '' })).version;
}
async function reset(r: Rig, version: number, branch?: string) {
  return r.send('draft.reset', { project: 'm', expectedRevision: await rev(r), version, ...(branch === undefined ? {} : { branch }) });
}
const lines = async (r: Rig) => (await r.must('version.list', { project: 'm', limit: 100 })).items.map((v) => [v.version, v.parent, v.branch]);

/** A project `m`: v1, v2, v3 on main, each from the one before. */
async function three(r: Rig): Promise<void> {
  await r.must('project.create', { project: 'm', name: 'M', doc: doc(), note: 'first' });
  for (const t of ['two', 'three']) {
    await save(r, t);
    await publish(r);
  }
}

describe('version branches (ADR-0065)', () => {
  it('records each version’s parent and branch: main from the start, a new branch from any version, one number sequence (REG96)', async () => {
    const r = rig();
    await three(r);
    const b = await reset(r, 2, 'explore');
    expect(b.ok ? [b.value.basedOn, b.value.branch] : b).toEqual([2, 'explore']);
    expect((await r.must('draft.get', { project: 'm' })).branch).toBe('explore');
    await save(r, 'idea');
    expect(await publish(r)).toBe(4);
    await save(r, 'idea more');
    expect(await publish(r)).toBe(5);
    expect(await lines(r)).toEqual([
      [5, 4, 'explore'],
      [4, 2, 'explore'],
      [3, 2, 'main'],
      [2, 1, 'main'],
      [1, undefined, 'main'],
    ]);
    // the newest by number is still the project's latest, on whichever branch
    expect((await r.must('project.get', { project: 'm' })).latest).toBe(5);
    const published = (await r.must('events.read', { after: 0, limit: 100 })).items.filter((e) => e.type === 'VersionPublished').at(-1);
    expect(published?.body).toMatchObject({ version: 5, parent: 4, branch: 'explore' });
    const reset1 = (await r.must('events.read', { after: 0, limit: 100 })).items.find((e) => e.type === 'DraftReset');
    expect(reset1?.body).toMatchObject({ version: 2, branch: 'explore' });
  });

  it('continues a branch only from its head under its name, and without a name starts again on the version’s own branch (REG97)', async () => {
    const r = rig();
    await three(r);
    const fork = await reset(r, 2, 'main');
    expect(fork.ok ? undefined : [fork.error.code, fork.error.message]).toEqual(['refused', 'main is at v3, so it cannot start again from v2. Name a new branch, or start from v3.']);
    expect((await reset(r, 3, 'main')).ok).toBe(true);
    // no name: an older version of main, again on main (a revert, on purpose)
    expect((await reset(r, 1)).ok).toBe(true);
    await save(r, 'again');
    expect(await publish(r)).toBe(4);
    expect((await lines(r))[0]).toEqual([4, 1, 'main']);
    expect((await reset(r, 4, 'side')).ok).toBe(true);
    await save(r, 'side');
    await publish(r);
    // without a name, a version on a branch starts again on that branch
    const back = await reset(r, 5);
    expect(back.ok ? back.value.branch : back).toBe('side');
    const bad = await r.send('draft.reset', { project: 'm', expectedRevision: await rev(r), version: 5, branch: 'No Spaces' });
    expect(bad.ok ? undefined : bad.error.code).toBe('invalid');
  });

  it('refuses to publish a draft that holds exactly the version it started from (REG98)', async () => {
    const r = rig();
    await three(r);
    expect((await reset(r, 1, 'copy')).ok).toBe(true);
    const same = await r.send('version.publish', { project: 'm', expectedRevision: await rev(r), note: '' });
    expect(same.ok ? undefined : [same.error.code, same.error.message]).toEqual(['refused', 'The draft of m holds v1, the version it started from. Change something in the draft first.']);
    // a save that brings it back to its parent is no change from it either
    await save(r, 'x');
    await r.must('draft.save', { project: 'm', expectedRevision: await rev(r), doc: doc() });
    expect((await r.send('version.publish', { project: 'm', expectedRevision: await rev(r), note: '' })).ok).toBe(false);
  });

  it('refuses a new branch past the bound, naming the way on (REG99)', async () => {
    const r = rig();
    await three(r);
    // fill the bound straight in the store: 200 versions each on its own branch would be slow to publish
    const db = (r.store as unknown as { db: Database.Database }).db;
    const extra = REGISTRY_LIMITS.branches - 1;
    const row = db.prepare("SELECT * FROM versions WHERE project = 'm' AND version = 3").get() as Record<string, unknown>;
    const insert = db.prepare('INSERT INTO versions (project, version, hash, note, published_at, by_whom, compiler, runnable, compiled, doc, parent, branch) VALUES (@project, @version, @hash, @note, @published_at, @by_whom, @compiler, @runnable, @compiled, @doc, @parent, @branch)');
    for (let i = 0; i < extra; i++) insert.run({ ...row, version: 4 + i, parent: 3, branch: `b${String(i)}` });
    db.prepare("UPDATE projects SET latest = ?, latest_hash = ? WHERE project = 'm'").run(3 + extra, row['hash']);
    const full = await reset(r, 3, 'one-more');
    expect(full.ok ? undefined : [full.error.code, full.error.message]).toEqual(['refused', `m holds ${String(REGISTRY_LIMITS.branches)} branches, the most a project may hold, and branches are never deleted. Continue one of them, or make a new project from this draft.`]);
    // an existing branch still takes its head
    expect((await reset(r, 4, 'b0')).ok).toBe(true);
  });

  it('republishes a version on its own branch with it as the parent, and moves a draft holding it to that branch (REG100)', async () => {
    const r = rig();
    await three(r);
    expect((await reset(r, 2, 'explore')).ok).toBe(true);
    // the plan of v2 becomes unreadable, so it must be published again (ADR-0058, P7-2)
    const db = (r.store as unknown as { db: Database.Database }).db;
    const kept = JSON.parse((db.prepare("SELECT compiled FROM versions WHERE project = 'm' AND version = 2").get() as { compiled: string }).compiled) as { plan: { format: string } };
    kept.plan.format = 'flowbench.plan/v99';
    db.prepare("UPDATE versions SET compiled = ? WHERE project = 'm' AND version = 2").run(JSON.stringify(kept));
    await r.store.markRepublish({ project: 'm', version: 2, republish: 'plan-unreadable', problems: [{ message: 'Its plan is in a format this FlowBench cannot read.' }] });
    const v = await r.must('version.republish', { project: 'm', expectedRevision: await rev(r), version: 2 });
    expect([v.version, v.parent, v.branch]).toEqual([4, 2, 'main']);
    const d = await r.must('draft.get', { project: 'm' });
    expect([d.basedOn, d.branch]).toEqual([4, 'main']);
  });

  it('gives a store from before branches parent-less versions on main, and its draft on main (REG101)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-registry-branches-'));
    dirs.push(dir);
    const path = join(dir, 'registry.sqlite');
    const before = new SqliteRegistryStore(path);
    const r0 = rig({ store: before });
    await three(r0);
    before.close();
    // as a Registry from before branches left it: no parent or branch columns
    const db = new Database(path);
    db.exec('ALTER TABLE versions DROP COLUMN parent; ALTER TABLE versions DROP COLUMN branch; ALTER TABLE projects DROP COLUMN branch;');
    db.close();
    const r = rig({ store: new SqliteRegistryStore(path), ids: 'later-' });
    expect(await lines(r)).toEqual([
      [3, undefined, 'main'],
      [2, undefined, 'main'],
      [1, undefined, 'main'],
    ]);
    expect((await r.must('draft.get', { project: 'm' })).branch).toBe('main');
    await save(r, 'after');
    expect((await r.must('version.publish', { project: 'm', expectedRevision: await rev(r), note: '' })).parent).toBe(3);
    r.store.close();
  });

  it('imports versions with no parent, on main (REG102)', async () => {
    const r = rig();
    await r.must('project.import', { project: 'm', name: 'M', versions: [{ version: 2, at: '2026-12-01T09:00:00.000Z', note: '', doc: doc() }, { version: 5, at: '2026-12-01T10:00:00.000Z', note: '', doc: changed(doc(), 'later') }], draft: doc() });
    expect(await lines(r)).toEqual([
      [5, undefined, 'main'],
      [2, undefined, 'main'],
    ]);
  });

  it('judges a draft on a branch against its parent, not the newest, in the current format (REG103)', async () => {
    // made before the upgrade existed: every version in the older format
    const r = rig({ upgrade: () => undefined });
    await r.must('project.create', { project: 'm', name: 'M', doc: older(doc()), note: 'first' });
    for (const t of ['two', 'three']) {
      await r.must('draft.save', { project: 'm', expectedRevision: await rev(r), doc: older(changed(doc(), t)) });
      await publish(r);
    }
    expect((await reset(r, 2, 'explore')).ok).toBe(true);
    // an editor wrote v2 in the current format: no change but the format
    await r.must('draft.save', { project: 'm', expectedRevision: await rev(r), doc: changed(doc(), 'two') });
    const now = rig({ store: r.store, upgrade, ids: 'later-' });
    expect(await now.registry.upgradeDrafts('test-format')).toEqual([{ project: 'm', outcome: 'reset', what: 'already in the current format' }]);
    const d = await now.must('draft.get', { project: 'm' });
    expect([d.basedOn, d.branch, d.doc]).toEqual([2, 'explore', older(changed(doc(), 'two'))]);
    const last = (await now.must('events.read', { after: 0, limit: 100 })).items.at(-1);
    expect(last?.type === 'DraftReset' ? last.body : last).toMatchObject({ version: 2, branch: 'explore' });
    // a save of v2 in the current format keeps v2 itself, and publishing it is refused
    await now.must('draft.save', { project: 'm', expectedRevision: await rev(now), doc: changed(doc(), 'two') });
    expect((await now.must('draft.get', { project: 'm' })).doc).toEqual(older(changed(doc(), 'two')));
    const same = await now.send('version.publish', { project: 'm', expectedRevision: await rev(now), note: '' });
    expect(same.ok ? undefined : same.error.message).toBe('The draft of m holds v2, the version it started from. Change something in the draft first.');
    // the newest, v3, in the current format: refused as a copy of it
    await now.must('draft.save', { project: 'm', expectedRevision: await rev(now), doc: changed(doc(), 'three') });
    const copy = await now.send('version.publish', { project: 'm', expectedRevision: await rev(now), note: '' });
    expect(copy.ok ? undefined : copy.error.message).toBe('v3 of m already holds this draft. Change something in the draft first.');
  });
});
