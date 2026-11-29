/** Tidy up (round 3): one left-to-right row with dagre over the waking connections. Branches stack
 *  in their column; nothing wraps, so no wire runs back across the canvas except a loop (which is
 *  left out of the ranking, with messages: neither starts a step). A long flow is a pan, not a
 *  second row. Card geometry lives here so the card (BlockNode) and the estimates agree. */
import { Graph, layout } from '@dagrejs/dagre';
import type { Slug, Step, Workflow } from '@flowbench/schema';

/** Card width (canvas/canvas.css `.fb-block`). */
export const CARD_W = 168;
/** Room between two columns: an arrow and the "+" that opens on a hovered wire. */
export const COL_GAP = 64;
/** Room between two blocks in one column (a branch). */
const ROW_SEP = 40;

/** The card's rows, in flow px: padding, the name line, the reference line, an outcome row. */
export const CARD = { pad: 10, line: 20, ref: 22, outcome: 18, port: 16 } as const;

export interface Size {
  width: number;
  height: number;
}

/** The canvas area a layout should fit (world px at zoom 1). Kept for callers; Tidy no longer
 *  wraps to it. */
export interface Frame {
  width: number;
  height: number;
}

/** The outcome ports a decision shows as words (Gate: its decisions; pass/fail: pass, fail). */
export function outcomeCount(step: Step): number {
  if (step.kind === 'gate') return step.decisions?.length ?? 2;
  if (step.kind === 'check') return 2;
  return 0;
}

/** True when the card has a second line naming what it uses (agent, script). */
export const hasRefLine = (step: Step): boolean => step.kind === 'agent' || step.kind === 'script' || step.kind === 'check' || step.kind === 'workflow';

/** A card's size before the DOM has measured it (the card is drawn to the same numbers). */
export function estimateSize(step: Step, _refRows = 1): Size {
  const outcomes = outcomeCount(step);
  const body = CARD.pad * 2 + CARD.line + (hasRefLine(step) ? CARD.ref : 0) + (outcomes ? outcomes * CARD.outcome + 2 : 0);
  const ports = Math.max(step.inputs?.length ?? 0, outcomes ? 0 : (step.outputs?.length ?? 0));
  return { width: CARD_W, height: Math.max(body, ports * CARD.port + 12) };
}

export function tidy(wf: Workflow, sizes: Map<Slug, Size>, _frame?: Frame): Record<Slug, { x: number; y: number }> {
  const g = new Graph({ multigraph: true });
  g.setGraph({ rankdir: 'LR', nodesep: ROW_SEP, ranksep: COL_GAP, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const s of wf.steps) {
    const sz = sizes.get(s.id) ?? estimateSize(s);
    g.setNode(s.id, { width: sz.width, height: sz.height });
  }
  for (const c of wf.connections) {
    if (c.kind === 'loop' || c.kind === 'message' || !g.hasNode(c.from.step) || !g.hasNode(c.to.step)) continue;
    g.setEdge(c.from.step, c.to.step, { weight: c.kind === 'after' ? 1 : 2, minlen: 1 }, c.id);
  }
  layout(g);
  const out: Record<Slug, { x: number; y: number }> = {};
  for (const s of wf.steps) {
    const n = g.node(s.id) as { x: number; y: number; width: number; height: number };
    out[s.id] = { x: Math.round(n.x - n.width / 2), y: Math.round(n.y - n.height / 2) };
  }
  return out;
}

/**
 * A place for a block with no saved position, next to a neighbour that has one: right of the
 * block that feeds it, else left of the block it feeds, else under everything; moved down until
 * it covers nothing. Nothing else moves (tldraw, Figma: what you didn't touch stays put).
 */
export function placeNear(wf: Workflow, id: Slug, pos: Record<Slug, { x: number; y: number }>, sizes: (id: Slug) => Size): { x: number; y: number } {
  const from = wf.connections.find((c) => c.to.step === id && c.kind !== 'loop' && pos[c.from.step]);
  const to = wf.connections.find((c) => c.from.step === id && c.kind !== 'loop' && pos[c.to.step]);
  const all = Object.entries(pos);
  let p = from
    ? { x: pos[from.from.step]!.x + CARD_W + COL_GAP, y: pos[from.from.step]!.y }
    : to
      ? { x: pos[to.to.step]!.x - CARD_W - COL_GAP, y: pos[to.to.step]!.y }
      : { x: Math.min(0, ...all.map(([, q]) => q.x)), y: Math.max(0, ...all.map(([k, q]) => q.y + sizes(k).height + ROW_SEP)) };
  const h = sizes(id).height;
  for (let i = 0; i < 40 && all.some(([k, q]) => Math.abs(q.x - p.x) < CARD_W + 16 && q.y < p.y + h + 16 && q.y + sizes(k).height + 16 > p.y); i++) p = { x: p.x, y: p.y + 24 };
  return p;
}
