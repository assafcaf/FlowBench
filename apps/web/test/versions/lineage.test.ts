/** ADR-0065: what a version is compared with by default, and the branch it is on. */
import { describe, expect, it } from 'vitest';
import { exampleDoc, type SavedVersion } from '../../src/store/persist';
import { branchOf, compareBase } from '../../src/store/versions';

const v = (n: number, more: Partial<SavedVersion> = {}): SavedVersion => ({ id: `p@v${n}`, n, at: n, note: '', hash: `h${n}`, doc: exampleDoc(), verdict: { runnable: false, problems: [] }, ...more });

describe('a version’s lineage (ADR-0065)', () => {
  it('compares a version with its parent, else with the version before it, said as such', () => {
    const list = [v(4, { parent: 2, branch: 'explore' }), v(3, { parent: 2 }), v(2), v(1)];
    expect(compareBase(list, list[0]!)).toMatchObject({ v: { n: 2 }, parent: true });
    // a version from before parents were recorded: the one before it, not called its parent
    expect(compareBase(list, list[2]!)).toMatchObject({ v: { n: 1 }, parent: false });
    expect(compareBase(list, list[3]!)).toBeUndefined();
    // a parent no longer listed falls back too
    expect(compareBase([v(9, { parent: 5 }), v(8)], v(9, { parent: 5 }))).toMatchObject({ v: { n: 8 }, parent: false });
  });

  it('puts a version the Registry names no branch for on main', () => {
    expect(branchOf(v(1))).toBe('main');
    expect(branchOf(v(2, { branch: 'explore' }))).toBe('explore');
  });
});
