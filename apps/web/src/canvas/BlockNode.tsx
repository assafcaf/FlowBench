/**
 * A block on the canvas, redesigned as a set (round 2): a kind band (TypeIcon + kind word, problem
 * badge), the name, what it uses as one chip (agent, script or sub-workflow; its skills and rules
 * as icons beside it), and compact ports aligned on the card's edges.
 * - Trigger and End are terminals: rounded on the side where the flow starts or stops.
 * - Gate and Script · pass/fail are decisions: their outcomes are named, marked ports.
 * - A sub-workflow says how many blocks it holds and can be peeked at in place (Windmill style);
 *   double-click or Enter opens it.
 */
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { memo, useEffect, useMemo } from 'react';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { trailTo } from '../store/ops';
import { trailFor } from '../shell/wfTree';
import { Icon, TypeIcon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { STEP } from '../ui/types';
import { enterWorkflow } from './actions';
import { CTL_IN, CTL_OUT, IN, OUT } from './connect';
import type { BlockNode as BlockNodeT } from './derive';
import { positionsOf } from './derive';
import { RefChip } from './RefChip';
import { useCanvasUi } from './ui';

/** An outcome port's mark: what the decision means, in a glyph and its word. */
function outcomeIcon(name: string): IconName | undefined {
  if (/^(approve|approved|pass|yes|ok|accept)/i.test(name)) return 'check';
  if (/^(reject|rejected|fail|no|deny)/i.test(name)) return 'error';
  return undefined;
}

/** The blocks a sub-workflow holds, in reading order (rows, then left to right). */
function insideOf(doc: WorkflowFile, id: Slug) {
  const wf = doc.workflows.find((w) => w.id === id);
  if (!wf) return [];
  const pos = positionsOf(wf);
  return [...wf.steps].sort((a, b) => {
    const pa = pos[a.id] ?? { x: 0, y: 0 };
    const pb = pos[b.id] ?? { x: 0, y: 0 };
    return Math.abs(pa.y - pb.y) > 80 ? pa.y - pb.y : pa.x - pb.x;
  });
}

function Peek({ id, name }: { id: Slug; name: string }) {
  const doc = useEditor((s) => s.doc);
  const steps = useMemo(() => insideOf(doc, id), [doc, id]);
  const open = () => {
    const st = editor().getState();
    const cur = currentWorkflow(st);
    const trail = trailFor(st.doc, cur, st.route.screen === 'workflow' ? st.route.via : undefined, trailTo);
    useCanvasUi.getState().setPeek(null);
    enterWorkflow(id, trail);
  };
  return (
    <div className="x-peek nodrag nopan" role="group" aria-label={`Inside ${name}`} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <ol>
        {steps.map((s) => (
          <li key={s.id} className={`k-${s.kind}`}>
            <TypeIcon kind={{ step: s.kind }} size={12} />
            <span>{s.name}</span>
          </li>
        ))}
      </ol>
      <button type="button" className="x-open" onClick={open}>
        Open {name} <Icon name="arrow" size={12} />
      </button>
    </div>
  );
}

function BlockNodeView({ id, data, selected }: NodeProps<BlockNodeT>) {
  const { step, refs, more, inputs, outputs, errors, warnings, stack, detail } = data;
  // A sub-workflow block named like its workflow: the count and the peek say it; no echo chip.
  const main = step.kind === 'workflow' && data.main?.name === step.name && !data.main.missing ? undefined : data.main;
  const k = STEP[step.kind];
  const rows = Math.max(inputs.length, outputs.length);
  const hasIn = step.kind !== 'trigger';
  const hasOut = step.kind !== 'end';
  const decision = step.kind === 'gate' || step.kind === 'check';
  const doc = useEditor((s) => s.doc);
  const peek = useCanvasUi((s) => s.peek === id);
  const inside = step.kind === 'workflow' ? doc.workflows.find((w) => w.id === step.workflow)?.steps.length : undefined;
  // React Flow measures handles on mount and on resize only. A port renamed or swapped in place
  // (the block keeps its size, e.g. an edit from the Claude panel) would leave its wires undrawn,
  // so re-measure whenever the set of handles changes.
  const updateNodeInternals = useUpdateNodeInternals();
  const handles = `${hasIn}|${hasOut}|${inputs.map((p) => p.name).join(',')}|${outputs.map((p) => p.name).join(',')}`;
  useEffect(() => updateNodeInternals(id), [id, handles, updateNodeInternals]);
  return (
    <div
      className={['fb-block', `k-${step.kind}`, decision ? 'is-decision' : '', selected ? 'is-sel' : '', errors ? 'has-err' : warnings ? 'has-warn' : '', stack ? 'is-stacked' : '', peek ? 'is-peek' : ''].filter(Boolean).join(' ')}
      data-step={step.id}
    >
      <div className="x-head">
        {hasIn ? <Handle type="target" position={Position.Left} id={CTL_IN} className="fb-h is-ctl" /> : null}
        <span className="x-kind">
          <span className="x-tile">
            <TypeIcon kind={{ step: step.kind }} size={14} />
          </span>
          {k.word}
        </span>
        {stack ? (
          <span className="x-stack" title={stack.parallel > 1 ? `Up to ${stack.parallel} instances run at once${stack.forEach ? `, one per item in ${stack.forEach}` : ''}` : `Instances run one at a time${stack.forEach ? `, one per item in ${stack.forEach}` : ''}`}>
            {stack.parallel > 1 ? `×${stack.parallel}` : '1 at a time'}
          </span>
        ) : null}
        {errors || warnings ? (
          <span className={`x-badge ${errors ? 'is-err' : 'is-warn'}`} title={`${errors ? `${errors} error${errors > 1 ? 's' : ''}` : ''}${errors && warnings ? ', ' : ''}${warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : ''}`}>
            <Icon name={errors ? 'error' : 'warn'} size={12} />
            {errors || warnings}
          </span>
        ) : null}
        {hasOut ? <Handle type="source" position={Position.Right} id={CTL_OUT} className="fb-h is-ctl" /> : null}
      </div>
      <div className="x-name" title={step.name}>
        {step.name}
      </div>
      {detail ? (
        <div className={`x-detail${step.kind === 'gate' ? ' is-q' : ''}${detail.startsWith('/') ? ' is-cmd' : ''}`} title={detail}>
          {detail}
        </div>
      ) : null}
      {main || refs.length ? (
        <div className="x-refs">
          {main ? <RefChip kind={main.kind} name={main.name} {...(main.missing ? { missing: true } : {})} {...(main.kind === 'workflow' && step.kind === 'workflow' ? { id: step.workflow } : {})} /> : null}
          {refs.map((r) => (
            <RefChip key={`${r.kind}:${r.name}`} kind={r.kind} name={r.name} compact {...(r.missing ? { missing: true } : {})} {...(r.added ? { added: true } : {})} />
          ))}
          {more ? <span className="x-more" title={`${more} more in the inspector`}>+{more}</span> : null}
        </div>
      ) : null}
      {inside !== undefined ? (
        <button
          type="button"
          className="x-inside nodrag"
          aria-expanded={peek}
          title={peek ? 'Hide what is inside' : 'Peek inside without leaving this workflow (double-click opens it)'}
          onClick={(e) => {
            e.stopPropagation();
            useCanvasUi.getState().setPeek(peek ? null : id);
          }}
        >
          <Icon name="peek" size={12} />
          {inside} block{inside === 1 ? '' : 's'} inside
          <Icon name="caret" size={10} className="x-caret" />
        </button>
      ) : null}
      {rows ? (
        <div className="x-ports">
          {Array.from({ length: rows }, (_, i) => {
            const pi = inputs[i];
            const po = outputs[i];
            const oc = po && decision ? outcomeIcon(po.name) : undefined;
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
                  <span className={`x-out${po.fixed ? ' is-fixed' : ''}${decision ? ' is-outcome' : ''}${oc ? ` o-${oc}` : ''}`} title={`${decision ? 'Outcome' : 'Output'} ${po.name}${po.artifact ? ` · gives ${po.artifact}` : ''}`}>
                    {oc ? <Icon name={oc} size={12} className="x-oc" /> : null}
                    {po.name}
                    <Handle type="source" position={Position.Right} id={OUT + po.name} className="fb-h" aria-label={`${decision ? 'Outcome' : 'Output'} ${po.name}${po.artifact ? `, gives ${po.artifact}` : ''}`} />
                  </span>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </div>
      ) : null}
      {peek && step.kind === 'workflow' ? <Peek id={step.workflow} name={data.main?.name ?? step.name} /> : null}
    </div>
  );
}

export const BlockNode = memo(BlockNodeView);
