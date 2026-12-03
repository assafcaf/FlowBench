/** Routes for every wire from the measured ports, labels placed where nothing else is (route.ts).
 *  Shared by the editor's canvas and the run page's read-only one. */
import { useReactFlow } from '@xyflow/react';
import { useMemo } from 'react';
import type { BlockNode, WireEdge } from './derive';
import { CARD_W } from './layout';
import { routeWires, type WireIn } from './route';
import { labelSize } from './Wire';

export function useWireRoutes(nodes: BlockNode[], edges: WireEdge[]) {
  const rf = useReactFlow();
  return useMemo(() => {
    const boxes = nodes.map((n) => ({ x: n.position.x, y: n.position.y, w: n.measured?.width ?? CARD_W, h: n.measured?.height ?? 60 }));
    const at = new Map(nodes.map((n) => [n.id, n]));
    const end = (node: string, handle: string | null | undefined, type: 'source' | 'target') => {
      const n = at.get(node);
      const hb = rf.getInternalNode(node)?.internals.handleBounds?.[type]?.find((h) => h.id === handle);
      if (!n || !hb) return undefined;
      return { x: n.position.x + hb.x + (type === 'source' ? hb.width : 0), y: n.position.y + hb.y + hb.height / 2 };
    };
    const wires: WireIn[] = [];
    for (const e of edges) {
      const a = end(e.source, e.sourceHandle, 'source');
      const b = end(e.target, e.targetHandle, 'target');
      if (!a || !b || !e.data || e.data.vertical) continue; // a vertical After is a straight link
      const label = labelSize(e.data);
      const loop = e.data.kind === 'loop';
      wires.push({ id: e.id, sx: a.x, sy: a.y, tx: b.x, ty: b.y, lane: e.data.lane, ...(e.data.around !== undefined ? { around: e.data.around } : {}), ...(label ? { label } : {}), ...(loop ? { loop, first: true } : {}) });
    }
    return routeWires(wires, boxes);
  }, [nodes, edges, rf]);
}
