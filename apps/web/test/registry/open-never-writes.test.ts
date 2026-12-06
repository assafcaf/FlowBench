/**
 * Opening a document never writes (QA P13-4): Edit on a version saved in an older format makes no
 * draft change and sends nothing to the Registry. What the app works out (ADR-0052's names and
 * ports) is compared as shown, so it is never a change. A new project is where an older file is
 * upgraded, once, and v1's note says so.
 */
import { describe, expect, it } from 'vitest';
import { adoptDerived, withStepNames } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import example from '../../../../examples/pad-like/workflow.json';
import { createEditor, installEditor } from '../../src/store/editor';
import { draftChanges } from '../../src/store/persist';
import { registryClient } from '../../src/registry/client';
import * as P from '../../src/store/projects';
import { inProcess } from './support';

/** The example as a file saved before ADR-0052: every block stores the name it shows. */
const older = (): WorkflowFile => structuredClone(withStepNames(example as unknown as WorkflowFile));

describe('a version saved in an older format', () => {
  it('stores what the app now works out (the case QA opened)', () => {
    const r = adoptDerived(older());
    expect(r.names + r.ports).toBeGreaterThan(0);
  });

  it('Edit opens a draft with no change and writes nothing to the Registry', async () => {
    const r = inProcess();
    const client = registryClient(r.transport);
    P.setRegistryClient(client);
    // entered as it is (as an import or an older app did), not through the app's New project
    const { project } = await client.createProject(undefined, 'Older', older(), 'as imported');
    const loaded = await P.readProject(project);
    const store = createEditor(loaded.doc, { draft: loaded.draft, requireDraft: true });
    installEditor(store);
    const stop = P.syncRegistry(store, loaded, 0);
    try {
      const before = r.sent.length;
      store.getState().startDraft();
      await P.flushRegistry();
      const st = store.getState();
      expect(st.draft).not.toBeNull();
      expect(st.doc).toBe(loaded.doc);
      expect(draftChanges(loaded.versions[0]?.doc ?? loaded.doc, st.doc)).toEqual([]);
      expect(r.sent.slice(before).map((x) => x.type)).toEqual([]);
      expect((await client.getProject(project)).draftChanged).toBe(false);
      // a real change makes the draft; changing it back leaves none (the canonical hash)
      const was = st.doc.harness.description;
      store.getState().edit((d) => void (d.harness.description = 'changed'));
      await P.flushRegistry();
      expect((await client.getProject(project)).draftChanged).toBe(true);
      store.getState().edit((d) => void (d.harness.description = was));
      await P.flushRegistry();
      expect((await client.getProject(project)).draftChanged).toBe(false);
      expect(draftChanges(loaded.doc, store.getState().doc)).toEqual([]);
    } finally {
      stop();
    }
  });

  it('a stored name equal to the one the block shows is no change', () => {
    const d = older();
    const derived = structuredClone(d);
    adoptDerived(derived);
    expect(draftChanges(d, derived)).toEqual([]);
    expect(draftChanges(derived, d)).toEqual([]);
  });

  it('New project upgrades it once, where it enters the Registry, and v1 says so', async () => {
    const r = inProcess();
    const client = registryClient(r.transport);
    P.setRegistryClient(client);
    const id = await P.createProject('Upgraded', older());
    if (!id) throw new Error('not made');
    const v1 = await client.getVersion(id, 1);
    const upgraded = older();
    adoptDerived(upgraded);
    expect(v1.doc).toEqual(upgraded);
    expect(v1.note).toMatch(/^Starting point\. Upgraded to the current format: \d+ block names? and \d+ port lists? the app now works out were dropped\.$/);
  });
});
