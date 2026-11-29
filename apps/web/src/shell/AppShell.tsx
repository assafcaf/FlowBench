/** Shell (docs/03 §3): left sidebar (Library, Workflows, Compile, Dress), page header with the
 *  workflow name, status pill and one primary button, the content, picker and toast. */
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { exampleDoc, keepVersion, readFile, saveFile } from '../store/persist';
import { versions } from '../store/versions';
import { DraftBar } from '../claude/draft';
import { href, workflowHref } from '../store/route';
import { Button } from '../ui/controls';
import { Picker } from '../ui/Picker';
import { ENTITY } from '../ui/types';
import { LibraryHead } from '../library/LibraryList';
import { errorsOf, useDiagnostics } from '../validate/diagnostics';
import { StatusPill } from '../validate/StatusPill';
import { ClaudePanel, ClaudeToggle } from '../claude/ClaudePanel';
import { useChat } from '../claude/chat';
import { layoutStore, useLayout } from './layout';
import { RailTip, WorkflowFlyout, WorkflowTreeGroup } from './WorkflowNav';

type Theme = 'system' | 'light' | 'dark';
const THEME_KEY = 'flowbench.theme';
const RAIL_KEY = 'flowbench.rail';

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, v);
  } catch {
    /* preferences are a convenience */
  }
}

export function applyTheme(t: Theme) {
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

function Sidebar({ rail, setRail }: { rail: boolean; setRail: (v: boolean) => void }) {
  const doc = useEditor((s) => s.doc);
  const route = useEditor((s) => s.route);
  const nav = useRef<HTMLElement>(null);
  const [theme, setTheme] = useState<Theme>(() => (readPref(THEME_KEY) as Theme) || 'system');
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    applyTheme(theme);
    writePref(THEME_KEY, theme === 'system' ? null : theme);
  }, [theme]);
  const on = (s: string) => route.screen === s || (s === 'library' && route.screen === 'entity');
  // Folded to icons, each icon names itself in a tooltip on hover and focus (RailTip).
  const tip = (label: string) => (rail ? { 'data-tip': label, 'aria-label': label } : { title: label });

  const item = (key: string, label: string, glyph: string, link: string, hue?: string, extra?: ReactNode) => (
    <a key={key} href={link} className={`x-item${on(key) ? ' is-on' : ''}`} {...tip(label)} aria-current={on(key) ? 'page' : undefined}>
      <span className="x-g" style={hue ? { color: hue } : undefined} aria-hidden>
        {glyph}
      </span>
      <span className="x-t">{label}</span>
      {extra}
    </a>
  );

  return (
    <nav ref={nav} className={`fb-side${rail ? ' is-rail' : ''}`} aria-label="Main">
      <a className="x-logo" href={workflowHref(doc.root)} {...tip('FlowBench · open the root workflow')}>
        <span className="x-mark" aria-hidden>
          ⧉
        </span>
        <span className="x-t">FlowBench</span>
      </a>
      <div className="x-group">
        {item('library', 'Library', ENTITY.agent.glyph, href({ screen: 'library', tab: 'agent' }), ENTITY.agent.hue)}
      </div>
      {rail ? <WorkflowFlyout /> : <WorkflowTreeGroup />}
      <div className="x-group">
        {item('compile', 'Compile', '⚙', href({ screen: 'compile' }))}
        {item('export', 'Dress', '⇪', href({ screen: 'export' }))}
      </div>
      <div className="x-foot">
        <input
          ref={file}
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
            if (!st.draft) versions.getState().set(keepVersion(st.doc, 'Before you opened another workflow'));
            st.replace(r.doc);
            st.navigate({ screen: 'workflow', workflow: r.doc.root });
            st.toast(`Opened ${f.name}${r.problems ? `: ${r.problems} schema problem${r.problems > 1 ? 's' : ''} to fix` : ''}`, true);
          }}
        />
        <button type="button" className="x-item" onClick={() => file.current?.click()} {...tip('Open a workflow .json')}>
          <span className="x-g" aria-hidden>↥</span>
          <span className="x-t">Open…</span>
        </button>
        <button type="button" className="x-item" onClick={() => saveFile(editor().getState().doc)} {...tip('Save the workflow as .json (Ctrl+S)')}>
          <span className="x-g" aria-hidden>↧</span>
          <span className="x-t">Save .json</span>
        </button>
        <button
          type="button"
          className="x-item"
          {...tip('Replace the workflow with the PAD-like example')}
          onClick={() => {
            const st = editor().getState();
            const d = exampleDoc();
            if (!st.draft) versions.getState().set(keepVersion(st.doc, 'Before you loaded the example'));
            st.replace(d);
            st.navigate({ screen: 'workflow', workflow: d.root });
            st.toast('Loaded the example', true);
          }}
        >
          <span className="x-g" aria-hidden>↺</span>
          <span className="x-t">Load example</span>
        </button>
        <button type="button" className="x-item" onClick={() => setTheme(theme === 'system' ? 'dark' : theme === 'dark' ? 'light' : 'system')} {...tip(`Theme: ${theme}`)}>
          <span className="x-g" aria-hidden>
            {theme === 'dark' ? '☾' : theme === 'light' ? '☀' : '◐'}
          </span>
          <span className="x-t">Theme: {theme}</span>
        </button>
        <button type="button" className="x-item" onClick={() => setRail(!rail)} {...tip(rail ? 'Expand the sidebar' : 'Collapse the sidebar')}>
          <span className="x-g" aria-hidden>
            {rail ? '»' : '«'}
          </span>
          <span className="x-t">Collapse</span>
        </button>
      </div>
      {rail ? <RailTip nav={nav} /> : null}
    </nav>
  );
}

function Header() {
  const route = useEditor((s) => s.route);
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const errs = errorsOf(useDiagnostics()).length;
  let title: ReactNode;
  let sub: ReactNode = null;
  if (route.screen === 'workflow') {
    const wf = wfOf(doc, wfId);
    title = wf?.name ?? wfId;
    sub = (
      <span className="x-sub">
        <code>{doc.harness.name}</code> v{doc.harness.version}
      </span>
    );
  } else if (route.screen === 'library') title = 'Library';
  else if (route.screen === 'entity')
    title = (
      <span className="fb-hcrumbs">
        <a href={href({ screen: 'library', tab: route.kind })}>Library</a>
        <span aria-hidden>›</span>
        <a href={href({ screen: 'library', tab: route.kind })}>{ENTITY[route.kind].plural}</a>
        <span aria-hidden>›</span>
        <span>{route.name}</span>
      </span>
    );
  else if (route.screen === 'compile') title = 'Compile preview';
  else if (route.screen === 'settings') title = 'Settings · Agent';
  else title = 'Download or dress a repo';
  return (
    <header className="fb-head">
      <div className="x-title">
        <h1>{title}</h1>
        {sub}
      </div>
      {route.screen === 'library' ? <LibraryHead tab={route.tab} /> : null}
      <div className="x-acts">
        <StatusPill />
        {route.screen === 'workflow' ? <PanelToggles /> : null}
        <ClaudeToggle />
        <div className="fb-undo">
          <button type="button" className="fb-btn is-quiet is-small" disabled={!canUndo} onClick={() => editor().getState().undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
            ↶
          </button>
          <button type="button" className="fb-btn is-quiet is-small" disabled={!canRedo} onClick={() => editor().getState().redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
            ↷
          </button>
        </div>
        {route.screen !== 'compile' && route.screen !== 'export' ? (
          <Button kind="primary" disabled={errs > 0} onClick={() => (location.hash = href({ screen: 'compile' }))} title={errs ? 'Fix the errors first: compile stays off while there are errors' : 'Preview the files this compiles to'}>
            Compile
          </Button>
        ) : route.screen === 'compile' ? (
          <Button kind="primary" disabled={errs > 0} onClick={() => (location.hash = href({ screen: 'export' }))}>
            Download or dress
          </Button>
        ) : null}
      </div>
    </header>
  );
}

/** Show or hide the Blocks palette and the Inspector beside the canvas. */
function PanelToggles() {
  const palette = useLayout((s) => s.palette);
  const inspector = useLayout((s) => s.inspector);
  return (
    <div className="fb-undo">
      <button type="button" className={`fb-btn is-quiet is-small${palette ? ' is-on' : ''}`} aria-pressed={palette} onClick={() => layoutStore.getState().toggle('palette')} title={palette ? 'Hide the Blocks panel' : 'Show the Blocks panel'} aria-label="Blocks panel">
        ◧
      </button>
      <button type="button" className={`fb-btn is-quiet is-small${inspector ? ' is-on' : ''}`} aria-pressed={inspector} onClick={() => layoutStore.getState().toggle('inspector')} title={inspector ? 'Hide the Inspector' : 'Show the Inspector'} aria-label="Inspector">
        ◨
      </button>
    </div>
  );
}

function ToastView() {
  const t = useEditor((s) => s.ui.toast);
  useEffect(() => {
    if (!t) return;
    const h = setTimeout(() => editor().getState().setUi({ toast: null }), 5000);
    return () => clearTimeout(h);
  }, [t]);
  if (!t) return null;
  return (
    <div className="fb-toast" role="status">
      <span>{t.text}</span>
      {t.undo ? (
        <button
          type="button"
          onClick={() => {
            editor().getState().undo();
            editor().getState().setUi({ toast: null });
          }}
        >
          Undo
        </button>
      ) : null}
      <button type="button" aria-label="Dismiss" onClick={() => editor().getState().setUi({ toast: null })}>
        ✕
      </button>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const screen = useEditor((s) => s.route.screen);
  const [pref, setPref] = useState<string | null>(() => readPref(RAIL_KEY));
  // The canvas wants the room: the sidebar folds to icons there unless the user expanded it.
  const rail = pref === null ? screen === 'workflow' : pref === 'rail';
  const claude = useChat((s) => s.open);
  const full = useChat((s) => s.full) && claude;
  return (
    <div className={`fb-app${rail ? ' has-rail' : ''}${claude ? ' has-claude' : ''}${full ? ' claude-full' : ''}`}>
      <Sidebar
        rail={rail}
        setRail={(v) => {
          const p = v ? 'rail' : 'open';
          setPref(p);
          writePref(RAIL_KEY, p);
        }}
      />
      <div className="fb-col">
        <Header />
        <DraftBar />
        <main className="fb-content">{children}</main>
      </div>
      {claude ? <ClaudePanel /> : null}
      <Picker />
      <ToastView />
    </div>
  );
}
