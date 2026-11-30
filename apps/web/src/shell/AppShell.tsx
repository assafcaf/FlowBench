/** Shell (docs/03 §3): the sidebar (one row per place: the project switcher, the Inbox (every
 *  project's runs that need you), Home, Library, Runs, the workflow tree, Compile, Dress, Settings;
 *  Preferences and Collapse at the foot), the page header
 *  (PageHeader: the one owner of project state), the content, picker and toast.
 *  The sidebar is the icon rail on a workflow (the canvas gets the room) and in a narrow window
 *  (below 900 CSS px, so 400% zoom keeps the page); Expand opens it there until you leave. Pages
 *  outside a project (Projects, Assistant settings) show no project places, only the way back. */
import type { CSSProperties, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { ProjectSwitcher } from './ProjectSwitcher';
import { href, inProject } from '../store/route';
import { startRuns } from '../runs/store';
import { InboxRow } from '../runs/Inbox';
import { Finder, FindRow } from '../find/Finder';
import { openHref } from '../runs/notify';
import { projects } from '../store/projects';
import { Picker } from '../ui/Picker';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { ClaudePanel } from '../claude/ClaudePanel';
import { useChat } from '../claude/chat';
import { PageHeader } from './PageHeader';
import { RailTip, WorkflowFlyout, WorkflowTreeGroup } from './WorkflowNav';
import './shell.css';

type Theme = 'system' | 'light' | 'dark';
const THEME_KEY = 'flowbench.theme';
const RAIL_KEY = 'flowbench.rail';
/** Below this window width (CSS px) the sidebar is the rail on every page (WCAG reflow at 400%). */
const NARROW = 900;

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

/** The sidebar foot's Preferences: this browser's theme and the Assistant's settings (yours, not
 *  the project's; the project's settings have their own row). Drawn fixed beside its button so the
 *  sidebar's scroll box never clips it. */
function PreferencesMenu({ rail, tip }: { rail: boolean; tip: (label: string) => Record<string, string> }) {
  const [theme, setTheme] = useState<Theme>(() => (readPref(THEME_KEY) as Theme) || 'system');
  const [at, setAt] = useState<CSSProperties | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const route = useEditor((s) => s.route);
  const open = at !== null;
  useEffect(() => {
    applyTheme(theme);
    writePref(THEME_KEY, theme === 'system' ? null : theme);
  }, [theme]);
  useEffect(() => setAt(null), [route]);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')?.focus();
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && setAt(null);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setAt(null);
      btn.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const toggle = () => {
    if (open || !btn.current) return setAt(null);
    const r = btn.current.getBoundingClientRect();
    setAt(rail ? { left: r.right + 8, bottom: window.innerHeight - r.bottom } : { left: r.left, bottom: window.innerHeight - r.top + 6 });
  };
  return (
    <div className="fb-smenu" ref={box}>
      <button ref={btn} type="button" className={`x-item${route.screen === 'settings' ? ' is-on' : ''}`} aria-expanded={open} aria-haspopup="menu" onClick={toggle} {...tip('Preferences')}>
        <Icon name="theme" className="x-g" />
        <span className="x-t">Preferences</span>
      </button>
      {at ? (
        <div className="x-pop" role="menu" aria-label="Preferences" style={at}>
          <div className="x-row" role="group" aria-label="Theme">
            <span className="x-l">Theme</span>
            <span className="x-seg">
              {(['system', 'light', 'dark'] as const).map((t) => (
                <button key={t} type="button" role="menuitemradio" aria-checked={theme === t} className={theme === t ? 'is-on' : undefined} onClick={() => setTheme(t)}>
                  {t === 'system' ? 'Auto' : t === 'light' ? 'Light' : 'Dark'}
                </button>
              ))}
            </span>
          </div>
          <a role="menuitem" className="x-link" href={href({ screen: 'settings' })}>
            Assistant settings
          </a>
        </div>
      ) : null}
    </div>
  );
}

function Sidebar({ rail, setRail }: { rail: boolean; setRail: (v: boolean) => void }) {
  const route = useEditor((s) => s.route);
  const name = useEditor((s) => (s.draft ? s.draft.base : s.doc).harness.name);
  const nav = useRef<HTMLElement>(null);
  // One row per place; Versions sit under Project settings (as the header's crumb says).
  const on = (s: string) =>
    route.screen === s ||
    (s === 'runs' && route.screen === 'run') || (s === 'library' && route.screen === 'entity') || (s === 'project' && (route.screen === 'versions' || route.screen === 'version'));
  const scoped = inProject(route);
  // Folded to icons, each icon names itself in a tooltip on hover and focus (RailTip).
  const tip = (label: string): Record<string, string> => (rail ? { 'data-tip': label, 'aria-label': label } : {});

  const item = (key: string, label: string, icon: IconName, link: string) => (
    <a key={key} href={link} className={`x-item${on(key) ? ' is-on' : ''}`} {...tip(label)} aria-current={on(key) ? 'page' : undefined}>
      <Icon name={icon} className="x-g" />
      <span className="x-t">{label}</span>
    </a>
  );

  return (
    <nav ref={nav} className={`fb-side fb-sb${rail ? ' is-rail' : ''}`} aria-label="Main">
      <ProjectSwitcher rail={rail} />
      {/* Every project's runs that need you, on every page (the Runs row no longer counts them). */}
      <InboxRow rail={rail} tip={tip} />
      {/* Find a workflow by describing what you want to do, across every project (⌘K). */}
      <div className="fb-findgrp">
        <FindRow tip={tip} />
      </div>
      {scoped ? (
        <>
          <div className="x-group">
            {item('home', 'Home', 'project', href({ screen: 'home' }))}
            {item('library', 'Library', 'library', href({ screen: 'library', tab: 'agent' }))}
            {item('runs', 'Runs', 'runs', href({ screen: 'runs' }))}
          </div>
          {rail ? <WorkflowFlyout /> : <WorkflowTreeGroup />}
          <div className="x-group">
            {item('compile', 'Compile', 'compile', href({ screen: 'compile' }))}
            {item('export', 'Dress', 'dress', href({ screen: 'export' }))}
            {item('project', 'Project settings', 'settings', href({ screen: 'project' }))}
          </div>
        </>
      ) : (
        <div className="x-group">{item('back', name, 'project', href({ screen: 'home' }))}</div>
      )}
      <div className="x-foot">
        <PreferencesMenu rail={rail} tip={tip} />
        <button type="button" className="x-item" onClick={() => setRail(!rail)} {...tip(rail ? 'Expand the sidebar' : 'Collapse the sidebar')}>
          <Icon name={rail ? 'expand' : 'collapse'} className="x-g" />
          <span className="x-t">Collapse</span>
        </button>
      </div>
      {rail ? <RailTip nav={nav} /> : null}
    </nav>
  );
}

function ToastView() {
  const t = useEditor((s) => s.ui.toast);
  useEffect(() => {
    if (!t) return;
    // A toast with Undo stays longer: there is something to take back.
    const h = setTimeout(() => editor().getState().setUi({ toast: null }), t.undo || t.action ? 10000 : 5000);
    return () => clearTimeout(h);
  }, [t]);
  if (!t) return null;
  return (
    <div className="fb-toast" role="status">
      <span>{t.text}</span>
      {t.action ? (
        <button
          type="button"
          onClick={() => {
            editor().getState().setUi({ toast: null });
            t.action!.run();
          }}
        >
          {t.action.label}
        </button>
      ) : t.undo ? (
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
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/** True while the window is narrower than NARROW CSS px (400% zoom of a 1280 window is 320). */
const narrowQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(`(max-width: ${NARROW - 0.02}px)`) : null);
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => !!narrowQuery()?.matches);
  useEffect(() => {
    const q = narrowQuery();
    if (!q) return;
    const on = () => setNarrow(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return narrow;
}

export function AppShell({ children }: { children: ReactNode }) {
  const screen = useEditor((s) => s.route.screen);
  const [pref, setPref] = useState<string | null>(() => readPref(RAIL_KEY));
  const narrow = useNarrow();
  // A workflow and a narrow window fold the sidebar; Expand opens it there until the page changes.
  const [opened, setOpened] = useState(false);
  useEffect(() => setOpened(false), [screen, narrow]);
  const forced = screen === 'workflow' || narrow;
  const rail = forced ? !opened : pref === 'rail';
  // The one runs stream, opened when the app loads (live summaries, the badge, notifications).
  // Runs live on the dev server (npm run dev); a static build has no runs server, so it does not
  // knock on it from every page (the Runs page itself still asks, and says so). `import.meta.hot`
  // is there only on the dev server (env.DEV is not enough: a build under NODE_ENV=test keeps it).
  useEffect(() => {
    if (import.meta.hot)
      startRuns({
        toast: (text, open) => editor().getState().toast(text, open ? { label: 'Open', run: open } : undefined),
        open: (rid, project, item) => (location.hash = openHref({ rid, project }, (p) => projects.getState().items.some((x) => x.id === p), item)),
        currentRid: () => {
          const r = editor().getState().route;
          return r.screen === 'run' ? r.rid : undefined;
        },
      });
  }, []);
  // The Assistant edits the workflow, so it lives on the canvas only: elsewhere (a run, the
  // Library) it would be mistaken for the run's Talk or a general helper. It stays open for when you come back.
  const claude = useChat((s) => s.open) && screen === 'workflow';
  const full = useChat((s) => s.full) && claude;
  return (
    <div className={`fb-app${rail ? ' has-rail' : ''}${claude ? ' has-claude' : ''}${full ? ' claude-full' : ''}`}>
      <Sidebar
        rail={rail}
        setRail={(v) => {
          if (forced) return setOpened(!v);
          const p = v ? 'rail' : 'open';
          setPref(p);
          writePref(RAIL_KEY, p);
        }}
      />
      <div className="fb-col">
        <PageHeader />
        <main className="fb-content">{children}</main>
      </div>
      {claude ? <ClaudePanel /> : null}
      <Picker />
      <ToastView />
      <Finder />
    </div>
  );
}
