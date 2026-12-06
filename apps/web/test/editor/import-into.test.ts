/** "Import workflow into this project" (authoring QA 9): the import is a draft edit; Undo takes it back. */
import { describe, expect, it } from 'vitest';
import { createEditor, installEditor } from '../../src/store/editor';
import { exampleDoc } from '../../src/store/persist';
import { applyImport, importSaid } from '../../src/store/importInto';
import { asShown } from '../../src/store/names';

describe('import into this project', () => {
  it('needs an open draft, adds the workflows, and Undo takes it back', () => {
    const store = createEditor(exampleDoc(), { draft: null, requireDraft: true });
    installEditor(store);
    const incoming = exampleDoc();
    expect(applyImport(incoming, new Map())).toBeUndefined();
    store.getState().startDraft();
    const before = store.getState().doc;
    const r = applyImport(incoming, new Map());
    expect(r).toBeDefined();
    if (!r) return;
    const after = store.getState().doc;
    expect(after.workflows).toHaveLength(before.workflows.length * 2);
    expect(after.root).toBe(before.root);
    expect(after.library).toEqual(before.library);
    expect(asShown(after).workflows.map((w) => w.id)).toContain(r.root);
    expect(importSaid(r, 'pad.json')).toBe(`Imported pad.json into this project: ${String(before.workflows.length)} workflows, ${String(r.same.length)} already here.`);
    store.getState().undo();
    expect(store.getState().doc).toEqual(before);
  });
});
