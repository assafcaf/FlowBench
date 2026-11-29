/**
 * Wires drawn by connection kind (docs/03 §4.3): handoff solid + filled arrow; dispatch heavy +
 * fan; message dashed, open circle at the start, open arrow, envelope; after dotted + open
 * arrow, no label; loop dashed over the row, "↺ ≤n tries". The artifact chip sits mid-wire.
 */
import { BaseEdge, EdgeLabelRenderer, EdgeToolbar, getSmoothStepPath, type EdgeProps } from '@xyflow/react';
import { createContext, memo, useContext } from 'react';
import { editor, useEditor } from '../store/editor';
import { editThen } from '../ui/editGate';
import { Icon } from '../ui/Icon';
import { ICON } from '../ui/icons';
import { WIRE } from '../ui/types';
import { quickOnWire, setWireKind } from './actions';
import { WireGlyph } from './WireGlyph';
import { openChipAt, RefChip } from './RefChip';
import type { WireData, WireEdge } from './derive';
import { rounded, type WireIn, type WireRoute } from './route';

/** Marker ids defined once in <WireMarkers/>. */
const END: Record<string, string> = {
  handoff: 'url(#fb-arrow)',
  dispatch: 'url(#fb-fan)',
  message: 'url(#fb-open)',
  after: 'url(#fb-open)',
  loop: 'url(#fb-arrow)',
};

/** A wire that goes back: leaves right, runs at `y` (over or under the row), enters from the left. */
function aroundPath(sx: number, sy: number, tx: number, ty: number, y: number): { d: string; lx: number; ly: number } {
  const out = sx + 18;
  const inn = tx - 18;
  return { d: rounded([[sx, sy], [out, sy], [out, y], [inn, y], [inn, ty], [tx, ty]]), lx: (out + inn) / 2, ly: y };
}

/** Routes computed by the canvas for every wire (route.ts), so labels never collide. */
export const RoutesContext = createContext<Map<string, WireRoute>>(new Map());

/** Label sizes the router plans with (flow px). */
export function labelSize(d: WireData): WireIn['label'] {
  if (d.kind === 'after') return undefined;
  const h = 24;
  if (d.kind === 'loop') return { full: 92, compact: 92, h };
  const extra = (d.kind === 'message' ? 20 : 0) + (d.kind === 'dispatch' ? 42 : 0);
  if (!d.artifact) return extra ? { full: extra + 8, compact: extra + 8, h } : undefined;
  // The name shows when it adds something: not when it repeats the port the wire leaves.
  const compact = 28 + extra;
  return { full: d.artifact === d.conn.from.port ? compact : Math.round(d.artifact.length * 7.4 + 34 + extra), compact, h };
}

function WireView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps<WireEdge>) {
  if (!data) return null;
  const { kind, artifact, conn, errors, around, lane } = data;
  const planned = useContext(RoutesContext).get(id);
  let path: string;
  let lx: number;
  let ly: number;
  let compact = false;
  let hidden = false;
  if (planned) {
    path = rounded(planned.pts, 10);
    if (planned.label) {
      lx = planned.label.x;
      ly = planned.label.y;
      compact = planned.label.compact || artifact === conn.from.port;
    } else {
      // No free room: shown only while the wire is selected, on its longest stretch.
      hidden = true;
      const segs = planned.pts.slice(1).map((p, i) => [planned.pts[i]!, p] as const);
      const [a, b] = segs.reduce((m, s) => (Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]) > Math.hypot(m[1][0] - m[0][0], m[1][1] - m[0][1]) ? s : m));
      lx = (a[0] + b[0]) / 2;
      ly = (a[1] + b[1]) / 2;
    }
  } else if (around !== undefined || kind === 'loop') {
    const p = aroundPath(sourceX, sourceY, targetX, targetY, around ?? Math.min(sourceY, targetY) - 60);
    path = p.d;
    lx = p.lx;
    ly = p.ly;
  } else {
    const mid = (sourceX + targetX) / 2 + lane;
    const [d, x, y] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10, offset: 18, centerX: Math.min(Math.max(mid, sourceX + 14), targetX - 14) });
    path = d;
    lx = x;
    ly = y;
    compact = Math.abs(targetX - sourceX) < 100;
  }
  const cls = ['fb-wire', `w-${kind}`, selected ? 'is-sel' : '', errors ? 'is-err' : ''].filter(Boolean).join(' ');
  const tries = conn.maxAttempts;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className={cls}
        markerEnd={END[kind]}
        {...(kind === 'message' ? { markerStart: 'url(#fb-dot)' } : {})}
        interactionWidth={20}
      />
      {kind !== 'after' && (!hidden || selected) ? (
        <EdgeLabelRenderer>
          <div
            className={`fb-wlabel nodrag nopan${selected ? ' is-sel' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            onClick={(e) => {
              if (openChipAt(e)) return;
              editor().getState().select({ kind: 'connection', id });
            }}
          >
            {kind === 'loop' ? (
              <span className={`x-loop${errors ? ' is-err' : ''}`} title={`Goes back for another try; at most ${tries ?? '?'} tries${conn.onExhausted ? `, then ${conn.onExhausted}` : ', then the run stops and asks you'}`}>
                <Icon name="retry" size={14} className="x-lg" />
                ≤{tries ?? '?'} tries
              </span>
            ) : (
              <>
                {kind === 'message' ? (
                  <span className="x-env" title="Message: a note to a running step" aria-label="Message">
                    <Icon name="message" size={14} />
                  </span>
                ) : null}
                {kind === 'dispatch' ? (
                  <span className="x-multi" title={(conn.fanOut ?? 1) > 1 ? `Up to ${conn.fanOut} at once` : 'One at a time'}>
                    {(conn.fanOut ?? 1) > 1 ? `|||×${conn.fanOut}` : '≡'}
                  </span>
                ) : null}
                {artifact ? <RefChip kind="artifact" name={artifact} compact={compact && !selected} /> : null}
              </>
            )}
          </div>
        </EdgeLabelRenderer>
      ) : null}
      {selected ? <WireTools id={id} kind={kind} x={lx} y={ly} /> : null}
    </>
  );
}

/** On the selected wire: switch its kind, or put a block on it. Kind is a property of the wire,
 *  set after drawing (no pre-armed "Draw" mode). */
function WireTools({ id, kind, x, y }: { id: string; kind: WireData['kind']; x: number; y: number }) {
  const editing = useEditor((s) => !!s.draft);
  return (
    <EdgeToolbar edgeId={id} x={x} y={y - 18} alignY="bottom" isVisible className="fb-wtools nodrag nopan">
      {kind === 'loop' ? (
        <span className="x-note">Loop: tries and what happens after them are in the inspector</span>
      ) : (
        <>
          <span role="radiogroup" aria-label="Connection kind" className="x-kinds">
            {(['handoff', 'dispatch', 'message', 'after'] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'is-on' : ''} title={`${WIRE[k].word}: ${WIRE[k].hint}${editing ? '' : ' (opens a draft)'}`} onClick={() => setWireKind(id, k)}>
                <WireGlyph kind={k} bare />
              </button>
            ))}
          </span>
          <button type="button" className="x-ins" title="Put a block on this wire" onClick={(e) => {
              const at = { x: e.clientX, y: e.clientY + 16 };
              editThen(() => quickOnWire(id, at));
            }}>
            {ICON.add} Block
          </button>
        </>
      )}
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
