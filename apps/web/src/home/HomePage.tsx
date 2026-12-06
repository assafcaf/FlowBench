/**
 * The project home (`#/p/<project>`). Round 3 (Apple-style subtraction): the project's
 * description (the header names it), one quiet status line (compile, last dry run), one quiet
 * Library line (round 4: the project's other half), and the workflows as an equal-width gallery
 * of pictures, ending in "New workflow" where the next one goes. Everything else on the old home (facts row, Compile and Dress cards,
 * Library and Versions cards) had its own home in the sidebar or the header and is gone.
 * Patterns: Vercel project overview (status line), Apple Freeform / Figma file browser (gallery).
 */
import type { Slug, Workflow, WorkflowFile } from '@flowbench/schema';
import { useMemo, useRef, useState, useEffect } from 'react';
import { editor, useEditor } from '../store/editor';
import { addWorkflow, cannotDeleteWorkflow, cannotSwitchStart, moveWorkflow, removeWorkflow, setStartable } from '../store/ops';
import { useProjects } from '../store/projects';
import { href, workflowHref } from '../store/route';
import { compileDoc } from '../preview/compile';
import { Button } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { PageHead } from '../ui/PageHead';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { errorsOf, useDiagnostics, warningsOf } from '../validate/diagnostics';
import { problemsByWorkflow, workflowForest, type ForestNode } from '../shell/wfTree';
import { MiniGraph } from './MiniGraph';
import { readDress } from './dressRecord';
import { ago } from './bits';
import './home.css';
import { asShown } from '../store/names';

const KINDS: EntityKind[] = ['agent', 'skill', 'rule', 'artifact', 'script', 'plugin'];
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const edit = (fn: (d: WorkflowFile) => void) => editThen(() => editor().getState().edit(fn));

/** A project nobody has started on: no Library, and only Trigger → End in its workflows. */
const isBlank = (doc: WorkflowFile) => KINDS.every((k) => !doc.library[COLLECTION[k]]?.length) && doc.workflows.every((w) => w.steps.every((s) => s.kind === 'trigger' || s.kind === 'end'));

export function HomePage() {
  const doc = useEditor((s) => s.doc);
  const [adding, setAdding] = useState(false);
  return (
    <div className="fb-page fb-home">
      {doc.harness.description ? <PageHead line={doc.harness.description} /> : null}
      <StatusLine doc={doc} />
      <LibraryLine doc={doc} />
      {isBlank(doc) ? <FirstRun doc={doc} /> : null}
      <Gallery doc={doc} adding={adding} add={() => setAdding(true)} done={() => setAdding(false)} />
    </div>
  );
}

/** One quiet line: does it compile, and the last dry run of a dress (only a real one). */
function StatusLine({ doc }: { doc: WorkflowFile }) {
  const diags = useDiagnostics();
  const project = useProjects((r) => r.current);
  const e = errorsOf(diags).length;
  const w = warningsOf(diags).length;
  const tree = useMemo(() => {
    if (e) return undefined;
    try {
      return compileDoc(doc).tree;
    } catch {
      return undefined;
    }
  }, [doc, e]);
  const r = readDress(project);
  return (
    <p className="x-status">
      <a href={href({ screen: 'compile' })} className={e ? 'is-err' : w ? 'is-warn' : 'is-ok'}>
        <Icon name={e ? 'error' : w ? 'warn' : 'check'} size={14} />
        {e ? plural(e, 'error') : w ? plural(w, 'warning') : 'No errors'}
        {tree ? <span> · {plural(tree.files.length, 'file')}</span> : null}
      </a>
      <span aria-hidden>·</span>
      <a href={href({ screen: 'export' })}>
        {r ? (
          <>
            Last dry run on {r.where}, {ago(r.at)}
            {tree && r.hash !== tree.hash ? ', an older harness' : ''}
          </>
        ) : (
          'Dress a repo'
        )}
        <Icon name="arrow" size={14} />
      </a>
    </p>
  );
}

/** The Library in one quiet line: what the project has besides its workflows. */
function LibraryLine({ doc }: { doc: WorkflowFile }) {
  const parts = KINDS.flatMap((k) => {
    const n = doc.library[COLLECTION[k]]?.length ?? 0;
    return n ? [`${n} ${(n === 1 ? ENTITY[k].word : ENTITY[k].plural).toLowerCase()}`] : [];
  });
  if (!parts.length) return null;
  return (
    <p className="x-lib">
      <a href={href({ screen: 'library', tab: 'agent' })}>{parts.join(' · ')}</a>
    </p>
  );
}

/** First run: what a new project is for, and the first three moves. Only on an empty project. */
function FirstRun({ doc }: { doc: WorkflowFile }) {
  const root = doc.workflows.find((w) => w.id === doc.root) ?? doc.workflows[0];
  return (
    <ol className="x-moves" aria-label="Start here">
      <li>
        <a href={root ? workflowHref(root.id) : href({ screen: 'workflow' })}>
          <TypeIcon kind={{ entity: 'workflow' }} size={16} />
          <b>Draw the workflow</b>
          <span>Add blocks between the Trigger and the End</span>
        </a>
      </li>
      <li>
        <a href={href({ screen: 'library', tab: 'agent' })}>
          <TypeIcon kind={{ entity: 'agent' }} size={16} />
          <b>Add an agent</b>
          <span>Who does the work in an Agent step</span>
        </a>
      </li>
      <li>
        <a href={href({ screen: 'compile' })}>
          <Icon name="compile" size={16} />
          <b>Compile</b>
          <span>See the files each target gets</span>
        </a>
      </li>
    </ol>
  );
}

/* ───────── the gallery ───────── */

/** Every workflow once, in tree order: the ones people start, each followed by what it runs. */
function galleryOf(doc: WorkflowFile): Array<{ node: ForestNode; unused: boolean }> {
  const f = workflowForest(doc);
  const out: Array<{ node: ForestNode; unused: boolean }> = [];
  const seen = new Set<Slug>();
  const walk = (n: ForestNode, unused: boolean) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    out.push({ node: n, unused });
    if (!n.cycle) n.children.forEach((c) => walk(c, unused));
  };
  f.roots.forEach((n) => walk(n, false));
  f.unused.forEach((n) => walk(n, true));
  return out;
}

function Gallery({ doc, adding, add, done }: { doc: WorkflowFile; adding: boolean; add: () => void; done: () => void }) {
  const cells = useMemo(() => galleryOf(doc), [doc]);
  const probs = problemsByWorkflow(useDiagnostics());
  const ns = doc.harness.namespace ?? '';
  return (
    <ul className="x-gallery" aria-label="Workflows">
      {cells.map(({ node, unused }) => {
        const wf = asShown(doc).workflows.find((w) => w.id === node.id)!;
        const where = node.commands.length ? node.commands.map((c) => `/${ns}${c}`).join(' ') : unused ? 'Not used' : node.usedIn.length > 1 ? `In ${node.usedIn.length} workflows` : node.usedIn[0] ? `In ${node.usedIn[0]}` : undefined;
        return (
          <li key={node.id}>
            <WorkflowCard node={node} wf={wf} where={where} mono={!!node.commands.length} probs={probs.get(node.id)} />
          </li>
        );
      })}
      <li>
        {adding ? (
          <NewWorkflow done={done} />
        ) : (
          <button type="button" className="x-card x-ghost" onClick={add}>
            <Icon name="add" size={16} /> New workflow
          </button>
        )}
      </li>
    </ul>
  );
}

function NewWorkflow({ done }: { done: () => void }) {
  const [name, setName] = useState('');
  return (
    <form
      className="x-card x-add"
      onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        if (!n) return;
        let id: Slug | undefined;
        edit((d) => void (id = addWorkflow(d, n, true)));
        done();
        if (id) location.hash = workflowHref(id); // straight to its canvas
      }}
    >
      <input className="fb-input" autoFocus value={name} placeholder="Workflow name" aria-label="New workflow name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && done()} />
      <span className="x-row">
        <Button kind="primary" small type="submit" disabled={!name.trim()}>
          Add
        </Button>
        <Button kind="quiet" small onClick={done}>
          Cancel
        </Button>
      </span>
    </form>
  );
}

function WorkflowCard({ node, wf, where, mono, probs }: { node: ForestNode; wf: Workflow; where?: string | undefined; mono: boolean; probs?: { errors: number; warnings: number } | undefined }) {
  const blocks = wf.steps.length;
  return (
    <div className="x-card">
      <a className="x-open" href={workflowHref(node.id, node.path.slice(0, -1))} aria-label={`Open ${node.name}`}>
        <span className="x-pic">
          <MiniGraph workflow={wf} height={96} width={360} label={`${node.name}: ${plural(blocks, 'block')}`} />
        </span>
        <span className="x-name">
          <TypeIcon kind={node.started ? { entity: 'workflow' } : { step: 'workflow' }} size={16} />
          {node.name}
        </span>
        <span className="x-sub">
          {where ? mono ? <code>{where}</code> : <span>{where}</span> : null}
          <span>{plural(blocks, 'block')}</span>
          {probs?.errors ? <span className="is-err">{plural(probs.errors, 'error')}</span> : probs?.warnings ? <span className="is-warn">{plural(probs.warnings, 'warning')}</span> : null}
        </span>
      </a>
      <CardMenu node={node} wf={wf} />
    </div>
  );
}

/** A workflow's file actions: start on its own or only as a block, order, delete (each opens the draft). */
function CardMenu({ node, wf }: { node: ForestNode; wf: Workflow }) {
  const doc = useEditor((s) => s.doc);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const i = doc.workflows.findIndex((w) => w.id === wf.id);
  const why = cannotDeleteWorkflow(doc, wf.id);
  const noSwitch = cannotSwitchStart(doc, wf.id);
  const act = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <div className="x-menu" ref={box}>
      <button type="button" className="fb-btn is-quiet is-small x-mb" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${wf.name}`} onClick={() => setOpen(!open)}>
        <Icon name="more" size={14} />
      </button>
      {open ? (
        <ul className="x-pop" role="menu">
          <li>
            <button type="button" role="menuitem" disabled={!!noSwitch} title={noSwitch} onClick={act(() => edit((d) => setStartable(d, wf.id, !node.started)))}>
              {node.started ? 'Only run it as a block' : 'Let people start it'}
            </button>
          </li>
          <li>
            <button type="button" role="menuitem" disabled={i <= 0} onClick={act(() => edit((d) => moveWorkflow(d, wf.id, -1)))}>
              Move up
            </button>
          </li>
          <li>
            <button type="button" role="menuitem" disabled={i === doc.workflows.length - 1} onClick={act(() => edit((d) => moveWorkflow(d, wf.id, 1)))}>
              Move down
            </button>
          </li>
          <li>
            <button
              type="button"
              role="menuitem"
              className="is-danger"
              disabled={!!why}
              title={why}
              onClick={act(() => {
                edit((d) => removeWorkflow(d, wf.id));
                editor().getState().toast(`Deleted ${wf.name}`, true);
              })}
            >
              Delete
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}
