/**
 * Where an overlay opens (ui/layer.tsx `place`, ADR-0053): beside its anchor on the asked side,
 * on the other side when only that one has room, lined up by an edge, and always inside the window.
 */
import { describe, expect, it } from 'vitest';
import { EDGE, place } from '../../src/ui/layer';

const view = { width: 1000, height: 800 };
const at = (left: number, top: number, w = 40, h = 28) => ({ left, top, right: left + w, bottom: top + h });
const menu = { width: 200, height: 120 };

describe('place', () => {
  it('opens below its anchor, lined up with its start edge, by default', () => {
    expect(place(at(100, 100), menu, view)).toEqual({ left: 100, top: 132 });
  });

  it('lines up with the end edge or the centre', () => {
    expect(place(at(400, 100), menu, view, { align: 'end' }).left).toBe(240);
    expect(place(at(400, 100), menu, view, { align: 'center' }).left).toBe(320);
  });

  it('flips above when there is no room below, and back below when there is none above', () => {
    expect(place(at(100, 740), menu, view).top).toBe(740 - 4 - 120);
    expect(place(at(100, 20), menu, view, { side: 'above' }).top).toBe(20 + 28 + 4);
    expect(place(at(100, 400), menu, view, { side: 'above', gap: 8 }).top).toBe(400 - 8 - 120);
  });

  it('opens right of a rail icon, centred on it, and flips left at the right edge', () => {
    expect(place(at(8, 300), { width: 120, height: 28 }, view, { side: 'right', align: 'center', gap: 8 })).toEqual({ left: 56, top: 300 });
    expect(place(at(900, 300), menu, view, { side: 'right' }).left).toBe(900 - 4 - 200);
    expect(place(at(500, 300), menu, view, { side: 'left' }).left).toBe(500 - 4 - 200);
  });

  it('stays inside the window, EDGE from each side', () => {
    expect(place(at(950, 100), menu, view)).toEqual({ left: view.width - EDGE - 200, top: 132 });
    expect(place(at(-30, 100), menu, view).left).toBe(EDGE);
    expect(place({ left: 500, right: 500, top: 795, bottom: 795 }, { width: 200, height: 900 }, view, { gap: 0 }).top).toBe(EDGE);
  });

  it('keeps a point anchor (a right-click) at the point when it fits', () => {
    expect(place({ left: 300, right: 300, top: 200, bottom: 200 }, menu, view, { gap: 0 })).toEqual({ left: 300, top: 200 });
  });

  it('keeps the asked side when neither side has room', () => {
    expect(place(at(100, 380), { width: 200, height: 500 }, view).top).toBe(800 - EDGE - 500);
  });
});
