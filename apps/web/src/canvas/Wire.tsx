/**
 * Wires drawn by connection kind (docs/03 §4.3): handoff solid + filled arrow; dispatch heavy +
 * fan; message dashed, open circle at the start, open arrow, envelope; after dotted + open
 * arrow, no label; loop dashed over the row, "↺ ≤n tries". The artifact chip sits mid-wire.
 */
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from '@xyflow/react';
import { memo } from 'react';
import { Chip } from '../ui/Chip';
import type { WireEdge } from './derive';

/** Marker ids defined once in <WireMarkers/>. */
const END: Record<string, string> = {
  handoff: 'url(#fb-arrow)',
  dispatch: 'url(#fb-fan)',
  message: 'url(#fb-open)',
  after: 'url(#fb-open)',
  loop: 'url(#fb-arrow)',
};

/** Orthogonal polyline with rounded corners. */
function rounded(pts: Array<[number, number]>, r = 8): string {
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

/** A wire that goes back: leaves right, runs at `y` (over or under the row), enters from the left. */
function aroundPath(sx: number, sy: number, tx: number, ty: number, y: number): { d: string; lx: number; ly: number } {
  const out = sx + 18;
  const inn = tx - 18;
  return { d: rounded([[sx, sy], [out, sy], [out, y], [inn, y], [inn, ty], [tx, ty]]), lx: (out + inn) / 2, ly: y };
}

function WireView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps<WireEdge>) {
  if (!data) return null;
  const { kind, artifact, conn, errors, around, lane } = data;
  let path: string;
  let lx: number;
  let ly: number;
  if (around !== undefined || kind === 'loop') {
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
  }
  const span = Math.abs(targetX - sourceX);
  // The name shows when it adds something: the type differs from the port it leaves, and fits.
  const compact = span < 100 || artifact === conn.from.port;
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
        interactionWidth={14}
      />
      {kind !== 'after' ? (
        <EdgeLabelRenderer>
          <div className={`fb-wlabel nodrag nopan${selected ? ' is-sel' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}>
            {kind === 'loop' ? (
              <span className={`x-loop${errors ? ' is-err' : ''}`} title={`Goes back for another try; at most ${tries ?? '?'} tries${conn.onExhausted ? `, then ${conn.onExhausted}` : ', then the run stops and asks you'}`}>
                ↺ ≤{tries ?? '?'} tries
              </span>
            ) : (
              <>
                {kind === 'message' ? (
                  <span className="x-env" title="Message: a note to a running step" aria-label="Message">
                    ✉
                  </span>
                ) : null}
                {kind === 'dispatch' ? (
                  <span className="x-multi" title={(conn.fanOut ?? 1) > 1 ? `Up to ${conn.fanOut} at once` : 'One at a time'}>
                    {(conn.fanOut ?? 1) > 1 ? `|||×${conn.fanOut}` : '≡'}
                  </span>
                ) : null}
                {artifact ? <Chip kind="artifact" name={artifact} compact={compact} /> : null}
              </>
            )}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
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
