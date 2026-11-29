/** Round 2, canvas-first editor: wires route around blocks, labels never sit on a block or on
 *  another label, a short flow wraps into balanced rows, and the floating panels' state. */
import { describe, expect, it } from 'vitest';
import { estimatedSizes } from '../../src/canvas/derive';
import { tidy } from '../../src/canvas/layout';
import { routeWires, type Box, type WireIn } from '../../src/canvas/route';
import { layoutStore } from '../../src/shell/layout';
import { wfOf } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('wire routing and labels', () => {
  // Three blocks in a row and one under the middle gap: a wire from A to C must not cut B.
  const blocks: Box[] = [
    { x: 0, y: 0, w: 192, h: 120 },
    { x: 312, y: 0, w: 192, h: 120 },
    { x: 624, y: 0, w: 192, h: 120 },
    { x: 312, y: 200, w: 192, h: 120 },
  ];
  const wires: WireIn[] = [
    { id: 'ab', sx: 192, sy: 60, tx: 312, ty: 80, lane: 0, label: { full: 70, compact: 28, h: 24 } },
    { id: 'ac', sx: 192, sy: 100, tx: 624, ty: 100, lane: 0, label: { full: 90, compact: 28, h: 24 } },
    { id: 'bc', sx: 504, sy: 60, tx: 624, ty: 60, lane: 0, label: { full: 70, compact: 28, h: 24 } },
    { id: 'loop', sx: 816, sy: 100, tx: 312, ty: 60, lane: 0, around: -34, first: true, label: { full: 92, compact: 92, h: 24 } },
  ];
  const routes = routeWires(wires, blocks);

  it('no stretch of a wire passes through a block it does not start or end at', () => {
    const r = routes.get('ac')!.pts;
    for (let i = 1; i < r.length; i++) {
      const [a, b] = [r[i - 1]!, r[i]!];
      const seg = { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]) || 1, h: Math.abs(a[1] - b[1]) || 1 };
      expect(overlap(seg, { x: 318, y: 4, w: 180, h: 112 })).toBe(false);
    }
  });

  it('labels sit off the blocks and off each other; a loop keeps its full label', () => {
    const placed = wires.flatMap((w) => {
      const l = routes.get(w.id)!.label;
      if (!l) return [];
      const width = l.compact ? w.label!.compact : w.label!.full;
      return [{ x: l.x - width / 2, y: l.y - 12, w: width, h: 24 }];
    });
    for (const p of placed) for (const b of blocks) expect(overlap(p, b)).toBe(false);
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(overlap(placed[i]!, placed[j]!)).toBe(false);
    expect(routes.get('loop')!.label).toMatchObject({ compact: false, y: -34 });
  });
});

describe('layout', () => {
  it('a five-block flow that does not fit in one row wraps 3 + 2, not 4 + 1', () => {
    const build = wfOf(exampleDoc(), 'build')!;
    const pos = tidy(build, estimatedSizes(build), { width: 1000, height: 700 });
    const rows = new Map<number, number>();
    for (const p of Object.values(pos)) {
      const key = [...rows.keys()].find((y) => Math.abs(y - p.y) < 200) ?? p.y;
      rows.set(key, (rows.get(key) ?? 0) + 1);
    }
    expect([...rows.values()].sort()).toEqual([2, 3]);
  });
});

describe('floating panels', () => {
  it('one left panel at a time; the older two-toggle API still works', () => {
    const st = layoutStore.getState();
    st.openLeft('outline');
    expect(layoutStore.getState()).toMatchObject({ left: 'outline', palette: true });
    st.toggle('palette');
    expect(layoutStore.getState()).toMatchObject({ left: null, palette: false });
    st.toggle('inspector');
    expect(layoutStore.getState()).toMatchObject({ details: true, inspector: true });
    st.setDetails(false);
  });
});
