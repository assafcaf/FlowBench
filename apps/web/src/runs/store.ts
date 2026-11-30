/**
 * Runs, live (design §4, Live updates). One EventSource on /runs/stream, opened when the app
 * loads, keeps the run summaries; the run page's view (GET /runs/<rid>) is refetched on each
 * `summary` for its run and gets `line` events appended. `reduceRuns` is the pure part.
 * Nothing here copies step state: the server reads it from the run folder.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { STREAM, getRun, listRuns, parseEvent, type RunEvent, type NeedsItem, type RunSummary, type RunView, type TranscriptLine } from './api';
import { createNotifier, notificationPermission, systemNotify, type Notifier } from './notify';

export interface RunPageView {
  rid: string;
  run?: RunView;
  lines: TranscriptLine[];
  error?: string;
  /** The newest thing heard about this run (a line, a summary, the fetch). */
  lastEventAt?: string;
}

export interface RunsState {
  /** Newest first. */
  runs: RunSummary[];
  loaded: boolean;
  /** Why the list could not be read (no server), in words. */
  error?: string;
  /** The stream: connecting, open, or lost (the header says "Reconnecting…"). */
  live: 'connecting' | 'open' | 'lost';
  view: RunPageView | null;
  /** The open items of each run that has some (the list shows their question). */
  items: Record<string, NeedsItem[]>;
}

export const initialRuns = (): RunsState => ({ runs: [], loaded: false, live: 'connecting', view: null, items: {} });

const newestFirst = (a: RunSummary, b: RunSummary) => Date.parse(b.startedAt) - Date.parse(a.startedAt);
const later = (a: string | undefined, b: string): string => (a && Date.parse(a) > Date.parse(b) ? a : b);

/** The store's reaction to one stream event. */
export function reduceRuns(s: RunsState, e: RunEvent): RunsState {
  if (e.type === 'summary') {
    const i = s.runs.findIndex((r) => r.rid === e.run.rid);
    const runs = i >= 0 ? s.runs.map((r, j) => (j === i ? e.run : r)) : [...s.runs, e.run].sort(newestFirst);
    const view = s.view?.rid === e.run.rid && s.view.run ? { ...s.view, run: { ...s.view.run, ...e.run } } : s.view;
    let items = s.items;
    if (e.run.open <= 0 && items[e.run.rid]) {
      items = { ...items };
      delete items[e.run.rid];
    }
    return { ...s, runs, view, items };
  }
  if (s.view?.rid !== e.rid) return s;
  return { ...s, view: { ...s.view, lines: [...s.view.lines, e.line], lastEventAt: later(s.view.lastEventAt, e.line.at) } };
}

/** What the sidebar badge counts: open items only (no badge at 0). */
export const openCount = (runs: RunSummary[]): number => runs.reduce((n, r) => n + (r.open > 0 ? r.open : 0), 0);

/** The rows that need you first, then newest first. */
export const listOrder = (runs: RunSummary[]): RunSummary[] => [...runs].sort((a, b) => Number(b.open > 0 || b.state === 'needs-you') - Number(a.open > 0 || a.state === 'needs-you') || newestFirst(a, b));

let store: StoreApi<RunsState> | undefined;
export const runsStore = (): StoreApi<RunsState> => (store ??= createStore<RunsState>(() => initialRuns()));
export const useRuns = <T>(sel: (s: RunsState) => T): T => useStore(runsStore(), sel);

/* ───────── actions ───────── */

const openOf = (items: NeedsItem[]) => items.filter((i) => !i.answered && !i.expired);

/** Reads a run's items; keeps its open ones for the list. */
export async function loadItems(rid: string): Promise<NeedsItem[]> {
  const items = (await getRun(rid)).run.items;
  const st = runsStore();
  const open = openOf(items);
  const next = { ...st.getState().items };
  if (open.length) next[rid] = open;
  else delete next[rid];
  st.setState({ items: next });
  return items;
}

export async function loadRuns(): Promise<void> {
  const st = runsStore();
  try {
    const runs = (await listRuns()).sort(newestFirst);
    st.setState({ runs, loaded: true, error: undefined });
    await Promise.all(runs.filter((r) => r.open > 0).map((r) => loadItems(r.rid).catch(() => [])));
  } catch (e) {
    st.setState({ loaded: true, error: (e as Error).message });
  }
}

let viewing = 0;
/** Opens (or refreshes) the run page's view. */
export async function loadView(rid: string): Promise<void> {
  const st = runsStore();
  if (st.getState().view?.rid !== rid) st.setState({ view: { rid, lines: [] } });
  const n = ++viewing;
  try {
    const { run, lines } = await getRun(rid);
    if (n !== viewing || st.getState().view?.rid !== rid) return;
    const last = [run.lastEventAt, lines[lines.length - 1]?.at].filter((x): x is string => !!x).reduce<string | undefined>((a, b) => later(a, b), undefined);
    const open = openOf(run.items);
    const items = { ...st.getState().items };
    if (open.length) items[rid] = open;
    else delete items[rid];
    st.setState({ view: { rid, run, lines, ...(last ? { lastEventAt: last } : {}) }, items });
    notifier?.seen(run.items);
  } catch (e) {
    if (n !== viewing || st.getState().view?.rid !== rid) return;
    st.setState({ view: { ...st.getState().view!, error: (e as Error).message } });
  }
}

export function closeView(): void {
  runsStore().setState({ view: null });
}

/** Marks an item answered by you at once (the refetch then confirms it). */
export function markAnswered(itemId: string, answer: { answer: string; label: string; comment?: string }): void {
  const st = runsStore();
  const v = st.getState().view;
  if (!v?.run) return;
  const items = v.run.items.map((it) => (it.id === itemId ? { ...it, answered: { ...answer, at: new Date().toISOString(), by: 'you' as const } } : it));
  st.setState({ view: { ...v, run: { ...v.run, items, open: items.filter((i) => !i.answered && !i.expired).length } } });
}

/* ───────── the stream ───────── */

let notifier: Notifier | undefined;
let started = false;

export interface StreamDeps {
  toast: (text: string, open?: () => void) => void;
  open: (rid: string) => void;
  /** The run page open now, if any. */
  currentRid: () => string | undefined;
}

/** Opens the one EventSource (once). Reconnects after a lost stream and refetches what it shows. */
export function startRuns(deps: StreamDeps): void {
  if (started || typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  started = true;
  const st = runsStore();
  notifier = createNotifier({
    where: (rid) => ({ visible: document.visibilityState === 'visible', onThatRun: deps.currentRid() === rid, permission: notificationPermission() }),
    toast: deps.toast,
    open: deps.open,
    items: loadItems,
    system: systemNotify,
  });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && notifier?.visible());
  void loadRuns();
  let wait = 2000;
  const connect = () => {
    const es = new EventSource(STREAM);
    es.onopen = () => {
      wait = 2000;
      const was = st.getState().live;
      st.setState({ live: 'open' });
      if (was === 'lost') {
        void loadRuns();
        const rid = st.getState().view?.rid;
        if (rid) void loadView(rid);
      }
    };
    es.onmessage = (m) => {
      const e = parseEvent(String(m.data));
      if (!e) return;
      const before = st.getState();
      const prev = e.type === 'summary' ? before.runs.find((r) => r.rid === e.run.rid) : undefined;
      st.setState(reduceRuns(before, e));
      if (e.type !== 'summary') return;
      if (before.view?.rid === e.run.rid) void loadView(e.run.rid);
      void notifier?.summary(prev, e.run);
    };
    es.onerror = () => {
      st.setState({ live: 'lost' });
      // The browser retries an open stream by itself; a refused one (no server, 404) is closed.
      if (es.readyState === EventSource.CLOSED) {
        setTimeout(connect, wait);
        wait = Math.min(wait * 2, 60000);
      }
    };
  };
  connect();
}

/** The run page's title: "Feature · flowbench" (the run id until it is known). */
export const runTitle = (s: RunsState, rid: string): string => {
  const r = (s.view?.rid === rid ? s.view.run : undefined) ?? s.runs.find((x) => x.rid === rid);
  return r ? `${r.workflow} · ${r.folderName}` : rid;
};
export const useRunTitle = (rid: string): string => useRuns((s) => runTitle(s, rid));
