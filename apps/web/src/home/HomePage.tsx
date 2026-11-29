/**
 * The project home (`#/p/<project>`), the landing page (round 2; Vercel project overview,
 * Backstage entity overview, Linear project page). One look answers "what is this project and
 * where is it at": who it is (harness, targets, last saved version), its workflows as pictures
 * (the ones people start large, their sub-workflows nested under them), the Library at a glance,
 * recent versions, and the state of compile and dress. A new project gets its first-run guidance
 * here, in the empty state, never in the chrome. Settings (harness, targets, model map, params)
 * is one link away.
 */
import type { Slug, Workflow, WorkflowFile } from '@flowbench/schema';
import { useMemo, useRef, useState, useEffect } from 'react';
import { editor, useEditor } from '../store/editor';
import { addWorkflow, cannotDeleteWorkflow, cannotSwitchStart, moveWorkflow, removeWorkflow, setStartable } from '../store/ops';
import { useProjects } from '../store/projects';
import { href, versionHref, workflowHref } from '../store/route';
import { useVersions } from '../store/versions';
import { compileDoc, shortHash } from '../preview/compile';
import { targetIds } from '../targets/targets';
import { Chip } from '../ui/Chip';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { errorsOf, todosOf, useDiagnostics, warningsOf } from '../validate/diagnostics';
import { problemsByWorkflow, workflowForest, type ForestNode } from '../shell/wfTree';
import { MiniGraph } from './MiniGraph';
import { readDress } from './dressRecord';
import { ago, TargetMark } from './bits';
import './home.css';

const KINDS: EntityKind[] = ['agent', 'skill', 'rule', 'artifact', 'script'];
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const edit = (fn: (d: WorkflowFile) => void) => editThen(() => editor().getState().edit(fn));

/** How often each Library entry is named by a block (most used first on the home). */
function usesOf(doc: WorkflowFile): Map<string, number> {
  const n = new Map<string, number>();
  const bump = (k: EntityKind, name: string | undefined) => name && n.set(`${k}:${name}`, (n.get(`${k}:${name}`) ?? 0) + 1);
  for (const w of doc.workflows)
    for (const s of w.steps) {
      if (s.kind === 'agent') {
        bump('agent', s.agent);
        s.skills?.forEach((x) => bump('skill', x));
        s.rules?.forEach((x) => bump('rule', x));
      }
      if (s.kind === 'script' || s.kind === 'check') bump('script', s.script);
      [...(s.inputs ?? []), ...(s.outputs ?? [])].forEach((p) => bump('artifact', p.artifact));
    }
  for (const a of doc.library.agents) {
    a.skills?.forEach((x) => bump('skill', x));
    a.rules?.forEach((x) => bump('rule', x));
  }
  return n;
}

/** A project nobody has started on: no Library, and only Trigger → End in its workflows. */
const isBlank = (doc: WorkflowFile) => KINDS.every((k) => !doc.library[COLLECTION[k]].length) && doc.workflows.every((w) => w.steps.every((s) => s.kind === 'trigger' || s.kind === 'end'));

export function HomePage() {
  const doc = useEditor((s) => s.doc);
  const drafting = useEditor((s) => !!s.draft);
  const project = useProjects((r) => r.current);
  const list = useVersions();
  const diags = useDiagnostics();
  const blank = isBlank(doc);
  return (
    <div className="fb-page fb-home">
      <Identity doc={doc} drafting={drafting} />
      <div className="x-state">
        <CompileCard doc={doc} />
        <DressCard project={project} hasErrors={errorsOf(diags).length > 0} latest={list[0]?.n} />
      </div>
      {blank ? <FirstRun doc={doc} /> : null}
      <div className="x-body">
        <Workflows doc={doc} />
        <aside className="x-side">
          <LibraryGlance doc={doc} />
          <RecentVersions />
        </aside>
      </div>
    </div>
  );
}

function Identity({ doc, drafting }: { doc: WorkflowFile; drafting: boolean }) {
  const list = useVersions();
  const top = list[0];
  const targets = targetIds(doc);
  return (
    <header className="x-id">
      <span className="x-tile" aria-hidden>
        <Icon name="project" size={22} />
      </span>
      <div className="x-who">
        <h1>{doc.harness.name}</h1>
        {doc.harness.description ? <p className="x-desc">{doc.harness.description}</p> : null}
        <dl className="x-facts">
          <div>
            <dt>Harness</dt>
            <dd>
              <span className="x-mono" title="The harness version: written into the harness and a dressed repo's lock. Save version moves it on.">
                {doc.harness.version}
              </span>
            </dd>
          </div>
          <div>
            <dt>Targets</dt>
            <dd className="x-targets">
              {targets.map((t) => (
                <TargetMark key={t} id={t} />
              ))}
            </dd>
          </div>
          {top ? (
            <div>
              <dt>Saved</dt>
              <dd>
                <a className="x-ver" href={versionHref(top.n)} title={top.note}>
                  v{top.n}
                </a>
                <span className="x-when">{ago(top.at)}</span>
                {drafting ? (
                  <span className="x-draft">
                    <Icon name="edit" size={12} /> draft open
                  </span>
                ) : null}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
      <nav className="x-links" aria-label="Project">
        <a className="fb-btn is-small" href={href({ screen: 'versions' })}>
          <Icon name="versions" size={14} /> Versions
        </a>
        <a className="fb-btn is-small" href={href({ screen: 'project' })}>
          <Icon name="settings" size={14} /> Project settings
        </a>
      </nav>
    </header>
  );
}

function CompileCard({ doc }: { doc: WorkflowFile }) {
  const diags = useDiagnostics();
  const e = errorsOf(diags).length;
  const w = warningsOf(diags).length;
  const todo = e ? 0 : todosOf(doc).length;
  const tree = useMemo(() => {
    if (e) return undefined;
    try {
      return compileDoc(doc).tree;
    } catch {
      return undefined;
    }
  }, [doc, e]);
  const tone = e ? 'is-err' : todo || w ? 'is-warn' : 'is-ok';
  return (
    <a className={`x-card x-compile ${tone}`} href={href({ screen: 'compile' })}>
      <span className="x-k">
        <Icon name="compile" size={14} /> Compile
      </span>
      <span className="x-big">
        <Icon name={e ? 'error' : todo || w ? 'warn' : 'check'} size={16} className="x-st" />
        {e ? plural(e, 'error') : todo ? `${todo} to do` : w ? plural(w, 'warning') : 'No problems'}
      </span>
      <span className="x-sub">
        {tree ? (
          <>
            {plural(tree.files.length, 'file')} · <span className="x-mono">#{shortHash(tree.hash)}</span>
          </>
        ) : e ? (
          'Fix the errors to compile'
        ) : (
          'Nothing to compile yet'
        )}
      </span>
    </a>
  );
}

function DressCard({ project, hasErrors, latest }: { project: string; hasErrors: boolean; latest?: number }) {
  const r = readDress(project);
  const s = r?.summary;
  const changes = s ? (s.create ?? 0) + (s.update ?? 0) + (s.merge ?? 0) + (s.delete ?? 0) : 0;
  return (
    <a className={`x-card x-dress${r ? '' : ' is-none'}`} href={href({ screen: 'export' })}>
      <span className="x-k">
        <Icon name="dress" size={14} /> Dress
      </span>
      {r && s ? (
        <>
          <span className="x-big">
            <Icon name={s.conflict || r.blockers ? 'warn' : 'check'} size={16} className="x-st" />
            {s.conflict ? plural(s.conflict, 'conflict') : r.blockers ? 'Blocked' : plural(changes, 'file change')}
          </span>
          <span className="x-sub">
            Last plan on {r.where} · {ago(r.at)} · <span className="x-mono">#{shortHash(r.hash)}</span>
          </span>
        </>
      ) : (
        <>
          <span className="x-big is-quiet">Not dressed yet</span>
          <span className="x-sub">{hasErrors ? 'Fix the errors first, then plan a dress' : `Plan a dry run of ${latest ? `v${latest}` : 'the harness'} on a repo`}</span>
        </>
      )}
    </a>
  );
}

/** First run: what a new project is for, and the first three moves. Only on an empty project. */
function FirstRun({ doc }: { doc: WorkflowFile }) {
  const root = doc.workflows.find((w) => w.id === doc.root) ?? doc.workflows[0];
  return (
    <section className="x-first" aria-labelledby="h-first">
      <div className="x-ft">
        <h2 id="h-first">An empty project</h2>
        <p>Draw a workflow, give its steps agents from the Library, then compile it into files your coding agent runs.</p>
      </div>
      <ol className="x-moves">
        <li>
          <a href={root ? workflowHref(root.id) : href({ screen: 'workflow' })}>
            <TypeIcon kind={{ entity: 'workflow' }} size={18} />
            <span>
              <b>Draw the workflow</b>
              <span>Add blocks between the Trigger and the End</span>
            </span>
          </a>
        </li>
        <li>
          <a href={href({ screen: 'library', tab: 'agent' })}>
            <TypeIcon kind={{ entity: 'agent' }} size={18} />
            <span>
              <b>Add an agent</b>
              <span>Who does the work in an Agent step</span>
            </span>
          </a>
        </li>
        <li>
          <a href={href({ screen: 'compile' })}>
            <Icon name="compile" size={18} />
            <span>
              <b>Compile</b>
              <span>See the files each target gets</span>
            </span>
          </a>
        </li>
      </ol>
    </section>
  );
}

/* ───────── workflows ───────── */

function Workflows({ doc }: { doc: WorkflowFile }) {
  const forest = useMemo(() => workflowForest(doc), [doc]);
  const probs = problemsByWorkflow(useDiagnostics());
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const wf = (id: Slug) => doc.workflows.find((w) => w.id === id)!;
  const ns = doc.harness.namespace ?? '';
  return (
    <section className="x-wfs" aria-labelledby="h-wfs">
      <div className="x-sh">
        <h2 id="h-wfs">Workflows</h2>
        <span className="x-count">{doc.workflows.length}</span>
        {adding ? (
          <form
            className="x-add"
            onSubmit={(e) => {
              e.preventDefault();
              const n = name.trim();
              if (!n) return;
              edit((d) => void addWorkflow(d, n, true));
              editor().getState().toast(`Added ${n}, with its own command.`);
              setName('');
              setAdding(false);
            }}
          >
            <input className="fb-input" autoFocus value={name} placeholder="Workflow name" aria-label="New workflow name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setAdding(false)} />
            <button type="submit" className="fb-btn is-small" disabled={!name.trim()}>
              Add
            </button>
          </form>
        ) : (
          <button type="button" className="fb-btn is-small is-quiet x-new" onClick={() => setAdding(true)}>
            <Icon name="add" size={14} /> New workflow
          </button>
        )}
      </div>
      <ul className="x-roots">
        {forest.roots.map((n) => (
          <li key={n.id}>
            <WorkflowCard node={n} wf={wf(n.id)} big probs={probs.get(n.id)} command={n.commands.length ? n.commands.map((c) => `/${ns}${c}`).join(' ') : undefined} />
            {n.children.length ? <SubList nodes={n.children} wf={wf} probs={probs} /> : null}
          </li>
        ))}
      </ul>
      {forest.unused.length ? (
        <div className="x-unused">
          <h3>Not used</h3>
          <p className="x-lead">No workflow runs these as a block, so they never run.</p>
          <SubList nodes={forest.unused} wf={wf} probs={probs} flat />
        </div>
      ) : null}
    </section>
  );
}

function SubList({ nodes, wf, probs, flat }: { nodes: ForestNode[]; wf: (id: Slug) => Workflow; probs: Map<Slug, { errors: number; warnings: number }>; flat?: boolean }) {
  // Every sub-workflow under its caller, grandchildren indented once more.
  const rows: ForestNode[] = [];
  const walk = (n: ForestNode) => {
    rows.push(n);
    if (!n.cycle) n.children.forEach(walk);
  };
  nodes.forEach(walk);
  const base = rows[0]?.depth ?? 0;
  return (
    <ul className={`x-subs${flat ? ' is-flat' : ''}`}>
      {rows.map((n) => (
        <li key={n.path.join('/')} style={{ ['--d' as string]: n.depth - base }}>
          <WorkflowCard node={n} wf={wf(n.id)} probs={probs.get(n.id)} />
        </li>
      ))}
    </ul>
  );
}

function WorkflowCard({ node, wf, big, probs, command }: { node: ForestNode; wf: Workflow; big?: boolean; probs?: { errors: number; warnings: number } | undefined; command?: string | undefined }) {
  const blocks = wf.steps.length;
  const agents = new Set(wf.steps.flatMap((s) => (s.kind === 'agent' && s.agent ? [s.agent] : []))).size;
  return (
    <div className={`x-wfc${big ? ' is-big' : ''}`}>
      <a className="x-open" href={workflowHref(node.id, node.path.slice(0, -1))} aria-label={`Open ${node.name} on the canvas`}>
        <span className="x-pic">
          <MiniGraph workflow={wf} height={big ? 112 : 56} width={big ? 560 : 220} labels={big} label={`${node.name}: ${plural(blocks, 'block')}`} />
        </span>
        <span className="x-meta">
          <TypeIcon kind={big ? { entity: 'workflow' } : { step: 'workflow' }} size={big ? 16 : 14} />
          <span className="x-name">{node.name}</span>
          {probs?.errors ? (
            <span className="x-pb is-err" title={plural(probs.errors, 'error')}>
              <Icon name="error" size={11} /> {probs.errors}
            </span>
          ) : probs?.warnings ? (
            <span className="x-pb is-warn" title={plural(probs.warnings, 'warning')}>
              <Icon name="warn" size={11} /> {probs.warnings}
            </span>
          ) : null}
          <span className="x-facts">
            {command ? <code>{command}</code> : null}
            <span>{plural(blocks, 'block')}</span>
            {agents ? <span>{plural(agents, 'agent')}</span> : null}
            {!big && node.usedIn.length > 1 ? <span title={`Runs as a block in ${node.usedIn.join(', ')}`}>in {node.usedIn.length} workflows</span> : null}
          </span>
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

/* ───────── Library at a glance ───────── */

function LibraryGlance({ doc }: { doc: WorkflowFile }) {
  const uses = useMemo(() => usesOf(doc), [doc]);
  return (
    <section className="x-lib" aria-labelledby="h-lib">
      <div className="x-sh">
        <h2 id="h-lib">
          <a href={href({ screen: 'library', tab: 'agent' })}>Library</a>
        </h2>
      </div>
      <ul>
        {KINDS.map((k) => {
          const items = [...doc.library[COLLECTION[k]]].map((e) => e.name).sort((a, b) => (uses.get(`${k}:${b}`) ?? 0) - (uses.get(`${k}:${a}`) ?? 0));
          const top = items.slice(0, 3);
          return (
            <li key={k}>
              <a className="x-lk" href={href({ screen: 'library', tab: k })}>
                <TypeIcon kind={{ entity: k }} size={14} />
                <span className="x-t">{ENTITY[k].plural}</span>
                <span className="x-n">{items.length}</span>
              </a>
              <span className="x-chips">
                {top.map((n) => (
                  <Chip key={n} kind={k} name={n} />
                ))}
                {items.length > top.length ? (
                  <a className="x-more" href={href({ screen: 'library', tab: k })}>
                    +{items.length - top.length}
                  </a>
                ) : null}
                {!items.length ? <span className="x-none">None yet</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ───────── recent versions ───────── */

function RecentVersions() {
  const list = useVersions();
  const shown = list.slice(0, 5);
  return (
    <section className="x-vers" aria-labelledby="h-vers">
      <div className="x-sh">
        <h2 id="h-vers">
          <a href={href({ screen: 'versions' })}>Versions</a>
        </h2>
        <span className="x-count">{list.length}</span>
      </div>
      <ol className="fb-vtl">
        {shown.map((v, i) => (
          <li key={v.id} className={i === 0 ? 'is-latest' : undefined}>
            <a href={versionHref(v.n)}>
              <span className="x-dot" aria-hidden />
              <span className="x-vn">v{v.n}</span>
              <span className="x-note">{v.note}</span>
              <span className="x-when">{ago(v.at)}</span>
            </a>
          </li>
        ))}
      </ol>
      {list.length > shown.length ? (
        <a className="fb-link x-all" href={href({ screen: 'versions' })}>
          All {list.length} versions
        </a>
      ) : null}
    </section>
  );
}

