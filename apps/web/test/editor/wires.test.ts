/** Wire drawing: port dots line up with their wires, fan-in wires do not cross, loops run over the row. */
import { describe, expect, it } from 'vitest';
import { buildFlow, settle } from '../../src/canvas/derive';
import { crossings, routeWires, type Pt } from '../../src/canvas/route';
import { wfOf } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';

describe('port dots', () => {
  it('keep the wanted order, one pitch apart, inside the card', () => {
    const ys = settle([{ name: 'b', y: 90 }, { name: 'a', y: 10 }, { name: 'c', y: 90 }], 60);
    expect(ys.a).toBeLessThan(ys.b!);
    expect(ys.b).toBeLessThan(ys.c!);
    expect(ys.c! - ys.b!).toBeGreaterThanOrEqual(16);
    expect(ys.c).toBeLessThanOrEqual(52);
    expect(ys.a).toBeGreaterThanOrEqual(8);
  });

  it('put as many dots as they can exactly where their wire comes from', () => {
    // Three wires into a short End: the middle one can be straight, so it is.
    const ys = settle([{ name: 'over', y: 26 }, { name: 'approve', y: 30 }, { name: 'below', y: 100 }], 60);
    expect(ys).toEqual({ over: 14, approve: 30, below: 52 });
  });

  it('two blocks wired port to port in the opposite order do not cross', () => {
    const doc = exampleDoc();
    const ship = wfOf(doc, 'ship')!;
    const { nodes, edges } = buildFlow(doc, 'ship', []);
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    // Every forward wire between two ports whose ends are both placed: no pair of them swaps.
    const ends = edges
      .filter((e) => e.data && e.data.kind !== 'loop' && !e.data.around && e.sourceHandle?.startsWith('out:') && e.targetHandle?.startsWith('in:'))
      .map((e) => {
        const s = at(e.source);
        const t = at(e.target);
        const sy = s.position.y + (s.data.portY.out[e.sourceHandle!.slice(4)] ?? 0);
        const ty = t.position.y + (t.data.portY.in[e.targetHandle!.slice(3)] ?? 0);
        return { s: e.source, t: e.target, sy, ty };
      });
    for (const a of ends) for (const b of ends) if (a !== b && a.s === b.s && a.t === b.t) expect(Math.sign(a.sy - b.sy)).toBe(Math.sign(a.ty - b.ty));
    expect(ship.steps.length).toBeGreaterThan(0);
  });
});

describe('routes', () => {
  it('fan-in wires into one block turn apart and do not cross', () => {
    const blocks = [
      { x: 0, y: 0, w: 150, h: 90 },
      { x: 0, y: 140, w: 150, h: 60 },
      { x: 230, y: 30, w: 100, h: 36 },
    ];
    const r = routeWires(
      [
        { id: 'pass', sx: 150, sy: 57, tx: 230, ty: 40, lane: 0 },
        { id: 'tests', sx: 150, sy: 150, tx: 230, ty: 56, lane: 0 },
      ],
      blocks,
    );
    const paths = [...r.values()].map((v) => v.pts);
    expect(crossings(paths)).toBe(0);
  });

  it('a loop leaves its outcome, runs over the row and comes down into the top of the block it retries', () => {
    const r = routeWires([{ id: 'l', sx: 400, sy: 60, tx: 24, ty: 0, lane: 0, around: -30, loop: true, label: { full: 76, compact: 76, h: 20 }, first: true }], [{ x: 0, y: 0, w: 150, h: 60 }]);
    const pts = r.get('l')!.pts as Pt[];
    expect(pts[0]).toEqual([400, 60]);
    expect(pts.at(-1)).toEqual([24, 0]);
    expect(pts.at(-2)).toEqual([24, -30]);
    expect(r.get('l')!.label?.y).toBe(-30);
  });
});
