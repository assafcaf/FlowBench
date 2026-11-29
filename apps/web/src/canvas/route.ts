/**
 * Two kinds of route live here. The URL of a selection (round 4, IA F1): the block or connection
 * selected on the canvas is in the hash (`…/workflow/<path>/step/<id>`, `…/wire/<id>`), written
 * with replaceState (no history entry per click) and read back when such a URL is opened.
 *
 * Wire routing and label placement (round 2). Pure, so it is tested without a DOM.
 * Every wire is an orthogonal polyline whose vertical runs keep out of the blocks; every label
 * (artifact chip, loop "≤n tries") is placed on a free stretch of its own wire, never over a
 * block, a port or another label. A label that fits nowhere shrinks to its icon, and one that
 * still fits nowhere is left out (it shows when the wire is selected).
 */
import { useEditor, editor, type EditorState, type Selection } from '../store/editor';
import { href, hrefWith, parseSelection, type Route } from '../store/route';
import type { StoreApi } from 'zustand/vanilla';

/** Select a block or connection (or nothing); the URL follows, replacing the current entry. */
export function selectRoute(sel: Selection): void {
  editor().getState().select(sel);
}

/** Moves to a route in place (no history entry): for a page that shows a choice in its URL, such as
 *  the file open in Compile (`replaceRoute({ screen: 'compile', file })`). */
export function replaceRoute(r: Route): void {
  history.replaceState(history.state, '', href(r));
  editor().getState().navigate(r);
}

/** The canvas selection and the link to it (copyable; Back skips selection changes). */
export function useSelectionRoute(): { selection: Selection; href: string } {
  const selection = useEditor((s) => s.ui.selection);
  const route = useEditor((s) => s.route);
  return { selection, href: hrefWith(route, selection) };
}

/** The hash the store stands for now: its route plus the selection on a workflow page. */
export const locationOf = (s: Pick<EditorState, 'route' | 'ui'>): string => hrefWith(s.route, s.ui.selection);

/** Opens the selection a hash names, once its workflow is open: a block is selected and centred,
 *  a connection selected. An id the workflow does not have is ignored (the URL then drops it). */
export function selectFromHash(store: StoreApi<EditorState>, hash: string): void {
  const sel = parseSelection(hash);
  const st = store.getState();
  if (!sel || st.route.screen !== 'workflow') return;
  const cur = st.ui.selection;
  if (cur && cur.kind === sel.kind && cur.id === sel.id) return;
  const wfId = st.route.workflow ?? st.doc.root;
  const wf = st.doc.workflows.find((w) => w.id === wfId);
  // The route stays as it is (its `via` path too); only the selection and the centring change.
  if (sel.kind === 'step' && wf?.steps.some((x) => x.id === sel.id)) st.setUi({ selection: sel, focus: { step: sel.id, n: (st.ui.focus?.n ?? 0) + 1 } });
  else if (sel.kind === 'connection' && wf?.connections.some((x) => x.id === sel.id)) st.select(sel);
}

/** Keeps the hash on the selection: every selection change replaces the current history entry.
 *  A route change is written by the app's own hash sync first (a new entry); this then adds the
 *  selection to that entry. Returns the unsubscribe. */
export function syncSelectionUrl(store: StoreApi<EditorState>): () => void {
  return store.subscribe((s, p) => {
    if (s.ui.selection === p.ui.selection && s.route === p.route) return;
    queueMicrotask(() => {
      const st = store.getState();
      if (st.route.screen !== 'workflow' || !location.hash.includes('/workflow')) return;
      const h = locationOf(st);
      if (location.hash !== h) history.replaceState(history.state, '', h);
    });
  });
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Pt = [number, number];

export interface WireIn {
  id: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  /** Back wires (loops, a message going back, a wrap to the next row) run at this y. */
  around?: number;
  /** Offset for the vertical run, so wires leaving one block do not merge. */
  lane: number;
  /** Label sizes: full and icon-only; none when the wire has no label. */
  label?: { full: number; compact: number; h: number };
  /** Place this label before the others (loops: their label is the point of the wire). */
  first?: boolean;
}

export interface WireRoute {
  pts: Pt[];
  label: { x: number; y: number; compact: boolean } | null;
}

const STUB = 18;
const PAD = 6;

const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const grow = (b: Box, d: number): Box => ({ x: b.x - d, y: b.y - d, w: b.w + 2 * d, h: b.h + 2 * d });

/** True when a vertical run at x from y1 to y2 passes through a block. */
function vBlocked(x: number, y1: number, y2: number, boxes: Box[]): boolean {
  const [a, b] = y1 < y2 ? [y1, y2] : [y2, y1];
  return boxes.some((k) => x > k.x - 4 && x < k.x + k.w + 4 && b > k.y + 2 && a < k.y + k.h - 2);
}

/** True when a horizontal run at y from x1 to x2 passes through a block (its ends excepted). */
function hBlocked(y: number, x1: number, x2: number, boxes: Box[]): boolean {
  const [a, b] = x1 < x2 ? [x1, x2] : [x2, x1];
  return boxes.some((k) => y > k.y - 4 && y < k.y + k.h + 4 && b > k.x + 6 && a < k.x + k.w - 6);
}

const clear = (pts: Pt[], boxes: Box[]) =>
  pts.slice(1).every((p, i) => {
    const q = pts[i]!;
    return Math.abs(p[1] - q[1]) < 0.5 ? !hBlocked(p[1], q[0], p[0], boxes) : !vBlocked(p[0], q[1], p[1], boxes);
  });

/** A forward wire: one jog, placed near the receiver so the stretch after the sender is long
 *  enough for its label; when every one-jog route crosses a block, a channel between blocks. */
function forward(w: WireIn, boxes: Box[]): Pt[] {
  const lo = w.sx + 12;
  const hi = w.tx - 12;
  const want = Math.min(Math.max(w.tx - 22 + w.lane, lo), hi);
  const one = (x: number): Pt[] => [
    [w.sx, w.sy],
    [x, w.sy],
    [x, w.ty],
    [w.tx, w.ty],
  ];
  for (let d = 0; d < hi - lo + 6; d += 6) {
    for (const x of d ? [want - d, want + d] : [want]) if (x >= lo && x <= hi && clear(one(x), boxes)) return one(x);
  }
  // Two jogs: out of the sender, along a free channel, into the receiver.
  const x1 = w.sx + STUB + Math.max(0, w.lane);
  const x2 = w.tx - STUB;
  const ys = new Set<number>();
  for (const k of boxes) ys.add(k.y - 14).add(k.y + k.h + 14);
  const best = [...ys]
    .map((y): Pt[] => [
      [w.sx, w.sy],
      [x1, w.sy],
      [x1, y],
      [x2, y],
      [x2, w.ty],
      [w.tx, w.ty],
    ])
    .filter((pts) => clear(pts, boxes))
    .sort((a, b) => Math.abs(a[2]![1] - w.sy) + Math.abs(a[2]![1] - w.ty) - (Math.abs(b[2]![1] - w.sy) + Math.abs(b[2]![1] - w.ty)))[0];
  return best ?? one(want);
}

export function pathOf(w: WireIn, boxes: Box[], inset = 0): Pt[] {
  if (w.around !== undefined) {
    const out = w.sx + STUB + Math.max(0, w.lane);
    const inn = w.tx - STUB - inset;
    return [
      [w.sx, w.sy],
      [out, w.sy],
      [out, w.around],
      [inn, w.around],
      [inn, w.ty],
      [w.tx, w.ty],
    ];
  }
  if (Math.abs(w.sy - w.ty) < 1 && w.tx > w.sx && !hBlocked(w.sy, w.sx, w.tx, boxes))
    return [
      [w.sx, w.sy],
      [w.tx, w.ty],
    ];
  if (w.tx >= w.sx + 24) return forward(w, boxes);
  // Backwards with no lane given: under both ends.
  const y = Math.max(w.sy, w.ty) + 40;
  return [
    [w.sx, w.sy],
    [w.sx + STUB, w.sy],
    [w.sx + STUB, y],
    [w.tx - STUB, y],
    [w.tx - STUB, w.ty],
    [w.tx, w.ty],
  ];
}

/** Candidate centres along one segment for a label of this width. */
function spots(a: Pt, b: Pt, lw: number, lh: number): Pt[] {
  const horiz = Math.abs(a[1] - b[1]) < 0.5;
  const len = horiz ? Math.abs(b[0] - a[0]) : Math.abs(b[1] - a[1]);
  const need = (horiz ? lw : lh) + 2 * PAD;
  if (len < need) return [];
  const out: Pt[] = [];
  const free = len - need;
  for (const f of [0.5, 0.25, 0.75, 0, 1, 0.375, 0.625, 0.125, 0.875]) {
    const off = PAD + (horiz ? lw : lh) / 2 + free * f;
    const s = Math.sign(horiz ? b[0] - a[0] : b[1] - a[1]);
    out.push(horiz ? [a[0] + s * off, a[1]] : [a[0], a[1] + s * off]);
  }
  return out;
}

/** Routes every wire, then places labels: loops first, then the wires with the least room. */
export function routeWires(wires: WireIn[], blocks: Box[]): Map<string, WireRoute> {
  const routes = new Map<string, WireRoute>();
  // Back wires entering the same block step apart, the lowest (nearest the row) innermost.
  const inset = new Map<string, number>();
  const back = wires.filter((w) => w.around !== undefined);
  for (const w of back) {
    const same = back.filter((o) => Math.abs(o.tx - w.tx) < 2).sort((a, b) => b.around! - a.around!);
    inset.set(w.id, same.indexOf(w) * 10);
  }
  for (const w of wires) routes.set(w.id, { pts: pathOf(w, blocks, inset.get(w.id) ?? 0), label: null });
  const taken: Box[] = blocks.map((b) => grow(b, 4));
  const segLen = (w: WireIn) => Math.max(0, ...routes.get(w.id)!.pts.slice(1).map((p, i) => Math.abs(p[0] - routes.get(w.id)!.pts[i]![0])));
  const order = wires.filter((w) => w.label).sort((a, b) => Number(!!b.first) - Number(!!a.first) || segLen(a) - segLen(b));
  for (const w of order) {
    const r = routes.get(w.id)!;
    const l = w.label!;
    const segs = r.pts.slice(1).map((p, i) => [r.pts[i]!, p] as const);
    // Horizontal stretches first (a chip reads along the wire), the longest first.
    const ranked = [...segs].sort((p, q) => {
      const h = (s: readonly [Pt, Pt]) => (Math.abs(s[0][1] - s[1][1]) < 0.5 ? 1 : 0);
      const len = (s: readonly [Pt, Pt]) => Math.abs(s[1][0] - s[0][0]) + Math.abs(s[1][1] - s[0][1]);
      return h(q) - h(p) || len(q) - len(p);
    });
    let placed: WireRoute['label'] = null;
    for (const [compact, lw] of [
      [false, l.full],
      [true, l.compact],
    ] as const) {
      for (const [a, b] of ranked) {
        for (const [x, y] of spots(a, b, lw, l.h)) {
          const box = { x: x - lw / 2, y: y - l.h / 2, w: lw, h: l.h };
          if (!taken.some((t) => hit(box, t))) {
            placed = { x, y, compact };
            taken.push(grow(box, 3));
            break;
          }
        }
        if (placed) break;
      }
      if (placed) break;
    }
    r.label = placed;
  }
  return routes;
}

/** Orthogonal polyline with rounded corners, as an SVG path. */
export function rounded(pts: Pt[], r = 8): string {
  let d = `M ${pts[0]![0]} ${pts[0]![1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1]!;
    const [x, y] = pts[i]!;
    const [nx, ny] = pts[i + 1]!;
    const r1 = Math.min(r, Math.hypot(x - px, y - py) / 2, Math.hypot(nx - x, ny - y) / 2);
    const ax = x - Math.sign(x - px) * r1;
    const ay = y - Math.sign(y - py) * r1;
    const bx = x + Math.sign(nx - x) * r1;
    const by = y + Math.sign(ny - y) * r1;
    d += ` L ${ax} ${ay} Q ${x} ${y} ${bx} ${by}`;
  }
  const last = pts[pts.length - 1]!;
  return d + ` L ${last[0]} ${last[1]}`;
}
