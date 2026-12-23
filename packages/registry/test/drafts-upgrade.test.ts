/**
 * A format upgrade of the drafts in a store, once, at start (QA P13-4, assumption N7): opening a
 * document never writes, so drafts saved in an older format are brought up here. A project with
 * no draft change and every published version are left as they are; a draft that differs from its
 * version only in format is that version again (REG64). A draft save takes the current format as
 * part of the person's own write (REG65).
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowDocument } from '@flowbench/contracts';
import { draftUpgradeLine } from '../src/index.js';
import { changed, doc, rig, type Rig } from './support.js';

const FIX = 'test-format';

/** The older format of these tests: the harness carries `legacy`; the upgrade drops it. */
const older = (d: WorkflowDocument): WorkflowDocument => ({ ...d, harness: { ...d.harness, legacy: true } });
function upgrade(d: WorkflowDocument): { doc: WorkflowDocument; what: string } | undefined {
  if (!('legacy' in d.harness)) return undefined;
  const { legacy: _dropped, ...harness } = d.harness;
  return { doc: { ...d, harness }, what: 'legacy dropped' };
}

async function project(r: Rig, id: string, v1: WorkflowDocument, draft?: WorkflowDocument): Promise<void> {
  await r.must('project.create', { project: id, name: id, doc: v1, note: 'Starting point' });
  if (draft) await r.must('draft.save', { project: id, expectedRevision: 1, doc: draft });
}

describe('upgrading the drafts of a store (REG64)', () => {
  it('resets a draft that differs only in format, upgrades a changed one, leaves the rest, once (REG64)', async () => {
    // made before the upgrade existed: kept as sent
    const r = rig({ upgrade: () => undefined });
    // the QA case: v1 in the older format, and a draft an earlier editor wrote on open (format only)
    await project(r, 'stray', older(doc()), doc());
    // a draft with a real change, still in the older format
    await project(r, 'edited', doc(), older(changed(doc(), 'mine')));
    // no draft change: left, even in the older format (rewriting it would show a change nobody made)
    await project(r, 'clean', older(doc()));
    const versionsBefore = await Promise.all(['stray', 'edited', 'clean'].map((p) => r.must('version.get', { project: p, version: 1 })));

    const now = rig({ store: r.store, upgrade, ids: 'later-' });
    const done = await now.registry.upgradeDrafts(FIX);
    expect(done).toEqual([
      { project: 'edited', outcome: 'upgraded', what: 'legacy dropped' },
      { project: 'stray', outcome: 'reset', what: 'already in the current format' },
    ]);
    expect((await r.must('project.get', { project: 'stray' })).draftChanged).toBe(false);
    expect((await r.must('draft.get', { project: 'stray' })).doc).toEqual(older(doc()));
    expect((await r.must('project.get', { project: 'edited' })).draftChanged).toBe(true);
    expect((await r.must('draft.get', { project: 'edited' })).doc).toEqual(changed(doc(), 'mine'));
    expect((await r.must('draft.get', { project: 'clean' })).doc).toEqual(older(doc()));
    // published versions are frozen
    expect(await Promise.all(['stray', 'edited', 'clean'].map((p) => r.must('version.get', { project: p, version: 1 })))).toEqual(versionsBefore);
    const events = (await r.must('events.read', { after: 0, limit: 100 })).items.slice(-2).map((e) => e.type);
    expect(events).toEqual(['DraftSaved', 'DraftReset']);
    expect(done.map((u) => draftUpgradeLine(FIX, u))[1]).toBe("Registry: test-format: project stray's draft differed from the version it started from only in format; it is that version again.");

    // once: recorded, so the next start does nothing
    expect(JSON.parse((await r.store.fixDone(FIX)) ?? '{}')).toMatchObject({ drafts: done });
    expect(await now.registry.upgradeDrafts(FIX)).toEqual([]);
  });
});

describe('a draft save takes the current format (REG65)', () => {
  it('a real change on an older-format version is kept in the current format, and one only in format is no change (REG65)', async () => {
    const before = rig({ upgrade: () => undefined });
    await project(before, 'p', older(doc()));
    const r = rig({ store: before.store, upgrade, ids: 'later-' });
    // the person's first real change: saved upgraded, as part of that write
    await r.must('draft.save', { project: 'p', expectedRevision: 1, doc: older(changed(doc(), 'mine')) });
    expect((await r.must('draft.get', { project: 'p' })).doc).toEqual(changed(doc(), 'mine'));
    expect((await r.must('project.get', { project: 'p' })).draftChanged).toBe(true);
    // changed back: the draft equals v1 in the current format, so it is v1 and no change
    await r.must('draft.save', { project: 'p', expectedRevision: 2, doc: doc() });
    expect((await r.must('project.get', { project: 'p' })).draftChanged).toBe(false);
    expect((await r.must('draft.get', { project: 'p' })).doc).toEqual(older(doc()));
    // v1 itself is frozen
    expect((await r.must('version.get', { project: 'p', version: 1 })).doc).toEqual(older(doc()));
  });
});
