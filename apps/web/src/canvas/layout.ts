/** Tidy up: left-to-right layout with dagre over the waking connections (loops go back over
 *  the row and messages never start a step, so both are left out of the ranking). */
import { Graph, layout } from '@dagrejs/dagre';
import type { Slug, Step, Workflow } from '@flowbench/schema';

export const CARD_W = 184;
const HEAD_H = 64;
const ROW_H = 20;

export interface Size {
  width: number;
  height: number;
}

/** A card's size before the DOM has measured it. */
export function estimateSize(step: Step, refRows: number): Size {
  const ports = Math.max(step.inputs?.length ?? 0, step.outputs?.length ?? 0, step.kind === 'check' ? 2 : 0, step.kind === 'gate' ? (step.decisions?.length ?? 2) : 0);
  return { width: CARD_W, height: HEAD_H + (refRows ? 26 : 0) + ports * ROW_H + 12 };
}

export function tidy(wf: Workflow, sizes: Map<Slug, Size>): Record<Slug, { x: number; y: number }> {
  const g = new Graph({ multigraph: true });
  g.setGraph({ rankdir: 'LR', nodesep: 40, ranksep: 112, marginx: 0, marginy: 0 });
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
  const out: Record<Slug, { x: number; y: number }> = {};
  for (const s of wf.steps) {
    const n = g.node(s.id) as { x: number; y: number; width: number; height: number };
    out[s.id] = { x: Math.round(n.x - n.width / 2), y: Math.round(n.y - n.height / 2) };
  }
  return out;
}
