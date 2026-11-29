/** One list of problems, errors first (core's order): glyph + word, the block as a chip, what is
 *  wrong and how to fix it, and a Fix button when the fix is a pick. */
import type { Diagnostic, WorkflowFile } from '@flowbench/schema';
import { RULES } from '@flowbench/core';
import { useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { Chip, StepChip } from '../ui/Chip';
import { applyFix, fixLabel, reveal } from './fixes';

function Target({ d, doc, showWorkflow }: { d: Diagnostic; doc: WorkflowFile; showWorkflow: boolean }) {
  const { workflow, step, connection, entity } = d.at;
  const wf = workflow ? wfOf(doc, workflow) : undefined;
  const parts = [];
  if (wf && showWorkflow) parts.push(<Chip key="wf" kind="workflow" name={wf.name} id={wf.id} />);
  if (wf && step) {
    const s = wf.steps.find((x) => x.id === step);
    if (s) parts.push(<StepChip key="s" step={s} workflow={wf.id} />);
  } else if (wf && connection) {
    const c = wf.connections.find((x) => x.id === connection);
    const a = c && wf.steps.find((x) => x.id === c.from.step);
    const b = c && wf.steps.find((x) => x.id === c.to.step);
    if (a && b)
      parts.push(
        <span key="c" className="x-conn">
          <StepChip step={a} workflow={wf.id} />
          <span aria-hidden>→</span>
          <StepChip step={b} workflow={wf.id} />
        </span>,
      );
  } else if (entity && entity.kind !== 'param') parts.push(<Chip key="e" kind={entity.kind} name={entity.name} />);
  return <span className="x-target">{parts}</span>;
}

export function ProblemList({ items, showWorkflow = true, empty }: { items: Diagnostic[]; showWorkflow?: boolean; empty?: string }) {
  const doc = useEditor((s) => s.doc);
  if (!items.length) return <div className="fb-empty is-ok">✓ {empty ?? 'No problems. This workflow is ready to compile.'}</div>;
  return (
    <ul className="fb-problems">
      {items.map((d, i) => {
        const label = fixLabel(d);
        return (
          <li key={`${d.rule}-${i}`} className={d.level === 'error' ? 'is-err' : 'is-warn'} data-rule={d.rule}>
            <button type="button" className="x-main" onClick={() => reveal(d)} title={`${RULES[d.rule]?.summary ?? ''} (${d.rule})`}>
              <span className="x-lv">{d.level === 'error' ? '✗ Error' : '! Warning'}</span>
              <span className="x-msg">{d.message}</span>
            </button>
            <Target d={d} doc={doc} showWorkflow={showWorkflow} />
            {label ? (
              <button type="button" className="fb-btn is-small is-ghost x-fix" onClick={() => applyFix(d)}>
                {label}
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
