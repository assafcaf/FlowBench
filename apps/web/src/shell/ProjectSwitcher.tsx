/**
 * Top of the sidebar: which project is open. Its menu is where projects come from: switch, see
 * all, start a new one, import a .json, load the example. It also holds the open project's file
 * action, Download .json (expert review 2026-11-29: IA F7, product F7).
 */
import { useProjectName } from '../store/projects';
import { useEffect, useMemo, useRef, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { exampleDoc, readFile, saveFile } from '../store/persist';
import { createProject, openProject, useProjects } from '../store/projects';
import { href } from '../store/route';
import { Icon } from '../ui/Icon';
import { needWord, openByProject, useRuns } from '../runs/store';
import type { IconName } from '../ui/icons';
import type { WorkflowFile } from '@flowbench/schema';
import { ImportInto } from './ImportInto';

/** A new project is made from outside the open one: refused while its draft is open. */
const draftOpen = (): boolean => {
  const st = editor().getState();
  if (!st.draft) return false;
  st.toast('Save or discard the open draft first.');
  return true;
};

function loadExample() {
  if (draftOpen()) return;
  const d = exampleDoc();
  void createProject(d.harness.name, d, { freeName: true }).then((id) => {
    if (!id) return;
    editor().getState().navigate({ screen: 'workflow', workflow: d.root });
    editor().getState().toast('Opened the example as a new project');
  });
}

export function ProjectSwitcher({ rail }: { rail: boolean }) {
  const items = useProjects((r) => r.items);
  const current = useProjects((r) => r.current);
  const name = useProjectName();
  const [open, setOpen] = useState(false);
  // Another project's run that needs you stays said here, not only in a toast that fades (design-2 §2).
  const runs = useRuns((s) => s.runs);
  const need = useMemo(() => openByProject(runs), [runs]);
  const route = useEditor((s) => s.route);
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const into = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState<{ doc: WorkflowFile; file: string } | null>(null);
  useEffect(() => setOpen(false), [route]);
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
  const item = (icon: IconName, label: string, run: () => void, title?: string) => (
    <li>
      <button
        type="button"
        role="menuitem"
        title={title}
        onClick={() => {
          setOpen(false);
          run();
        }}
      >
        <Icon name={icon} className="x-mg" />
        {label}
      </button>
    </li>
  );
  return (
    <div className="fb-pswitch fb-psw" ref={box}>
      <input
        ref={file}
        data-import="new"
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const r = await readFile(f);
          const st = editor().getState();
          if (!r.ok) return st.toast(r.message);
          if (draftOpen()) return;
          const id = await createProject(r.doc.harness?.name || f.name.replace(/\..*$/, ''), r.doc, { freeName: true });
          if (!id) return;
          st.navigate({ screen: 'workflow', workflow: r.doc.root });
          st.toast(`Imported ${f.name} as a new project${r.problems ? `: ${r.problems} schema problem${r.problems > 1 ? 's' : ''} to fix` : ''}`);
        }}
      />
      <input
        ref={into}
        data-import="into"
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const r = await readFile(f);
          if (!r.ok) return editor().getState().toast(r.message);
          setImporting({ doc: r.doc, file: f.name });
        }}
      />
      {importing ? <ImportInto incoming={importing.doc} file={importing.file} onClose={() => setImporting(null)} /> : null}
      <button
        type="button"
        className="x-cur"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen(!open)}
        title={`Project ${name}: switch, new, import or download`}
        aria-label={`Project ${name}: switch, new, import or download`}
        {...(rail ? { 'data-tip': `Project ${name}` } : {})}
      >
        <span className="x-logo" aria-hidden>
          <Icon name="logo" size={16} />
        </span>
        {rail ? null : (
          <>
            <span className="x-t">
              <span className="x-n">{name}</span>
            </span>
            <Icon name="menu" size={14} className="x-caret" />
          </>
        )}
      </button>
      {open ? (
        <ul className="x-menu" role="menu" aria-label="Projects">
          <li className="x-mh">Projects</li>
          {items.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                role="menuitem"
                aria-current={p.id === current || undefined}
                title={p.id === current ? name : p.name}
                onClick={() => {
                  setOpen(false);
                  void openProject(p.id);
                }}
              >
                {p.id === current ? <Icon name="check" className="x-mg" /> : <Icon name="project" className="x-mg" />}
                <span className="x-pn">{p.id === current ? name : p.name}</span>
                {p.id !== current && need.get(p.id) ? <span className="x-need">{needWord(need.get(p.id)!)}</span> : null}
              </button>
            </li>
          ))}
          <li>
            <a role="menuitem" href={href({ screen: 'projects', create: true })} onClick={() => setOpen(false)}>
              <Icon name="add" className="x-mg" />
              New project
            </a>
          </li>
          <li>
            <a role="menuitem" href={href({ screen: 'projects' })} onClick={() => setOpen(false)}>
              <Icon name="project" className="x-mg" />
              All projects
            </a>
          </li>
          <li className="x-sep x-mh">File</li>
          {item('download', 'Download .json', () => saveFile(editor().getState().doc), 'Download the open project as a .json file (what the CLI reads)')}
          {item('import', 'Import .json as a new project…', () => file.current?.click(), 'Open a FlowBench .json file as a new project')}
          {item('import', 'Import workflow into this project…', () => into.current?.click(), "Add a FlowBench .json file's workflows to this project, merging its Library entries")}
          {item('example', 'Load example', loadExample, 'Open the PAD-like example as a new project')}
        </ul>
      ) : null}
    </div>
  );
}
