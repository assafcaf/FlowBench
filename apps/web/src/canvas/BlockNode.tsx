/** A block on the canvas: compact card with kind, name, the main reference chip, ≤ 3 more chips
 *  + "+n", ports with handles, a problem badge and, for dispatch receivers, a stack. */
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { memo, useEffect } from 'react';
import { ENTITY, STEP } from '../ui/types';
import { CTL_IN, CTL_OUT, IN, OUT } from './connect';
import type { BlockNode as BlockNodeT } from './derive';
import { RefChip } from './RefChip';

function BlockNodeView({ id, data, selected }: NodeProps<BlockNodeT>) {
  const { step, main, refs, more, inputs, outputs, errors, warnings, stack, detail } = data;
  const k = STEP[step.kind];
  const rows = Math.max(inputs.length, outputs.length);
  const hasIn = step.kind !== 'trigger';
  const hasOut = step.kind !== 'end';
  // React Flow measures handles on mount and on resize only. A port renamed or swapped in place
  // (the block keeps its size, e.g. an edit from the Claude panel) would leave its wires undrawn,
  // so re-measure whenever the set of handles changes.
  const updateNodeInternals = useUpdateNodeInternals();
  const handles = `${hasIn}|${hasOut}|${inputs.map((p) => p.name).join(',')}|${outputs.map((p) => p.name).join(',')}`;
  useEffect(() => updateNodeInternals(id), [id, handles, updateNodeInternals]);
  return (
    <div
      className={['fb-block', `k-${step.kind}`, selected ? 'is-sel' : '', errors ? 'has-err' : warnings ? 'has-warn' : '', stack ? 'is-stacked' : ''].filter(Boolean).join(' ')}
      data-step={step.id}
    >
      {stack ? (
        <span className="x-stack" title={stack.parallel > 1 ? `Up to ${stack.parallel} instances run at once${stack.forEach ? `, one per item in ${stack.forEach}` : ''}` : `Instances run one at a time${stack.forEach ? `, one per item in ${stack.forEach}` : ''}`}>
          {stack.parallel > 1 ? `||| ×${stack.parallel}` : '≡'}
        </span>
      ) : null}
      {errors || warnings ? (
        <span className={`x-badge ${errors ? 'is-err' : 'is-warn'}`} title={`${errors ? `${errors} error${errors > 1 ? 's' : ''}` : ''}${errors && warnings ? ', ' : ''}${warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : ''}`}>
          {errors ? `✗ ${errors}` : `! ${warnings}`}
        </span>
      ) : null}
      <div className="x-head">
        {hasIn ? <Handle type="target" position={Position.Left} id={CTL_IN} className="fb-h is-ctl" /> : null}
        <span className="x-kind">
          <span className="x-g" style={{ color: k.hue }} aria-hidden>
            {step.kind === 'workflow' ? ENTITY.workflow.glyph : k.glyph}
          </span>
          {step.kind === 'workflow' ? 'Sub-workflow' : k.word}
        </span>
        {hasOut ? <Handle type="source" position={Position.Right} id={CTL_OUT} className="fb-h is-ctl" /> : null}
      </div>
      <div className="x-name" title={step.name}>
        {step.name}
      </div>
      {detail ? (
        <div className="x-detail" title={detail}>
          {detail}
        </div>
      ) : null}
      {main || refs.length ? (
        <div className="x-refs">
          {main ? <RefChip kind={main.kind} name={main.name} {...(main.missing ? { missing: true } : {})} {...(main.kind === 'workflow' && step.kind === 'workflow' ? { id: step.workflow } : {})} /> : null}
          {refs.map((r) => (
            <RefChip key={`${r.kind}:${r.name}`} kind={r.kind} name={r.name} {...(r.missing ? { missing: true } : {})} {...(r.added ? { added: true } : {})} />
          ))}
          {more ? <span className="x-more" title={`${more} more in the inspector`}>+{more}</span> : null}
        </div>
      ) : null}
      {rows ? (
        <div className="x-ports">
          {Array.from({ length: rows }, (_, i) => {
            const pi = inputs[i];
            const po = outputs[i];
            return (
              <div className="x-row" key={i}>
                {pi ? (
                  <span className={`x-in${pi.required ? '' : ' is-opt'}`} title={`Input ${pi.name}${pi.artifact ? ` · takes ${pi.artifact}` : ''}${pi.required ? '' : ' · optional'}`}>
                    <Handle type="target" position={Position.Left} id={IN + pi.name} className="fb-h" aria-label={`Input ${pi.name}${pi.artifact ? `, takes ${pi.artifact}` : ''}`} />
                    {pi.name}
                  </span>
                ) : (
                  <span />
                )}
                {po ? (
                  <span className={`x-out${po.fixed ? ' is-fixed' : ''}`} title={`Output ${po.name}${po.artifact ? ` · gives ${po.artifact}` : ''}`}>
                    {po.name}
                    <Handle type="source" position={Position.Right} id={OUT + po.name} className="fb-h" aria-label={`Output ${po.name}${po.artifact ? `, gives ${po.artifact}` : ''}`} />
                  </span>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export const BlockNode = memo(BlockNodeView);
