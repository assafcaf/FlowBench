/** Boot: the store (autosaved doc or the PAD-like example), the diagnostics feed, hash routing,
 *  global undo/redo/save keys. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Routes } from './routes';
import { createEditor, editor, installEditor, routeFromLocation } from './store/editor';
import { autosave, loadSession, trackVersions } from './store/persist';
import { update } from './claude/draft';
import { versions } from './store/versions';
import { openVersions, projects, syncCurrentName } from './store/projects';
import { href, parseRoute } from './store/route';
import { createDiagFeed, installDiagFeed } from './validate/diagnostics';
import { finderKeys } from './find/Finder';
import { startCatalogSync } from './find/catalog';
import './ui/tokens.css';
import './ui/app.css';

const saved = loadSession();
// The project is view only until Edit (a draft); Save version makes the draft the next version.
const store = createEditor(saved.doc, { route: routeFromLocation(), draft: saved.draft, requireDraft: true });
installEditor(store);
// Dev only: the store on window, so a browser check can drive the editor like an edit would.
if (import.meta.env.DEV) (window as unknown as { __flowbench?: unknown }).__flowbench = { editor };
installDiagFeed(createDiagFeed(store));
autosave(store);
// The open project's versions (v1 = what it holds the first time); each Save version adds one.
openVersions(projects.getState().current, store.getState().draft?.base ?? store.getState().doc);
trackVersions(store, (list) => versions.getState().set(list));
// The open project's name follows its harness name.
store.subscribe((s, p) => {
  const saved = s.draft ? s.draft.base : s.doc;
  if (saved !== (p.draft ? p.draft.base : p.doc)) syncCurrentName(saved);
});

// URL hash ⇄ store route.
window.addEventListener('hashchange', () => {
  const r = parseRoute(location.hash);
  if (href(r) !== href(store.getState().route)) store.getState().navigate(r);
});
store.subscribe((s, p) => {
  if (s.route === p.route) return;
  const h = href(s.route);
  if (location.hash !== h) location.hash = h;
});

// Every project's workflows, to the local server for MCP find_workflow (quiet without one).
startCatalogSync();

window.addEventListener('keydown', (e) => {
  if (finderKeys(e)) return;
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) return;
  const typing = (e.target as HTMLElement).closest('input, textarea, select');
  const k = e.key.toLowerCase();
  if (k === 's') {
    // Save = Save version (the one save verb); Download .json lives in the project menu.
    e.preventDefault();
    if (editor().getState().draft) update();
  } else if (!typing && k === 'z') {
    e.preventDefault();
    if (e.shiftKey) editor().getState().redo();
    else editor().getState().undo();
  } else if (!typing && k === 'y') {
    e.preventDefault();
    editor().getState().redo();
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Routes />
  </StrictMode>,
);
