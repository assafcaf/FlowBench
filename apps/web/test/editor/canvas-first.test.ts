/** Round 2, canvas-first editor: wires route around blocks, labels never sit on a block or on
 *  another label, Tidy up is one row and keeps what you placed, and the floating panels' state. */
import { asShown } from '../../src/store/names';
import { describe, expect, it } from 'vitest';
import { estimatedSizes, layoutOverlaps, positionsOf } from '../../src/canvas/derive';
import { CARD_MAX, CARD_MIN, COL_GAP, sharesColumn, tidy } from '../../src/canvas/layout';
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
  it('Tidy up is one left-to-right row: no wire but a loop runs back, branches stack; an After adds no column', () => {
    for (const wf of asShown(exampleDoc()).workflows) {
      const pos = tidy(wf, estimatedSizes(wf));
      for (const c of wf.connections.filter((x) => x.kind !== 'loop' && x.kind !== 'message'))
        if (sharesColumn(wf, c)) expect(pos[c.to.step]!.x).toBe(pos[c.from.step]!.x);
        else expect(pos[c.to.step]!.x).toBeGreaterThan(pos[c.from.step]!.x);
    }
  });

  it('round 4 geometry: ship is one row of 7 columns, about 1,450 px, 64 px apart, no name cut', () => {
    const ship = wfOf(asShown(exampleDoc()), 'ship')!;
    const sizes = estimatedSizes(ship);
    const pos = tidy(ship, sizes);
    const xs = [...new Set(Object.values(pos).map((p) => p.x))];
    expect(xs).toHaveLength(7); // Summarize shares Approve change's column
    expect(pos.summarize!.x).toBe(pos['approve-change']!.x);
    expect(pos.summarize!.y).toBeGreaterThan(pos['approve-change']!.y);
    // one centre line for the main row: pills, cards and gates line up
    const mid = (id: string) => pos[id]!.y + sizes.get(id)!.height / 2;
    for (const id of ['spec', 'approve-spec', 'plan', 'build', 'approve-change']) expect(Math.abs(mid(id) - mid('start'))).toBeLessThan(1);
    // Trigger and End are pills, narrower than a card
    expect(sizes.get('start')!.width).toBeLessThan(CARD_MIN);
    expect(sizes.get('done')!.width).toBeLessThan(CARD_MIN);
    // no name is cut: every card is at least as wide as its name needs, within the max
    for (const s of ship.steps) expect(sizes.get(s.id)!.width).toBeLessThanOrEqual(CARD_MAX);
    const right = Math.max(...ship.steps.map((s) => pos[s.id]!.x + sizes.get(s.id)!.width));
    expect(right).toBeLessThan(1550);
    expect(pos.spec!.x - (pos.start!.x + sizes.get('start')!.width)).toBe(COL_GAP);
  });

  it('a block without a saved place goes next to its neighbour; nothing else moves', () => {
    const ship = structuredClone(wfOf(asShown(exampleDoc()), 'ship')!);
    const shown = tidy(ship, estimatedSizes(ship));
    ship.layout = { positions: Object.fromEntries(Object.entries(shown).filter(([id]) => id !== 'summarize')) };
    const pos = positionsOf(ship);
    for (const [id, p] of Object.entries(ship.layout.positions)) expect(pos[id]).toEqual(p);
    expect(pos.summarize!.x).toBeGreaterThan(pos.build!.x);
    expect(layoutOverlaps(ship, pos)).toBe(false);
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
