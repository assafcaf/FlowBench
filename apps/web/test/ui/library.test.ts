/** Library (expert review 2026-11-29): "+ New" names the entity first and opens the draft
 *  (editThen); "Used in" answers both directions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { referencedBy, referencesOf } from '../../src/library/EntityPage';
import { newInLibrary } from '../../src/library/LibraryList';
import { createEditor, installEditor } from '../../src/store/editor';
import { exampleDoc } from '../../src/store/persist';

beforeEach(() => vi.stubGlobal('location', { hash: '' }));
afterEach(() => vi.unstubAllGlobals());

describe('Library', () => {
  it('New asks for a name: the entity is created under it, in a draft opened for it', () => {
    const st = createEditor(exampleDoc());
    installEditor(st);
    expect(st.getState().draft).toBeFalsy();
    newInLibrary('agent', 'Release Notes');
    expect(st.getState().draft).toBeTruthy();
    expect(st.getState().doc.library.agents.some((a) => a.name === 'release-notes')).toBe(true);
    expect(st.getState().doc.library.agents.some((a) => a.name.startsWith('new-agent'))).toBe(false);
    expect(location.hash).toContain('release-notes');
  });

  it('relations go both ways: what an agent uses, and who in the Library uses a skill', () => {
    const doc = exampleDoc();
    const out = referencesOf(doc, 'agent', 'planner');
    expect(out.some((r) => r.kind === 'skill' && r.name === 'write-plan')).toBe(true);
    expect(referencedBy(doc, 'skill', 'write-plan')).toEqual([{ kind: 'agent', name: 'planner', via: 'preloads it' }]);
  });
});
