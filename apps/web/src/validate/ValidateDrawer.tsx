/** The Problems drawer: a bottom drawer over the canvas with the whole file's problems, what was
 *  checked, and what a new project still needs (to do: not a problem, not ready either). */
import { useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { entityHref } from '../store/route';
import { Segmented } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { checkedLine, errorsOf, runTodosOf, todosOf, useDiagnostics, warningsOf, type Todo } from './diagnostics';
import { todosWord } from '../ui/stateWords';
import { ProblemList } from './ProblemList';
import './validate.css';

export function ValidateDrawer() {
  const diags = useDiagnostics();
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const [scope, setScope] = useState<'all' | 'here'>('all');
  const items = scope === 'all' ? diags : diags.filter((d) => d.at.workflow === wfId);
  const e = errorsOf(diags).length;
  const w = warningsOf(diags).length;
  const todos = todosOf(doc);
  // What keeps a version from running, not an error yet (F31, F32): counted here as Run and Save version quote it.
  const t = e ? 0 : runTodosOf(doc).length;
  return (
    <section className="fb-drawer" aria-label="Problems">
      <header>
        <h2>Problems</h2>
        <span className="x-sum">
          {e ? (
            <span className="st-err">
              <Icon name="error" size={14} /> {e} error{e > 1 ? 's' : ''}
            </span>
          ) : t ? (
            <span className="st-todo">
              <Icon name="todo" size={14} /> {todosWord(t)} before this can run
            </span>
          ) : (
            <span className="st-ok">
              <Icon name="check" size={14} /> No errors
            </span>
          )}
          {w ? (
            <span className="st-warn">
              <Icon name="warn" size={14} /> {w} warning{w > 1 ? 's' : ''}
            </span>
          ) : null}
          <span className="x-note">{e ? 'Compile shows the saved version until the errors are fixed.' : t ? 'A version saved now is kept, but does not run.' : 'Warnings still compile.'}</span>
          <span className="fb-checked">Checked {checkedLine(doc)}</span>
        </span>
        <Segmented
          small
          label="Which problems"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'all', label: 'Whole project' },
            { value: 'here', label: 'This workflow' },
          ]}
        />
        <button type="button" className="fb-btn is-quiet is-small" onClick={() => editor().getState().setUi({ drawer: false })} aria-label="Close problems">
          <Icon name="close" />
        </button>
      </header>
      <div className="x-body">
        {todos.length ? (
          <ul className="fb-todos" aria-label="To do">
            {todos.map((t) => (
              <li key={t.text}>
                <Icon name="todo" size={14} className="x-g" />
                <TodoLink todo={t} />
              </li>
            ))}
          </ul>
        ) : null}
        <ProblemList items={items} showWorkflow={scope === 'all'} {...(t ? { empty: `Checked ${checkedLine(doc)}: nothing else to fix.` } : {})} />
      </div>
    </section>
  );
}

/** A to-do opens where it is done: the agent's page, the step (selected, inspector open), or the workflow. */
function TodoLink({ todo }: { todo: Todo }) {
  if (todo.agent) return <a href={entityHref('agent', todo.agent, true)}>{todo.text}</a>;
  const { workflow, step } = todo;
  if (!workflow) return <>{todo.text}</>;
  const go = () => (step ? editor().getState().goToStep(workflow, step) : editor().getState().navigate({ screen: 'workflow', workflow }));
  return (
    <button type="button" className="fb-link" onClick={go}>
      {todo.text}
    </button>
  );
}
