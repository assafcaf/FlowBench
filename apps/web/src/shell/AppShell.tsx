/** Shell (docs/03 §3): the sidebar (one home per thing: the project switcher, Project, Library,
 *  the workflow tree, Compile, Dress; Settings and Collapse at the foot), the page header
 *  (PageHeader: crumbs from the project, the loop, one primary), the content, picker and toast. */
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { ProjectSwitcher } from './ProjectSwitcher';
import { href } from '../store/route';
import { Picker } from '../ui/Picker';
import { ICON } from '../ui/icons';
import { ClaudePanel } from '../claude/ClaudePanel';
import { useChat } from '../claude/chat';
import { PageHeader } from './PageHeader';
import { RailTip, WorkflowFlyout, WorkflowTreeGroup } from './WorkflowNav';
import './shell.css';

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

/** The sidebar foot's small settings menu: theme, Assistant settings. */
function SettingsMenu({ rail, tip }: { rail: boolean; tip: (label: string) => Record<string, string> }) {
  const [theme, setTheme] = useState<Theme>(() => (readPref(THEME_KEY) as Theme) || 'system');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const route = useEditor((s) => s.route);
  useEffect(() => {
    applyTheme(theme);
    writePref(THEME_KEY, theme === 'system' ? null : theme);
  }, [theme]);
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
  return (
    <div className="fb-smenu" ref={box}>
      <button type="button" className={`x-item${route.screen === 'settings' ? ' is-on' : ''}`} aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)} {...tip('Settings')}>
        <span className="x-g" aria-hidden>
          {ICON.settings}
        </span>
        <span className="x-t">Settings</span>
      </button>
      {open ? (
        <div className={`x-pop${rail ? ' is-rail' : ''}`} role="menu" aria-label="Settings">
          <div className="x-row" role="group" aria-label="Theme">
            <span className="x-l">
              <span aria-hidden>{ICON.theme}</span> Theme
            </span>
            <span className="x-seg">
              {(['system', 'light', 'dark'] as const).map((t) => (
                <button key={t} type="button" role="menuitemradio" aria-checked={theme === t} className={theme === t ? 'is-on' : undefined} onClick={() => setTheme(t)}>
                  {t === 'system' ? 'Auto' : t === 'light' ? 'Light' : 'Dark'}
                </button>
              ))}
            </span>
          </div>
          <a role="menuitem" className="x-link" href={href({ screen: 'settings' })}>
            <span aria-hidden>{ICON.assistant}</span> Assistant settings
          </a>
        </div>
      ) : null}
    </div>
  );
}

function Sidebar({ rail, setRail }: { rail: boolean; setRail: (v: boolean) => void }) {
  const route = useEditor((s) => s.route);
  const nav = useRef<HTMLElement>(null);
  const on = (s: string) => route.screen === s || (s === 'library' && route.screen === 'entity') || (s === 'home' && (route.screen === 'project' || route.screen === 'versions' || route.screen === 'version'));
  // Folded to icons, each icon names itself in a tooltip on hover and focus (RailTip).
  const tip = (label: string): Record<string, string> => (rail ? { 'data-tip': label, 'aria-label': label } : { title: label });

  const item = (key: string, label: string, glyph: string, link: string, hint: string) => (
    <a key={key} href={link} className={`x-item${on(key) ? ' is-on' : ''}`} {...tip(rail ? label : hint)} aria-current={on(key) ? 'page' : undefined}>
      <span className="x-g" aria-hidden>
        {glyph}
      </span>
      <span className="x-t">{label}</span>
    </a>
  );

  return (
    <nav ref={nav} className={`fb-side fb-sb${rail ? ' is-rail' : ''}`} aria-label="Main">
      <ProjectSwitcher rail={rail} />
      <div className="x-group">
        {item('home', 'Home', ICON.project, href({ screen: 'home' }), "The project's home: its workflows, Library, versions, compile and dress")}
        {item('library', 'Library', ICON.library, href({ screen: 'library', tab: 'agent' }), 'Agents, skills, rules, artifact types and scripts the workflows use')}
      </div>
      {rail ? <WorkflowFlyout /> : <WorkflowTreeGroup />}
      <div className="x-group">
        {item('compile', 'Compile', ICON.compile, href({ screen: 'compile' }), 'See the files each target gets')}
        {item('export', 'Dress', ICON.dress, href({ screen: 'export' }), 'Install the harness on a repo, or download it')}
      </div>
      <div className="x-foot">
        <SettingsMenu rail={rail} tip={tip} />
        <button type="button" className="x-item" onClick={() => setRail(!rail)} {...tip(rail ? 'Expand the sidebar' : 'Collapse the sidebar')}>
          <span className="x-g" aria-hidden>
            {rail ? ICON.expand : ICON.collapse}
          </span>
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
        {ICON.close}
      </button>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const screen = useEditor((s) => s.route.screen);
  const [pref, setPref] = useState<string | null>(() => readPref(RAIL_KEY));
  // The names stay visible on a first visit; only a narrow window folds the sidebar on the canvas.
  const rail = pref === null ? screen === 'workflow' && typeof window !== 'undefined' && window.innerWidth < 1280 : pref === 'rail';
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
        <PageHeader />
        <main className="fb-content">{children}</main>
      </div>
      {claude ? <ClaudePanel /> : null}
      <Picker />
      <ToastView />
    </div>
  );
}
