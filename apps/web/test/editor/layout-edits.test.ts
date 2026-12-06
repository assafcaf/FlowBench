/**
 * Tidy up keeps a decision's outcomes in the order its card draws them, gives a wire the room its
 * kind needs, and an edit moves only what comes after it (tech lead on #18/#20).
 */
import type { Connection, Slug, Workflow } from '@flowbench/schema';
import { blankStep } from '@flowbench/core';
import { describe, expect, it } from 'vitest';
import { COL_GAP, MARKED_GAP, pullLeft, pushRight, tidy, upstreamOf, widen, type Positions, type Size } from '../../src/canvas/layout';

const SIZE: Size = { width: 168, height: 60 };
const size = (): Size => SIZE;

let n = 0;
function wire(kind: Connection['kind'], from: string, to: string, fromPort?: string): Connection {
  n++;
  const c: Connection = { id: `c${String(n)}`, kind, from: { step: from }, to: { step: to } };
  if (kind !== 'after') {
    c.from.port = fromPort ?? 'out';
    c.to.port = 'in';
  }
  return c;
}

function flow(steps: Array<[Parameters<typeof blankStep>[0], string]>, connections: Connection[]): Workflow {
  return { id: 'main', name: 'Main', description: '', steps: steps.map(([k, id]) => blankStep(k, id, id)), connections };
}

const sizes = (wf: Workflow) => new Map<Slug, Size>(wf.steps.map((s) => [s.id, SIZE]));
const at = (pos: Positions, id: string) => {
  const p = pos[id];
  if (!p) throw new Error(`no place for ${id}`);
  return p;
};

describe('Tidy up', () => {
  it("lays a gate's outcomes out in the order its card draws them, so its wires never cross (#20)", () => {
    // "rework" was added before "ship": the order added must not put reject's block on top.
    const wf = flow(
      [['trigger', 'start'], ['gate', 'review'], ['agent', 'rework'], ['agent', 'ship'], ['end', 'done']],
      [wire('handoff', 'start', 'review'), wire('handoff', 'review', 'rework', 'reject'), wire('handoff', 'review', 'ship', 'approve'), wire('handoff', 'ship', 'done'), wire('handoff', 'rework', 'done')],
    );
    const pos = tidy(wf, sizes(wf));
    expect(at(pos, 'ship').x).toBe(at(pos, 'rework').x);
    expect(at(pos, 'ship').y).toBeLessThan(at(pos, 'rework').y);
  });

  it('a pass/fail script: pass above fail', () => {
    const wf = flow(
      [['trigger', 'start'], ['check', 'tests'], ['agent', 'fix'], ['agent', 'merge']],
      [wire('handoff', 'start', 'tests'), wire('handoff', 'tests', 'fix', 'fail'), wire('handoff', 'tests', 'merge', 'pass')],
    );
    const pos = tidy(wf, sizes(wf));
    expect(at(pos, 'merge').y).toBeLessThan(at(pos, 'fix').y);
  });

  it('a dispatch or message wire gets room for its mark and "+"; a hand-off the usual gap (#18)', () => {
    const wf = flow([['trigger', 'start'], ['agent', 'plan'], ['workflow', 'build'], ['end', 'done']], [wire('handoff', 'start', 'plan'), wire('dispatch', 'plan', 'build'), wire('handoff', 'build', 'done')]);
    const pos = tidy(wf, sizes(wf));
    expect(at(pos, 'plan').x - (at(pos, 'start').x + SIZE.width)).toBe(COL_GAP);
    expect(at(pos, 'build').x - (at(pos, 'plan').x + SIZE.width)).toBe(MARKED_GAP);
  });
});

describe('edits move only what comes after them', () => {
  // start → a → b → done in row 0; side, fed by start, in row 1 under a.
  const chain = () => {
    const wf = flow(
      [['trigger', 'start'], ['agent', 'a'], ['agent', 'b'], ['end', 'done'], ['agent', 'side']],
      [wire('handoff', 'start', 'a'), wire('handoff', 'a', 'b'), wire('handoff', 'b', 'done'), wire('handoff', 'start', 'side')],
    );
    const pos: Positions = { start: { x: 0, y: 0 }, a: { x: 232, y: 0 }, b: { x: 464, y: 0 }, done: { x: 696, y: 0 }, side: { x: 232, y: 200 } };
    return { wf, pos };
  };

  it('pushRight moves the block and what follows it; what comes before and beside stays put', () => {
    const { wf, pos } = chain();
    const moved = pushRight(wf, pos, size, 'b', 100, new Set(['a', ...upstreamOf(wf, 'a')]));
    expect([...moved].sort()).toEqual(['b', 'done']);
    expect(pos).toMatchObject({ start: { x: 0 }, a: { x: 232 }, b: { x: 564 }, done: { x: 796 }, side: { x: 232, y: 200 } });
  });

  it('a block that the moved ones would crowd moves along, with what follows it (bounded)', () => {
    const { wf, pos } = chain();
    // "late" is fed by side only, but sits in row 0 just right of done.
    wf.steps.push(blankStep('agent', 'late', 'late'));
    wf.connections.push(wire('handoff', 'side', 'late'));
    pos.late = { x: 928, y: 0 };
    pushRight(wf, pos, size, 'b', 100, new Set(['a', ...upstreamOf(wf, 'a')]));
    expect(at(pos, 'late').x).toBe(1028);
    expect(at(pos, 'side').x).toBe(232);
  });

  it('widen makes a new dispatch room for its mark by moving its receiver and what follows', () => {
    const { wf, pos } = chain();
    const ab = wf.connections.find((c) => c.from.step === 'a' && c.to.step === 'b');
    if (!ab) throw new Error('a → b');
    ab.kind = 'dispatch';
    widen(wf, pos, size, ab);
    expect(at(pos, 'b').x - (at(pos, 'a').x + SIZE.width)).toBe(MARKED_GAP);
    expect(at(pos, 'done').x).toBe(696 + MARKED_GAP - COL_GAP);
    expect(at(pos, 'a').x).toBe(232);
    // Already wide enough: nothing moves.
    const before = structuredClone(pos);
    widen(wf, pos, size, ab);
    expect(pos).toEqual(before);
  });

  it('pullLeft closes the room a deleted block leaves, only as far as the other wires in allow', () => {
    const { wf, pos } = chain();
    // a is deleted; start is now wired to b.
    wf.steps = wf.steps.filter((s) => s.id !== 'a');
    wf.connections = wf.connections.filter((c) => c.from.step !== 'a' && c.to.step !== 'a');
    wf.connections.push(wire('handoff', 'start', 'b'));
    delete pos.a;
    pullLeft(wf, pos, size, ['b'], SIZE.width + COL_GAP);
    expect(at(pos, 'b').x).toBe(232);
    expect(at(pos, 'done').x).toBe(464);
    expect(at(pos, 'side').x).toBe(232);
  });

  it('pullLeft keeps the room of a wire in from a block that does not move', () => {
    const { wf, pos } = chain();
    // b also takes side's work: side does not move, so b stays where side's wire still fits.
    wf.connections.push(wire('handoff', 'side', 'b'));
    pos.side = { x: 200, y: 200 };
    wf.steps = wf.steps.filter((s) => s.id !== 'a');
    wf.connections = wf.connections.filter((c) => c.from.step !== 'a' && c.to.step !== 'a');
    delete pos.a;
    pullLeft(wf, pos, size, ['b'], SIZE.width + COL_GAP);
    expect(at(pos, 'b').x).toBe(200 + SIZE.width + COL_GAP);
    expect(at(pos, 'side').x).toBe(200);
  });
});
