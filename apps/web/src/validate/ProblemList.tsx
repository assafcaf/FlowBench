/** One list of problems, errors first (core's order), one row per cause: icon + word, the block as
 *  a chip, what is wrong and how to fix it in the screen's words, and a Fix button when the fix is
 *  a pick. Problems that only follow from another fold under it. */
import type { Diagnostic, WorkflowFile } from '@flowbench/schema';
import { RULES } from '@flowbench/core';
import { useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { Chip, StepChip } from '../ui/Chip';
import { Icon } from '../ui/Icon';
import { checkedLine, groupByCause } from './diagnostics';
import { applyFix, fixLabel, isModelMap, openModelMap, reveal } from './fixes';
import { WEB_RULES } from './webChecks';
import { ruleWords, screenWords } from './words';
import './validate.css';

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
          <Icon name="arrow" size={12} className="x-arr" />
          <StepChip step={b} workflow={wf.id} />
        </span>,
      );
  } else if (entity && entity.kind !== 'param') parts.push(<Chip key="e" kind={entity.kind} name={entity.name} />);
  // A missing model mapping is fixed on the Project page, not on the agent.
  if (isModelMap(d))
    parts.push(
      <button key="map" type="button" className="fb-link x-maplink" onClick={() => openModelMap()}>
        Model map <Icon name="caret" size={12} />
      </button>,
    );
  return <span className="x-target">{parts}</span>;
}

export function ProblemList({ items, showWorkflow = true, empty }: { items: Diagnostic[]; showWorkflow?: boolean; empty?: string }) {
  const doc = useEditor((s) => s.doc);
  if (!items.length)
    return (
      <div className="fb-empty is-ok">
        <Icon name="check" size={14} /> {empty ?? `Checked ${checkedLine(doc)}: no problems.`}
      </div>
    );
  return (
    <ul className="fb-problems">
      {groupByCause(items).map(({ d, follows }, i) => {
        const label = fixLabel(d);
        return (
          <li key={`${d.rule}-${i}`} className={d.level === 'error' ? 'is-err' : 'is-warn'} data-rule={d.rule}>
            <button type="button" className="x-main" onClick={() => reveal(d)} title={ruleWords(RULES[d.rule]?.summary ?? WEB_RULES[d.rule])}>
              <span className="x-lv">
                <Icon name={d.level === 'error' ? 'error' : 'warn'} size={14} />
                {d.level === 'error' ? 'Error' : 'Warning'}
              </span>
              <span className="x-msg">{screenWords(d.message)}</span>
            </button>
            <Target d={d} doc={doc} showWorkflow={showWorkflow} />
            {label ? (
              <button type="button" className="fb-btn is-small is-ghost x-fix" onClick={() => applyFix(d)}>
                {label}
              </button>
            ) : null}
            {follows.length ? <Follows d={d} follows={follows} doc={doc} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** "5 later blocks can't start either, because of this": the follow-on rows, as chips. */
function Follows({ d, follows, doc }: { d: Diagnostic; follows: Diagnostic[]; doc: WorkflowFile }) {
  const wf = d.at.workflow ? wfOf(doc, d.at.workflow) : undefined;
  const n = follows.length;
  const what = d.rule === 'C27' ? "can't start either: fix this one first" : "can't reach an End either: fix this one first";
  return (
    <details className="x-follows" data-follows={n}>
      <summary>
        {n} later block{n === 1 ? '' : 's'} {what}
      </summary>
      <span className="fb-chiprow">
        {follows.map((f, i) => {
          const s = wf?.steps.find((x) => x.id === f.at.step);
          return s && wf ? <StepChip key={i} step={s} workflow={wf.id} /> : <span key={i}>{screenWords(f.message)}</span>;
        })}
      </span>
    </details>
  );
}
