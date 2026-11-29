/** Library (expert review 2026-11-29): "+ New" names the entity first and opens the draft
 *  (editThen); "Used in" answers both directions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { referencedBy, referencesOf } from '../../src/library/EntityPage';
import { libraryRows, newInLibrary } from '../../src/library/LibraryList';
import { becomesOf, layersOf, neighbours, problemsOf } from '../../src/library/Relations';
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

  it('Used in draws the workflow in columns along its waking connections (loops left out)', () => {
    const doc = exampleDoc();
    const cols = layersOf(doc, 'ship').map((c) => c.map((s) => s.id));
    expect(cols[0]).toEqual(['start']);
    const col = (id: string) => cols.findIndex((c) => c.includes(id));
    expect(col('spec')).toBeLessThan(col('approve-spec'));
    expect(col('approve-spec')).toBeLessThan(col('plan'));
    expect(col('done')).toBe(cols.length - 1);
    const n = neighbours(doc, 'ship', 'plan');
    expect(n.before.map((s) => s.id)).toEqual(['approve-spec']);
    expect(n.after.map((s) => s.id)).toEqual(['build']);
  });

  it('the rail names the files an entity becomes, and the list counts Library-only uses', () => {
    const doc = exampleDoc();
    expect(becomesOf(doc, 'agent', 'planner')).toEqual(['.claude/agents/planner.md']);
    expect(becomesOf(doc, 'skill', 'write-plan')).toEqual(['.claude/skills/write-plan/SKILL.md']);
    const nmb = libraryRows(doc, 'script').find((r) => r.name === 'no-main-branch')!;
    expect(nmb.used).toBe(0);
    expect(nmb.refs).toBeGreaterThan(0);
    expect(problemsOf([{ rule: 'F1', level: 'error', message: 'x', at: { entity: { kind: 'agent', name: 'planner' } } }], 'agent', 'planner')).toHaveLength(1);
    expect(problemsOf([{ rule: 'F1', level: 'error', message: 'x', at: { entity: { kind: 'skill', name: 'planner' } } }], 'agent', 'planner')).toHaveLength(0);
  });
});
