/**
 * Wires drawn by connection kind (docs/03 §4.3), round 3: the line says the kind, and words appear
 * only where they carry something.
 * - hand-off solid + filled arrow; dispatch heavy + fan, "|||×n"; message dashed, open circle at
 *   the start, open arrow, envelope; after dotted + open arrow;
 * - a loop is one dashed arc back over the blocks it joins, with "≤n tries" inline;
 * - a wire from a reject / fail outcome is the one drawn in colour;
 * - the artifact type shows as text on hover or selection, never as a box on every wire;
 * - a hovered wire shows a "+" at its middle that puts a block on it (n8n).
 */
import { BaseEdge, EdgeLabelRenderer, EdgeToolbar, getSmoothStepPath, type EdgeProps } from '@xyflow/react';
import { createContext, memo, useContext } from 'react';
import { editor, useEditor } from '../store/editor';
import { editThen } from '../ui/editGate';
import { Icon } from '../ui/Icon';
import { WIRE } from '../ui/types';
import { quickOnWire, setWireKind } from './actions';
import { WireGlyph } from './WireGlyph';
import type { WireData, WireEdge } from './derive';
import { rounded, type Pt, type WireIn, type WireRoute } from './route';
import { hoverWire, useCanvasUi } from './ui';
import { useCanvasMode } from './mode';
import { PICKED_KINDS } from '@flowbench/schema';

/** Marker ids defined once in <WireMarkers/>. */
const END: Record<string, string> = {
  handoff: 'url(#fb-arrow)',
  dispatch: 'url(#fb-fan)',
  message: 'url(#fb-open)',
  after: 'url(#fb-open)',
  loop: 'url(#fb-arrow)',
};

/** A loop: one arc from the decision back over the row into the block it retries. Its peak is at
 *  `y`; the label sits on the peak. */
export function loopArc(sx: number, sy: number, tx: number, ty: number, y: number): { d: string; lx: number; ly: number } {
  const k = 56;
  // Control points so the curve's middle (t = 0.5) touches y.
  const cy = (y - (sy + ty) / 8) * (4 / 3) - 0.0;
  const c1: Pt = [sx + k, cy];
  const c2: Pt = [tx - k, cy];
  return { d: `M ${sx} ${sy} C ${c1[0]} ${c1[1]}, ${c2[0]} ${c2[1]}, ${tx} ${ty}`, lx: (sx + tx) / 2, ly: y };
}

/** Routes computed by the canvas for every wire (route.ts), so labels never collide. */
export const RoutesContext = createContext<Map<string, WireRoute>>(new Map());

/** Label sizes the router plans with (flow px): only the marks that are always shown. */
export function labelSize(d: WireData): WireIn['label'] {
  if (d.kind === 'loop') return { full: 76, compact: 76, h: 20 };
  if (d.kind === 'message') return { full: 28, compact: 28, h: 20 };
  if (d.kind === 'dispatch') return { full: (d.conn.fanOut ?? 1) > 1 ? 44 : 80, compact: 44, h: 20 };
  return undefined;
}

/** The middle of the longest horizontal stretch (else the longest one): where "+" and the type
 *  go; and that stretch's length if it is horizontal (0 otherwise). */
function midOf(pts: Pt[]): [Pt, number] {
  const segs = pts.slice(1).map((p, i) => [pts[i]!, p] as const);
  const len = (s: readonly [Pt, Pt]) => Math.abs(s[1][0] - s[0][0]) + Math.abs(s[1][1] - s[0][1]);
  const flat = segs.filter((s) => Math.abs(s[0][1] - s[1][1]) < 0.5);
  const [a, b] = (flat.length ? flat : segs).reduce((m, s) => (len(s) > len(m) ? s : m));
  return [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], flat.length ? Math.abs(b[0] - a[0]) : 0];
}

/** Room an artifact name takes on a wire (flow px; mono 12 px), with air on both sides. */
const nameRoom = (name: string) => name.length * 7.3 + 20;

function WireView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps<WireEdge>) {
  const { readOnly } = useCanvasMode();
  const hovered = useCanvasUi((s) => s.hover === id) && !readOnly;
  const planned = useContext(RoutesContext).get(id);
  if (!data) return null;
  const { kind, artifact, conn, errors, around, lane, no, vertical, named, intoEnd, loopOut } = data;
  let path: string;
  let lx: number;
  let ly: number;
  let mid: Pt;
  let room = 0;
  const showMark = true;
  if (vertical) {
    // An After between two cards of one column: a short dotted link straight down (or up).
    path = `M ${sourceX} ${sourceY} L ${targetX} ${targetY}`;
    mid = [(sourceX + targetX) / 2, (sourceY + targetY) / 2];
    [lx, ly] = mid;
  } else if (kind === 'loop' && planned) {
    // One dashed line over the row; "≤n tries" on its top run.
    path = rounded(planned.pts, 10);
    const top = planned.pts.length >= 4 ? ([(planned.pts[2]![0] + planned.pts[3]![0]) / 2, planned.pts[2]![1]] as Pt) : planned.pts[0]!;
    [lx, ly] = planned.label ? [planned.label.x, planned.label.y] : top;
    mid = [lx, ly];
  } else if (kind === 'loop') {
    const p = loopArc(sourceX, sourceY, targetX, targetY, around ?? Math.min(sourceY, targetY) - 60);
    path = p.d;
    lx = p.lx;
    ly = p.ly;
    mid = [lx, ly];
  } else if (planned) {
    path = rounded(planned.pts, 10);
    [mid, room] = midOf(planned.pts);
    if (planned.label) {
      lx = planned.label.x;
      ly = planned.label.y;
    } else {
      // No free room: the mark still shows on the wire's middle (×n and ✉ say the kind).
      [lx, ly] = mid;
    }
  } else {
    const c = (sourceX + targetX) / 2 + lane;
    const [d, x, y] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10, offset: 18, centerX: Math.min(Math.max(c, sourceX + 14), targetX - 14) });
    path = d;
    lx = x;
    ly = y;
    mid = [x, y];
    room = Math.abs(targetY - sourceY) < 1 ? Math.abs(targetX - sourceX) - 36 : 0;
  }
  // A loop climbs right after its decision: the name and "+" keep right of it.
  if (loopOut && kind !== 'loop' && !vertical) {
    mid = [mid[0] + 14, mid[1]];
    room = Math.max(0, room - 40);
  }
  // "+" never sits on the always-shown mark: it moves along the wire past it.
  const plus: Pt = showMark && (kind === 'dispatch' || kind === 'message') && Math.abs(mid[0] - lx) < 40 && Math.abs(mid[1] - ly) < 14 ? [lx + 40, ly] : mid;
  const cls = ['fb-wire', `w-${kind}`, selected ? 'is-sel' : '', errors ? 'is-err' : '', no ? 'is-no' : ''].filter(Boolean).join(' ');
  const tries = conn.maxAttempts;
  const lit = hovered || selected;
  // The wire into End keeps its "+" (insert into the flow is always one click away).
  const plusShown = !readOnly && !vertical && kind !== 'loop' && (lit || !!intoEnd);
  const marked = kind === 'dispatch' || kind === 'message';
  // At rest the type is plain text on the wire, when there is room for it (and for the "+").
  const rest = !lit && !!named && !!artifact && room >= nameRoom(artifact) + (marked ? 80 : 0) + (intoEnd ? 56 : 0);
  const select = () => (readOnly ? undefined : editor().getState().select({ kind: 'connection', id }));
  return (
    <>
      <BaseEdge id={id} path={path} className={cls} markerEnd={END[kind]} {...(kind === 'message' ? { markerStart: 'url(#fb-dot)' } : {})} interactionWidth={20} />
      <EdgeLabelRenderer>
        {kind === 'loop' ? (
          <div className={`fb-wlabel is-loop nodrag nopan${selected ? ' is-sel' : ''}${errors ? ' is-err' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }} onClick={select}>
            <Icon name="retry" size={14} />≤{tries ?? '?'} tries
          </div>
        ) : null}
        {kind === 'message' && showMark ? (
          <div className={`fb-wlabel nodrag nopan${selected ? ' is-sel' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }} onClick={select} aria-hidden>
            <Icon name="message" size={14} />
          </div>
        ) : null}
        {kind === 'dispatch' && showMark ? (
          <div className={`fb-wlabel nodrag nopan${selected ? ' is-sel' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }} onClick={select}>
            <span className="x-art">{(conn.fanOut ?? 1) > 1 ? `|||×${conn.fanOut}` : '1 at a time'}</span>
          </div>
        ) : null}
        {rest ? (
          <div className="fb-wtype is-rest" style={{ transform: intoEnd ? `translate(-50%, -100%) translate(${plus[0]}px, ${plus[1] - 14}px)` : `translate(-50%, -50%) translate(${plus[0]}px, ${plus[1]}px)` }}>
            {artifact}
          </div>
        ) : null}
        {lit && artifact && kind !== 'loop' && !vertical ? (
          // Above the wire on hover; under it when selected (the kind switch sits above).
          <div className="fb-wtype" style={{ transform: selected ? `translate(-50%, 0) translate(${plus[0]}px, ${plus[1] + 14}px)` : `translate(-50%, -100%) translate(${plus[0]}px, ${plus[1] - 14}px)` }}>
            {artifact}
          </div>
        ) : null}
        {plusShown ? (
          <button
            type="button"
            className="fb-wplus nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${plus[0]}px, ${plus[1]}px)` }}
            aria-label="Put a block on this wire"
            title="Put a block on this wire"
            tabIndex={-1}
            onMouseEnter={() => hoverWire(id, true)}
            onMouseLeave={() => hoverWire(null)}
            onClick={(e) => {
              e.stopPropagation();
              const at = { x: e.clientX, y: e.clientY + 16 };
              editThen(() => quickOnWire(id, at));
            }}
          >
            <Icon name="add" size={14} />
          </button>
        ) : null}
      </EdgeLabelRenderer>
      {selected && !readOnly && kind !== 'loop' && !vertical ? <WireTools id={id} kind={kind} x={lx} y={ly} /> : null}
    </>
  );
}

/** On the selected wire: its kind. Kind is a property of the wire, set after drawing. */
function WireTools({ id, kind, x, y }: { id: string; kind: WireData['kind']; x: number; y: number }) {
  const editing = useEditor((s) => !!s.draft);
  return (
    <EdgeToolbar edgeId={id} x={x} y={y - 22} alignY="bottom" isVisible className="fb-wtools nodrag nopan">
      <span role="radiogroup" aria-label="Connection kind" className="x-kinds">
        {PICKED_KINDS.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'is-on' : ''} title={`${WIRE[k].word}: ${WIRE[k].hint}${editing ? '' : ' (opens a draft)'}`} onClick={() => setWireKind(id, k)}>
            <WireGlyph kind={k} bare />
          </button>
        ))}
      </span>
    </EdgeToolbar>
  );
}

export const Wire = memo(WireView);

/** SVG marker definitions, rendered once inside the canvas. Colours follow the wire tokens. */
export function WireMarkers() {
  return (
    <svg className="fb-markers" aria-hidden width="0" height="0" style={{ position: 'absolute' }}>
      <defs>
        <marker id="fb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <path d="M0,0 L10,5 L0,10 z" className="m-fill" />
        </marker>
        <marker id="fb-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <path d="M1,1 L9,5 L1,9" className="m-line" fill="none" />
        </marker>
        <marker id="fb-dot" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="9" markerHeight="9" orient="auto" markerUnits="userSpaceOnUse">
          <circle cx="5" cy="5" r="3.5" className="m-ring" />
        </marker>
        <marker id="fb-fan" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M1,6 L11,1 M1,6 L11,6 M1,6 L11,11" className="m-line" fill="none" />
        </marker>
      </defs>
    </svg>
  );
}
