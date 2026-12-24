/**
 * A block on the canvas (round 3, compact card; n8n, Retool): the kind icon and the name on one
 * line, what it uses under it (agent or script, its skills and rules as "+n"), nothing else. The
 * kind word, the trigger command and the gate question live in the inspector.
 * - Ports are dots on the card's edges, named on hover, on selection and while a wire is drawn.
 * - A decision (Gate, Script · pass/fail) names its outcomes in plain words beside their dots.
 * - A sub-workflow has one stacked edge and a quiet peek ("5 blocks"); double-click opens it.
 * Geometry comes from layout.ts (`CARD`), so estimates, handles and the card agree.
 */
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { memo, useEffect, useMemo } from 'react';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { looseStep, needsOf } from '@flowbench/core';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { trailTo } from '../store/ops';
import { trailFor } from '../shell/wfTree';
import { Icon, TypeIcon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { looseMark, looseWords } from '../ui/loose';
import { enterWorkflow } from './actions';
import { CTL_IN, CTL_IN_B, CTL_IN_T, CTL_OUT, CTL_OUT_B, CTL_OUT_T, IN, OUT } from './connect';
import type { BlockNode as BlockNodeT } from './derive';
import { positionsOf, spread } from './derive';
import { CARD, estimateSize, hasRefLine, isPill } from './layout';
import { refHref } from './RefChip';
import { useCanvasUi } from './ui';
import { useCanvasMode } from './mode';
import { asShown } from '../store/names';
import { shownName } from '@flowbench/core';

/** The blocks a sub-workflow holds, in reading order (rows, then left to right). */
function insideOf(doc: WorkflowFile, id: Slug) {
  const wf = asShown(doc).workflows.find((w) => w.id === id);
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
          <li key={s.id}>
            <TypeIcon kind={{ step: s.kind }} size={14} />
            <span>{shownName(s)}</span>
          </li>
        ))}
      </ol>
      <button type="button" className="x-open" onClick={open}>
        Open {name} <Icon name="arrow" size={14} />
      </button>
    </div>
  );
}


function BlockNodeView({ id, data, selected }: NodeProps<BlockNodeT>) {
  const { step, refs, inputs, outputs, errors, warnings, stack, portY } = data;
  const k = STEP[step.kind];
  const hasIn = step.kind !== 'trigger';
  const hasOut = step.kind !== 'end';
  const decision = step.kind === 'gate' || step.kind === 'check';
  const mode = useCanvasMode();
  const editorDoc = useEditor((s) => s.doc);
  const doc = mode.doc ?? editorDoc;
  const peekOn = useCanvasUi((s) => s.peek === id);
  const peek = !mode.readOnly && peekOn;
  const mark = mode.run?.get(step.id);
  const inside = step.kind === 'workflow' ? doc.workflows.find((w) => w.id === step.workflow)?.steps.length : undefined;
  // A sub-workflow named like its workflow: the peek says what it runs; no echo of the name.
  const main = step.kind === 'workflow' && data.main?.name === shownName(step) && !data.main.missing ? undefined : data.main;
  const { width: w, height: h } = estimateSize(step);
  const pill = isPill(step);
  const refLine = hasRefLine(step);
  const outcomeTop = CARD.pad + CARD.line + (refLine ? CARD.ref : 0) + 2;
  // React Flow measures handles on mount and on resize only: re-measure when the set changes.
  const updateNodeInternals = useUpdateNodeInternals();
  const handles = `${hasIn}|${hasOut}|${inputs.map((p) => `${p.name}@${portY?.in[p.name] ?? ''}`).join(',')}|${outputs.map((p) => `${p.name}@${portY?.out[p.name] ?? ''}`).join(',')}`;
  useEffect(() => updateNodeInternals(id), [id, handles, updateNodeInternals]);
  const extra = refs.length;
  const needs = needsOf(step);
  const missing = main?.missing || refs.some((r) => r.missing);
  // ADR-0068: a goal and a bound, the order of the work left to its agent; derived, never stored
  const loose = useMemo(() => looseStep(new Map(doc.library.agents.map((a) => [a.name, a])), step), [doc.library.agents, step]);
  return (
    <div
      className={['fb-block', `k-${step.kind}`, pill ? 'is-pill' : '', decision ? 'is-decision' : '', selected ? 'is-sel' : '', errors ? 'has-err' : warnings ? 'has-warn' : '', stack ? 'is-stacked' : '', peek ? 'is-peek' : '', mark ? `rs-${mark.state}` : ''].filter(Boolean).join(' ')}
      data-step={step.id}
      style={{ height: h, width: w }}
    >
      {/* An After between two cards of one column runs straight down between these (never dragged). */}
      <Handle type="source" position={Position.Top} id={CTL_OUT_T} className="fb-h is-v" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} id={CTL_OUT_B} className="fb-h is-v" isConnectable={false} />
      <Handle type="target" position={Position.Top} id={CTL_IN_T} className="fb-h is-v" isConnectable={false} />
      <Handle type="target" position={Position.Bottom} id={CTL_IN_B} className="fb-h is-v" isConnectable={false} />
      {hasIn ? <Handle type="target" position={Position.Left} id={CTL_IN} className="fb-h is-ctl" style={{ top: inputs.length ? 6 : h / 2 }} /> : null}
      {hasOut ? <Handle type="source" position={Position.Right} id={CTL_OUT} className="fb-h is-ctl" style={{ top: outputs.length ? 6 : h / 2 }} /> : null}
      <div className="x-line">
        <span className="x-kind" title={k.word}>
          <TypeIcon kind={{ step: step.kind }} size={16} />
        </span>
        <span className="x-name">{shownName(step)}</span>
        {mark && mark.state !== 'idle' ? (
          <span className={`x-rs is-${mark.tone}`} title={mark.badge ? `${mark.word} · ${mark.badge}` : mark.word}>
            <Icon name={mark.icon} size={14} />
            <span className="sr">{mark.word}</span>
          </span>
        ) : null}
        {errors || warnings ? (
          <span className={`x-badge ${errors ? 'is-err' : 'is-warn'}`}>
            <Icon name={errors ? 'error' : 'warn'} size={14} />
            {errors || warnings}
          </span>
        ) : null}
      </div>
      {refLine ? (
        <div className="x-ref">
          {main ? (
            <span className={`x-use${missing ? ' is-missing' : ''}`} {...(refHref(main.kind, main.name, step.kind === 'workflow' ? step.workflow : undefined) ? { 'data-href': refHref(main.kind, main.name, step.kind === 'workflow' ? step.workflow : undefined) } : {})}>
              {main.missing ? <Icon name="error" size={14} /> : <TypeIcon kind={{ entity: main.kind === 'step' ? 'agent' : (main.kind as 'agent') }} size={14} />}
              <span className="x-t">{main.name}</span>
            </span>
          ) : null}
          {needs.length ? (
            <span className="x-need" title={`Needs ${needs.map((n) => `a ${n.capability}`).join(' and ')}: each repo picks the plugin`}>
              {needs[0]!.capability}
              {needs.length > 1 ? ` +${needs.length - 1}` : ''}
            </span>
          ) : null}
          {extra ? <span className="x-more">+{extra}</span> : null}
          {loose ? (
            <span className="x-loose" data-loose={loose.turns} title={looseWords(loose)}>
              <Icon name="loop" size={14} />
              <span aria-hidden="true">{looseMark(loose)}</span>
              <span className="sr">{looseWords(loose)}</span>
            </span>
          ) : null}
          {inside !== undefined ? (
            <button
              type="button"
              className="x-inside nodrag"
              {...(mode.readOnly ? {} : { 'aria-expanded': peek })}
              aria-label={mode.readOnly ? `Open ${shownName(step)}: ${inside} block${inside === 1 ? '' : 's'}` : `${inside} block${inside === 1 ? '' : 's'} inside: peek`}
              onClick={(e) => {
                e.stopPropagation();
                if (mode.readOnly) mode.open?.(id);
                else useCanvasUi.getState().setPeek(peek ? null : id);
              }}
            >
              <Icon name={mode.readOnly ? 'arrow' : 'peek'} size={14} />
              {mark?.badge ?? `${inside} block${inside === 1 ? '' : 's'}`}
            </button>
          ) : null}
        </div>
      ) : null}
      {decision
        ? outputs.map((po, i) => (
            <span key={po.name} className={`x-oc${/^(reject|rejected|fail|no|deny)/i.test(po.name) ? ' is-no' : ''}`} style={{ top: outcomeTop + i * CARD.outcome }}>
              {po.name}
              <Handle type="source" position={Position.Right} id={OUT + po.name} className="fb-h" />
            </span>
          ))
        : outputs.map((po, i) => (
            <span key={po.name} className="x-port is-out" style={{ top: portY?.out[po.name] ?? spread(i, outputs.length, h) }}>
              <Handle type="source" position={Position.Right} id={OUT + po.name} className="fb-h" />
              <span className="x-pl">{po.name}</span>
            </span>
          ))}
      {inputs.map((pi, i) => (
        <span key={pi.name} className={`x-port is-in${pi.required ? '' : ' is-opt'}`} style={{ top: portY?.in[pi.name] ?? spread(i, inputs.length, h) }}>
          <Handle type="target" position={Position.Left} id={IN + pi.name} className="fb-h" />
          <span className="x-pl">{pi.name}</span>
        </span>
      ))}
      {peek && step.kind === 'workflow' ? <Peek id={step.workflow} name={data.main?.name ?? shownName(step)} /> : null}
    </div>
  );
}

export const BlockNode = memo(BlockNodeView);
