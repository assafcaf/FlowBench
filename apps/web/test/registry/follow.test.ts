/**
 * FLOW-120: a tab opened before a save elsewhere shows the save without a reload. The app is one
 * tab over the real Registry (in process); another tab or person writes through its own client,
 * and the browser's live host is a fake that hands the tab the Registry's events from the seq it
 * subscribed at, as the Gateway's `registry` topic does. One app, one Registry: the tests run in order.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { TopicFrame } from '@flowbench/gateway-client';
import { REGISTRY_TOPIC } from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import { createEditor, editor, installEditor } from '../../src/store/editor';
import { fromDoc, registryClient } from '../../src/registry/client';
import * as P from '../../src/store/projects';
import { versions } from '../../src/store/versions';
import { inProcess } from './support';

const r = inProcess();
const other = r.other();
const toast = () => editor().getState().ui.toast?.text ?? '';
const describe_ = (d: WorkflowFile) => d.harness.description;
const changed = (d: WorkflowFile, text: string): WorkflowFile => ({ ...d, harness: { ...d.harness, description: text } });

/** The browser's live host, faked: each reader gets the Registry's events after its seq when `deliver` is called. */
const readers: Array<{ topic: string; last: number; on: (f: TopicFrame) => void }> = [];
async function deliver(): Promise<void> {
  for (const reader of readers) {
    const page = await r.registry.handle({ id: 'x', type: 'events.read', v: 1, at: new Date().toISOString(), by: { client: 'gateway', person: 'test' }, body: { after: reader.last, limit: 100 } });
    if (!page.ok) throw new Error(page.error.message);
    for (const event of (page.value as { items: Array<{ seq: number }> }).items) {
      reader.last = event.seq;
      reader.on({ kind: 'event', seq: event.seq, event });
    }
  }
}
/** Everything the tab started is done: its writes and reads (the chain), and the list read. */
const settled = async (): Promise<void> => {
  await P.flushRegistry();
  await expect.poll(() => P.projects.getState().items.length).toBeGreaterThan(0);
};

let id = '';

beforeAll(async () => {
  P.setRegistryClient(registryClient(r.transport));
  // a project made before this tab opened
  id = (await other.createProject(undefined, 'Shared', changed((await import('../../src/store/persist')).exampleDoc(), 'v1'), 'first')).project;
  const { loaded, head } = await P.bootRegistry({ preferred: id });
  expect(head).toBe(1);
  const store = createEditor(loaded.doc, { draft: loaded.draft, requireDraft: true });
  installEditor(store);
  // autosave waits for flushRegistry: an edit stays unsaved until a test says otherwise
  P.syncRegistry(store, loaded, 1_000_000);
  P.followRegistry((topic, after, on) => {
    readers.push({ topic, last: after, on });
    return () => undefined;
  }, head);
  expect(readers.map((x) => [x.topic, x.last])).toEqual([[REGISTRY_TOPIC, 1]]);
});

describe('a change made elsewhere reaches an open tab (FLOW-120)', () => {
  it('a version saved in another tab shows in this one, with its versions, no reload', async () => {
    expect(describe_(editor().getState().doc)).toBe('v1');
    const d = await other.getDraft(id);
    const s = await other.saveDraft(id, d.revision, changed(fromDoc(d.doc), 'v2'));
    await other.publish(id, s.revision, 'second');
    await deliver();
    await settled();
    expect(describe_(editor().getState().doc)).toBe('v2');
    expect(editor().getState().draft).toBeNull();
    expect(versions.getState().list.map((v) => [v.n, v.note])).toEqual([
      [2, 'second'],
      [1, 'first'],
    ]);
    expect(toast()).toBe('');
  });

  it("this tab's own saves are not news: nothing is read again", async () => {
    const st = editor().getState();
    st.startDraft();
    st.edit((x) => void (x.harness.description = 'mine'));
    await P.flushRegistry();
    const reads = r.sent.filter((x) => x.type === 'draft.get').length;
    await deliver();
    await settled();
    expect(r.sent.filter((x) => x.type === 'draft.get').length).toBe(reads);
    expect(describe_(editor().getState().doc)).toBe('mine');
  });

  it("another tab's draft change shows in this tab's open draft, as one undo step; the Assistant's preview after it still counts as shown", async () => {
    const d = await other.getDraft(id);
    await other.saveDraft(id, d.revision, changed(fromDoc(d.doc), 'theirs'));
    await deliver();
    await settled();
    const st = editor().getState();
    expect(describe_(st.doc)).toBe('theirs');
    expect(st.draft).not.toBeNull();
    // the same change, announced by the Assistant after the Registry's event, is shown already
    expect(await P.showAssistantDraft('turn-1')).toBe(true);
    st.undo();
    expect(describe_(editor().getState().doc)).toBe('mine');
    st.redo();
    expect(describe_(editor().getState().doc)).toBe('theirs');
  });

  it('unsaved edits are kept when it changes elsewhere; Reload shows what the Registry holds', async () => {
    editor().getState().edit((x) => void (x.harness.description = 'unsaved'));
    const d = await other.getDraft(id);
    await other.saveDraft(id, d.revision, changed(fromDoc(d.doc), 'elsewhere'));
    await deliver();
    await expect.poll(toast).toContain('changed elsewhere');
    expect(describe_(editor().getState().doc)).toBe('unsaved');
    const reload = editor().getState().ui.toast?.action;
    expect(reload?.label).toBe('Reload');
    reload?.run();
    await expect.poll(() => describe_(editor().getState().doc)).toBe('elsewhere');
  });

  it('a project made, renamed or deleted elsewhere shows in the list (FLOW-121)', async () => {
    const made = (await other.createProject(undefined, 'Made elsewhere', changed(editor().getState().doc, 'x'), 'first')).project;
    await deliver();
    await expect.poll(() => P.projects.getState().items.some((p) => p.id === made)).toBe(true);
    await other.renameProject(made, 1, 'Renamed elsewhere');
    await deliver();
    await expect.poll(() => P.projects.getState().items.find((p) => p.id === made)?.name).toBe('Renamed elsewhere');
    await other.deleteProject(made, 2);
    await deliver();
    await expect.poll(() => P.projects.getState().items.some((p) => p.id === made)).toBe(false);
  });

  it('an event a newer Registry added still reads the list and the open project again', async () => {
    const reads = r.sent.filter((x) => x.type === 'project.list').length;
    const reader = readers[0];
    if (reader === undefined) throw new Error('no reader');
    reader.on({ kind: 'event', seq: reader.last + 1, event: { type: 'ProjectArchived', seq: reader.last + 1 } });
    reader.on({ kind: 'event', seq: reader.last + 2, event: 'not an event' });
    reader.on({ kind: 'link', state: 'open' });
    await expect.poll(() => r.sent.filter((x) => x.type === 'project.list').length).toBeGreaterThan(reads);
    await settled();
  });
});
