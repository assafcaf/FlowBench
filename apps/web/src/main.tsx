/** Boot: the open project from the Registry (after a one-time import of this browser's old
 *  storage), the store, the diagnostics feed, hash routing, global undo/redo/save keys. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createEditor, editor, installEditor, routeFromLocation } from './store/editor';
import { update } from './claude/draft';
import { bootRegistry, followRegistry, syncRegistry, type Loaded } from './store/projects';
import { onLive } from './live';
import type { ImportReport } from './registry/legacy';
import { href, parseLocation, parseRoute } from './store/route';
import { createDiagFeed, installDiagFeed } from './validate/diagnostics';
import { finderKeys } from './find/Finder';
import './ui/tokens.css';
import './ui/app.css';

const root = createRoot(document.getElementById('root')!);

function oldStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** Until the Registry answers: the loading state; when it can't be reached, say so (no fallback). */
async function boot(): Promise<void> {
  root.render(
    <div className="fb-empty" role="status">
      Loading your projects…
    </div>,
  );
  let got: { loaded: Loaded; report: ImportReport; head: number };
  try {
    got = await bootRegistry({ storage: oldStorage(), preferred: parseLocation(location.hash).project });
  } catch (e) {
    root.render(
      <div className="fb-empty" role="alert">
        <p>{e instanceof Error ? e.message : String(e)}</p>
        <p>Nothing was loaded from this browser instead: projects are kept by the Registry.</p>
        <button type="button" className="fb-btn" onClick={() => void boot()}>
          Try again
        </button>
      </div>,
    );
    return;
  }
  // Routes first: its hash listener must run before the one start() adds.
  const { Routes } = await import('./routes');
  start(got.loaded, got.report, got.head);
  root.render(
    <StrictMode>
      <Routes />
    </StrictMode>,
  );
}

function start(loaded: Loaded, report: ImportReport, head: number) {
  // The project is view only until Edit (a draft); Save version makes the draft the next version.
  const store = createEditor(loaded.doc, { route: routeFromLocation(), draft: loaded.draft, requireDraft: true });
  installEditor(store);
  // Dev only: the store on window, so a browser check can drive the editor like an edit would.
  if (import.meta.env.DEV) (window as unknown as { __flowbench?: unknown }).__flowbench = { editor };
  installDiagFeed(createDiagFeed(store));
  // The Registry keeps the draft (autosaved), the versions (Save version) and the project's name.
  syncRegistry(store, loaded);
  // A save made elsewhere reaches this tab on the browser's one live stream (FLOW-120).
  followRegistry(onLive, head);
  const lost = report.failed.map((f) => `${f.project} (${f.why})`).join('; ');
  if (lost) store.getState().toast(`Not imported from this browser, kept here: ${lost}`);
  else if (report.imported.length) store.getState().toast(`Imported ${report.imported.length} project${report.imported.length === 1 ? '' : 's'} from this browser into the Registry.`);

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
}

void boot();
