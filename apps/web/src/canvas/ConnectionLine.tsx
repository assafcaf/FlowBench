/** The wire being drawn: --focus when the port under the cursor accepts it, --failed-solid with
 *  the reason when it does not (docs/03 §4.3). */
import { getSmoothStepPath, type ConnectionLineComponentProps } from '@xyflow/react';
import { useWireReason } from './wireReason';

export function ConnectionLine({ fromX, fromY, toX, toY, fromPosition, toPosition, connectionStatus }: ConnectionLineComponentProps) {
  const reason = useWireReason((s) => s.reason);
  const [d] = getSmoothStepPath({ sourceX: fromX, sourceY: fromY, targetX: toX, targetY: toY, sourcePosition: fromPosition, targetPosition: toPosition, borderRadius: 10 });
  const bad = connectionStatus === 'invalid';
  return (
    <g className={`fb-drawing${bad ? ' is-bad' : connectionStatus === 'valid' ? ' is-ok' : ''}`}>
      <path d={d} fill="none" />
      <circle cx={toX} cy={toY} r={4} />
      {bad && reason ? (
        <foreignObject x={toX + 12} y={toY + 10} width={300} height={120} style={{ overflow: 'visible' }}>
          <div className="fb-reason" role="status">
            <span aria-hidden>✗ </span>
            {reason}
          </div>
        </foreignObject>
      ) : null}
    </g>
  );
}
