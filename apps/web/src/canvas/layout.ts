/** Tidy up: left-to-right layout with dagre over the waking connections (loops go back over
 *  the row and messages never start a step, so both are left out of the ranking). Given the
 *  canvas frame, a long chain wraps into rows (like lines of text) so the whole flow fits at a
 *  readable zoom instead of one long row that only fits at 9 px text. */
import { Graph, layout } from '@dagrejs/dagre';
import type { Slug, Step, Workflow } from '@flowbench/schema';

/** Card width (canvas/canvas.css `.fb-block`). */
export const CARD_W = 192;
/** Room between two columns: a wire with its artifact chip fits in it. */
export const COL_GAP = 120;
/** Room between two wrapped rows: the wire that wraps and the next row's loops run in it. */
export const ROW_GAP = 128;
const HEAD_H = 30;
const NAME_H = 30;
const DETAIL_H = 18;
const REFS_H = 32;
const INSIDE_H = 34;
const ROW_H = 24;

export interface Size {
  width: number;
  height: number;
}

/** The canvas area a layout should fit (world px at zoom 1). */
export interface Frame {
  width: number;
  height: number;
}

/** A card's size before the DOM has measured it. */
export function estimateSize(step: Step, refRows: number): Size {
  const ports = Math.max(step.inputs?.length ?? 0, step.outputs?.length ?? 0, step.kind === 'check' ? 2 : 0, step.kind === 'gate' ? (step.decisions?.length ?? 2) : 0);
  const detail = step.kind === 'trigger' || step.kind === 'gate' ? DETAIL_H : 0;
  const refs = refRows && (step.kind === 'agent' || step.kind === 'script' || step.kind === 'check' || step.kind === 'workflow') ? REFS_H : 0;
  const inside = step.kind === 'workflow' ? INSIDE_H : 0;
  return { width: CARD_W, height: HEAD_H + NAME_H + detail + refs + inside + (ports ? ports * ROW_H + 21 : 10) };
}

export function tidy(wf: Workflow, sizes: Map<Slug, Size>, frame?: Frame): Record<Slug, { x: number; y: number }> {
  const g = new Graph({ multigraph: true });
  g.setGraph({ rankdir: 'LR', nodesep: 36, ranksep: COL_GAP, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const s of wf.steps) {
    const sz = sizes.get(s.id) ?? estimateSize(s, 1);
    g.setNode(s.id, { width: sz.width, height: sz.height });
  }
  for (const c of wf.connections) {
    if (c.kind === 'loop' || c.kind === 'message' || !g.hasNode(c.from.step) || !g.hasNode(c.to.step)) continue;
    g.setEdge(c.from.step, c.to.step, { weight: 1, minlen: 1 }, c.id);
  }
  layout(g);
  const boxes = wf.steps.map((s) => {
    const n = g.node(s.id) as { x: number; y: number; width: number; height: number };
    return { id: s.id, x: Math.round(n.x - n.width / 2), y: Math.round(n.y - n.height / 2), w: n.width, h: n.height };
  });
  const out: Record<Slug, { x: number; y: number }> = {};
  if (!frame || boxes.length < 4) {
    for (const b of boxes) out[b.id] = { x: b.x, y: b.y };
    return out;
  }
  // Rank spans of loops: a row break never cuts one (the loop stays over its row).
  const col = (id: Slug) => boxes.find((b) => b.id === id)?.x ?? 0;
  const loops = wf.connections.filter((c) => c.kind === 'loop').map((c) => [Math.min(col(c.from.step), col(c.to.step)), Math.max(col(c.from.step), col(c.to.step))] as const);
  return wrapRows(boxes, frame, loops);
}

type Box = { id: Slug; x: number; y: number; w: number; h: number };

/** Columns (dagre ranks) cut into rows; picks the cut that gives the largest zoom in `frame`. */
/** Cuts columns into rows of at most `per`, never inside a loop (unless the loop is wider). */
function cut(cols: number[], per: number, loops: ReadonlyArray<readonly [number, number]>): number[][] {
  const rows: number[][] = [];
  let i = 0;
  while (i < cols.length) {
    let end = Math.min(cols.length, i + per);
    while (end < cols.length && end - 1 > i && loops.some(([a, b]) => a <= cols[end - 1]! && b >= cols[end]! && a >= cols[i]!)) end--;
    rows.push(cols.slice(i, end));
    i = end;
  }
  return rows;
}

/** Zoom that is readable: 12–13 px card text stays at 12 px or more on screen. */
const READABLE = 0.92;

function wrapRows(boxes: Box[], frame: Frame, loops: ReadonlyArray<readonly [number, number]>): Record<Slug, { x: number; y: number }> {
  const cols = [...new Set(boxes.map((b) => b.x))].sort((a, b) => a - b);
  let best: { zoom: number; pos: Record<Slug, { x: number; y: number }> } | undefined;
  let wide: typeof best;
  // Balanced rows: 5 columns in two rows are 3 + 2, not 4 + 1.
  const pers = [...new Set(Array.from({ length: cols.length - 1 }, (_, i) => Math.ceil(cols.length / (i + 1))))].filter((p) => p >= 2);
  for (const per of pers) {
    const pos: Record<Slug, { x: number; y: number }> = {};
    let top = 0;
    let width = 0;
    for (const mine of cut(cols, per, loops)) {
      const inRow = boxes.filter((b) => mine.includes(b.x));
      const x0 = mine[0]!;
      const y0 = Math.min(...inRow.map((b) => b.y));
      const y1 = Math.max(...inRow.map((b) => b.y + b.h));
      for (const b of inRow) pos[b.id] = { x: b.x - x0, y: b.y - y0 + top };
      width = Math.max(width, ...inRow.map((b) => b.x - x0 + b.w));
      top += y1 - y0 + ROW_GAP;
    }
    const height = top - ROW_GAP + 40; // + the loop lane over the first row
    const zoom = Math.min(1, frame.width / width, frame.height / height);
    // Fewer rows win once the text is readable: a row reads better than a column.
    if (!best || zoom > best.zoom + 0.02) best = { zoom, pos };
    if (zoom >= READABLE) break;
    // A small window: the first layout that is readable across wins; the rest is a pan down
    // (panning is better than text under 12 px).
    if (!wide && frame.width / width >= READABLE) wide = { zoom, pos };
  }
  if (best && best.zoom < READABLE && wide) return wide.pos;
  return best!.pos;
}
