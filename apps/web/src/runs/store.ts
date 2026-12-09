/**
 * Runs, live (docs/cutover-spec.md). Runs come from the Gateway: the list is read again every few
 * seconds while runs move, less often while nothing does, never while the page is hidden
 * (`nextListWait`), to find runs this page does not know yet. Every run that is not settled, and
 * the open one, is followed live over the browser's one stream (ADR-0050) and folded in the browser
 * (runs-client); each event redraws, in one update, the run's row, its open requests (the Inbox
 * and the badges) and its page when open (`reduceFold`): what needs you is read from the same fold
 * the run page shows, never from a list of its own. `reduceRuns` and `reduceFold` are the pure
 * part. Nothing here keeps a copy that must persist.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { followLaunches, runsSource, getEarlier, getRun, listRuns, parseEvent, type LaunchStep, type RunEvent, type NeedsItem, type RunSummary, type RunView, type Talk, type TalkLine, type TranscriptLine } from './api';
import { followTalk, getTalk as readTalk } from './talks';
import { createNotifier, notificationPermission, systemNotify, type Notifier } from './notify';

export interface RunPageView {
  rid: string;
  run?: RunView;
  lines: TranscriptLine[];
  error?: string;
  /** The newest thing heard about this run (a line, a summary, the fetch). */
  lastEventAt?: string;
  /** Side talks about this run, most recent first. */
  talks?: Talk[];
  /** The lines of the talks read so far (the open one), per talk id. */
  talkLines?: Record<string, TalkLine[]>;
  /** Earlier lines read on demand, per voice ('' = the orchestrator); they go before `lines`. */
  older?: Record<string, TranscriptLine[]>;
  /** How many earlier lines each voice still has on the server. */
  earlier?: Record<string, number>;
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
  /** The list could not be read at all: no runs server (a static build). Run says so. */
  offline?: boolean;
  /** Launch progress heard on the stream, per plan token: the newest step of each stage, in stage order. */
  launches: Record<string, LaunchStep[]>;
}

export const initialRuns = (): RunsState => ({ runs: [], loaded: false, live: 'connecting', view: null, items: {}, launches: {} });

const STAGES = ['compile', 'agents', 'check', 'start'] as const;
/** One stage's newest step replaces the one before it; the list stays in stage order. */
export const mergeStep = (steps: LaunchStep[] | undefined, step: LaunchStep): LaunchStep[] =>
  [...(steps ?? []).filter((x) => x.stage !== step.stage), step].sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage));

const openOf = (items: NeedsItem[]): NeedsItem[] => items.filter((i) => !i.answered && !i.expired);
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
  if (e.type === 'removed') {
    const items = { ...s.items };
    delete items[e.rid];
    const runs = s.runs.filter((r) => r.rid !== e.rid).map((r) => (r.restartOf === e.rid || r.restartedAs === e.rid ? unlink(r, e.rid) : r));
    return { ...s, runs, items, view: s.view?.rid === e.rid ? { ...s.view, error: 'This run was deleted.' } : s.view };
  }
  if (e.type === 'launch') return { ...s, launches: { ...s.launches, [e.token]: mergeStep(s.launches[e.token], e.step) } };
  if (s.view?.rid !== e.rid) return s;
  if (e.type === 'activity') return s.view.run ? { ...s, view: { ...s.view, run: { ...s.view.run, steps: e.steps, lanes: e.lanes, ...(e.copies ? { copies: e.copies } : {}) } } } : s;
  if (e.type === 'talk') return { ...s, view: { ...s.view, talks: upsertTalk(s.view.talks ?? [], e.talk) } };
  if (e.type === 'talkline') {
    const have = s.view.talkLines?.[e.tid];
    if (!have) return s; // not read yet: the fetch brings it
    if (have.some((l) => l.at === e.line.at && l.kind === e.line.kind && l.text === e.line.text)) return s;
    return { ...s, view: { ...s.view, talkLines: { ...s.view.talkLines, [e.tid]: [...have, e.line] } } };
  }
  return { ...s, view: { ...s.view, lines: [...s.view.lines, e.line], lastEventAt: later(s.view.lastEventAt, e.line.at) } };
}

/**
 * A run's fold, as it stands now, into everything that shows it, in one update: its row (a run the
 * list does not hold yet waits for the list), its open requests (the Inbox reads these), and its
 * page when it is the open one. The run page and the Inbox so never disagree, not even for a tick.
 */
export function reduceFold(s: RunsState, now: { summary: RunSummary; run: RunView; lines: TranscriptLine[] }): RunsState {
  const rid = now.summary.rid;
  const runs = s.runs.some((r) => r.rid === rid) ? s.runs.map((r) => (r.rid === rid ? now.summary : r)) : s.runs;
  const open = openOf(now.run.items);
  const items = { ...s.items };
  if (open.length) items[rid] = open;
  else delete items[rid];
  const view = s.view?.rid === rid ? { ...s.view, run: now.run, lines: now.lines, lastEventAt: now.run.lastEventAt ?? s.view.lastEventAt } : s.view;
  return { ...s, runs, items, view };
}

const unlink = (r: RunSummary, rid: string): RunSummary => {
  const x = { ...r };
  if (x.restartOf === rid) delete x.restartOf;
  if (x.restartedAs === rid) delete x.restartedAs;
  return x;
};

/** A talk's newest view replaces the old one; most recent first. */
export const upsertTalk = (talks: Talk[], t: Talk): Talk[] =>
  [t, ...talks.filter((x) => x.id !== t.id)].sort((a, b) => (b.lastAt ?? b.startedAt).localeCompare(a.lastAt ?? a.startedAt));

/** The talk whose events the page follows now (one at a time: the open one). */
let talking: { tid: string; stop: AbortController } | undefined;

/** Shows a talk and its lines in the open run's view. */
function showTalk(rid: string, talk: Talk, lines: TalkLine[]): void {
  const st = runsStore();
  const v = st.getState().view;
  if (v?.rid !== rid) return;
  st.setState({ view: { ...v, talks: upsertTalk(v.talks ?? [], talk), talkLines: { ...v.talkLines, [talk.id]: lines } } });
}

/** Reads one talk's lines into the view, then follows its events on the Assistant's stream. */
export async function loadTalk(rid: string, tid: string): Promise<void> {
  const { talk, lines, conversation, events } = await readTalk(rid, tid);
  if (runsStore().getState().view?.rid !== rid) return;
  showTalk(rid, talk, lines);
  if (talking?.tid === tid && !talking.stop.signal.aborted) return;
  talking?.stop.abort();
  const stop = new AbortController();
  talking = { tid, stop };
  void followTalk(rid, conversation, events, stop.signal, (t, l) => {
    showTalk(rid, t, l);
  }).catch(() => undefined);
}

/** What the sidebar badge counts: open items only (no badge at 0). */
export const openCount = (runs: RunSummary[]): number => runs.reduce((n, r) => n + (r.open > 0 ? r.open : 0), 0);

/** A run started before runs belonged to a project (no `project` on its record). */
export const isBefore = (r: Pick<RunSummary, 'project'>): boolean => !r.project;

/** A project's runs (design-2 §2): its own, and apart the ones from before projects, which show in every project. */
export const projectRuns = (runs: RunSummary[], project: string): { mine: RunSummary[]; before: RunSummary[] } => ({
  mine: runs.filter((r) => r.project === project),
  before: runs.filter(isBefore),
});

/** The project's Runs badge: open items of its runs, and of the runs from before projects (no other row shows those). */
export const projectOpen = (runs: RunSummary[], project: string): number => openCount(runs.filter((r) => r.project === project || isBefore(r)));

/** Open items per project, for the project switcher's "n need you" (runs from before projects are not any project's). */
export function openByProject(runs: RunSummary[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of runs) if (r.project && r.open > 0) m.set(r.project, (m.get(r.project) ?? 0) + r.open);
  return m;
}

/** "1 needs you", "3 need you". */
export const needWord = (n: number): string => `${n} need${n === 1 ? 's' : ''} you`;

/** The rows that need you first, then newest first. */
export const listOrder = (runs: RunSummary[]): RunSummary[] => [...runs].sort((a, b) => Number(b.open > 0 || b.state === 'needs-you') - Number(a.open > 0 || a.state === 'needs-you') || newestFirst(a, b));

let store: StoreApi<RunsState> | undefined;
export const runsStore = (): StoreApi<RunsState> => (store ??= createStore<RunsState>(() => initialRuns()));
export const useRuns = <T>(sel: (s: RunsState) => T): T => useStore(runsStore(), sel);

/* ───────── actions ───────── */

/** Reads a run's items; keeps its open ones for the list. */
export async function loadItems(rid: string): Promise<NeedsItem[]> {
  const read = (await getRun(rid)).run.items;
  // a run followed live has a fold that may be newer than the read that was in flight: the fold wins
  const items = runsSource().now(rid)?.run.items ?? read;
  const st = runsStore();
  const open = openOf(items);
  const next = { ...st.getState().items };
  if (open.length) next[rid] = open;
  else delete next[rid];
  st.setState({ items: next });
  return items;
}

/**
 * The open items of the listed runs. The list caught each run's fold up, so they are drawn from it
 * with nothing read again (every tab of a browser reads its list, and a read per open run per tab
 * held the requests a page needs); only a run with no fold here (an imported one) is read.
 */
async function itemsOf(runs: RunSummary[]): Promise<void> {
  const unread: string[] = [];
  for (const r of runs) {
    if (r.open === 0) continue;
    if (runsSource().now(r.rid) !== undefined) draw(r.rid);
    else unread.push(r.rid);
  }
  await Promise.all(unread.map((rid) => loadItems(rid).catch(() => [])));
}

export async function loadRuns(): Promise<void> {
  pollSoon();
  const st = runsStore();
  try {
    const runs = (await listRuns()).sort(newestFirst);
    st.setState({ runs, loaded: true, error: undefined, offline: false });
    await itemsOf(runs);
    watchLive(runs);
  } catch (e) {
    st.setState({ loaded: true, error: (e as Error).message, offline: true });
  }
}

let probing = false;
/** Reads the list once, when nothing has (a static build opens no stream; Run needs to know). */
export function probeRuns(): void {
  const s = runsStore().getState();
  if (!s.loaded && !probing) {
    probing = true;
    void loadRuns().finally(() => (probing = false));
  }
}


let viewing = 0;
/** Opens (or refreshes) the run page's view. */
export async function loadView(rid: string): Promise<void> {
  const st = runsStore();
  if (st.getState().view?.rid !== rid) st.setState({ view: { rid, lines: [] } });
  const n = ++viewing;
  try {
    const read = await getRun(rid);
    if (n !== viewing || st.getState().view?.rid !== rid) return;
    const { talks, earlier } = read;
    // events drawn while the read was in flight are already in the fold: never draw the older read over them
    const { run, lines } = runsSource().now(rid) ?? read;
    const last = [run.lastEventAt, lines[lines.length - 1]?.at].filter((x): x is string => !!x).reduce<string | undefined>((a, b) => later(a, b), undefined);
    const open = openOf(run.items);
    const items = { ...st.getState().items };
    if (open.length) items[rid] = open;
    else delete items[rid];
    const prev = st.getState().view;
    const older = prev?.rid === rid ? prev.older : undefined;
    const left: Record<string, number> = {};
    for (const [k, n] of Object.entries(earlier ?? {})) if (n - (older?.[k]?.length ?? 0) > 0) left[k] = n - (older?.[k]?.length ?? 0);
    st.setState({
      view: { rid, run, lines, ...(last ? { lastEventAt: last } : {}), talks: talks ? keepRead(talks, prev) : (prev?.talks ?? []), ...(prev?.talkLines ? { talkLines: prev.talkLines } : {}), ...(older ? { older } : {}), earlier: left },
      items,
    });
    notifier?.seen(run.items);
    followView(rid);
  } catch (e) {
    if (n !== viewing || st.getState().view?.rid !== rid) return;
    st.setState({ view: { ...st.getState().view!, error: (e as Error).message } });
  }
}

/** A talk whose events were read (it has lines) keeps that view: the list alone does not say what it waits on. */
export const keepRead = (talks: Talk[], prev: RunPageView | null | undefined): Talk[] => talks.map((t) => (prev?.talkLines?.[t.id] ? (prev.talks?.find((p) => p.id === t.id) ?? t) : t));

/** Reads a voice's earlier lines into the view, before the ones it holds. */
export async function loadEarlier(rid: string, lane: string): Promise<void> {
  const st = runsStore();
  const v = st.getState().view;
  if (v?.rid !== rid) return;
  const have = (v.older?.[lane]?.length ?? 0) + v.lines.filter((l) => (l.lane ?? '') === lane).length;
  const r = await getEarlier(rid, lane, have);
  const now = st.getState().view;
  if (now?.rid !== rid) return;
  st.setState({ view: { ...now, older: { ...now.older, [lane]: [...r.lines, ...(now.older?.[lane] ?? [])] }, earlier: { ...now.earlier, [lane]: r.earlier } } });
}

export function closeView(): void {
  // the run is still followed while it is not settled: its row and the Inbox stay live
  viewed = undefined;
  talking?.stop.abort();
  talking = undefined;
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
  /** Opens the run's page, in the run's own project when it has one. */
  open: (rid: string, project?: string, item?: string) => void;
  /** The run page open now, if any. */
  currentRid: () => string | undefined;
}

/** How often the list catches its live runs up while something moves (the run page follows its own run's stream). */
export const LIST_EVERY_MS = 4000;
/** The longest wait between two reads of the list while nothing moves. */
export const LIST_QUIET_MAX_MS = 60_000;
/** Runs in these states never move again by themselves. */
const SETTLED = new Set(['done', 'failed', 'cancelled', 'abandoned']);

/**
 * The wait before the next read of the list: every LIST_EVERY_MS while a read just changed
 * something or after one quiet read; then doubling with each more quiet read (a run that is working but writes nothing new
 * still gets read, just less often: at most every 16 s; when every run has settled, up to a
 * minute); after failed reads, the same doubling from LIST_EVERY_MS. A person's own action reads
 * at once and starts over (`loadRuns`). One read at a time: the next is planned when one ends.
 */
export function nextListWait(o: { quiet: number; failures: number; live: boolean }): number {
  const n = Math.max(o.quiet, o.failures);
  const cap = o.failures > 0 || !o.live ? LIST_QUIET_MAX_MS : 4 * LIST_EVERY_MS;
  return Math.min(LIST_EVERY_MS * 2 ** Math.max(0, n - 1), cap);
}

/** The list's polling: reads in a row without news, reads in a row that failed, the timer. */
const polling: { quiet: number; failures: number; timer: ReturnType<typeof setTimeout> | undefined; reading: boolean } = { quiet: 0, failures: 0, timer: undefined, reading: false };

/** Reads the list now (unless a read is under way, or the page is hidden), then plans the next read. */
async function pollList(): Promise<void> {
  clearTimeout(polling.timer);
  polling.timer = undefined;
  if (polling.reading || document.visibilityState === 'hidden') return; // a hidden page reads again when it shows
  polling.reading = true;
  let changed: boolean;
  try {
    changed = await refreshList();
    polling.failures = runsStore().getState().live === 'lost' ? polling.failures + 1 : 0;
  } finally {
    polling.reading = false;
  }
  polling.quiet = changed ? 0 : polling.quiet + 1;
  const live = runsStore().getState().runs.some((r) => !SETTLED.has(r.state));
  polling.timer = setTimeout(() => void pollList(), nextListWait({ quiet: polling.quiet, failures: polling.failures, live }));
}

/** Something happened that may change the list (a run started, answered, deleted): poll fast again. */
function pollSoon(): void {
  polling.quiet = 0;
  if (started && !polling.reading && polling.timer !== undefined) {
    clearTimeout(polling.timer);
    polling.timer = setTimeout(() => void pollList(), LIST_EVERY_MS);
  }
}

/** The list read again: each run whose summary moved is a `summary` event, as one stream would give. Answers whether anything moved. */
async function refreshList(): Promise<boolean> {
  const st = runsStore();
  const before = st.getState().runs;
  let runs: RunSummary[];
  try {
    runs = await listRuns();
  } catch (e) {
    st.setState({ live: 'lost', ...(st.getState().loaded ? {} : { loaded: true, error: (e as Error).message, offline: true }) });
    return false;
  }
  // the first read, or the first since a read failed (under load a read can fail once): the list is taken whole, and the page is back
  if (!st.getState().loaded || st.getState().offline) {
    st.setState({ runs: runs.sort(newestFirst), loaded: true, error: undefined, offline: false, live: 'open' });
    await itemsOf(runs);
    watchLive(runs);
    return true;
  }
  if (st.getState().live !== 'open') st.setState({ live: 'open' });
  let moved = runs.length !== before.length;
  for (const run of runs) {
    const prev = before.find((r) => r.rid === run.rid);
    if (prev && JSON.stringify(prev) === JSON.stringify(run)) continue;
    moved = true;
    const now = st.getState();
    st.setState(reduceRuns(now, { type: 'summary', run }));
    if (now.view?.rid !== run.rid && prev && run.open > 0 && run.open < prev.open) void loadItems(run.rid).catch(() => []);
    void notifier?.summary(prev, run);
  }
  watchLive(runs);
  return moved;
}

/** The runs followed live, each with what stops it: every run not settled, and the open one. */
const watching = new Map<string, AbortController>();
/** The run whose page is open (its link's state is the page's "Reconnecting…"). */
let viewed: string | undefined;

/** Draws a run from its fold into its row, the Inbox and its page at once; tells the notifier what moved. */
function draw(rid: string): void {
  const now = runsSource().now(rid);
  if (now === undefined) return;
  const st = runsStore();
  const prev = st.getState().runs.find((r) => r.rid === rid);
  st.setState(reduceFold(st.getState(), now));
  if (prev !== undefined && JSON.stringify(prev) !== JSON.stringify(now.summary)) void notifier?.summary(prev, now.summary);
}

/** Follows one run's stream (once at a time per run) until it settles or the page goes. */
function watch(rid: string): void {
  if (watching.has(rid)) return;
  const stop = new AbortController();
  watching.set(rid, stop);
  const st = runsStore();
  runsSource()
    .follow(
      rid,
      stop.signal,
      () => {
        draw(rid);
      },
      (link) => {
        if (viewed === rid) st.setState({ live: link });
      },
    )
    .then(() => {
      draw(rid);
    })
    .catch((e: unknown) => {
      const v = st.getState().view;
      if (v?.rid === rid && !stop.signal.aborted) st.setState({ view: { ...v, error: (e as Error).message } });
    })
    .finally(() => {
      if (watching.get(rid) === stop) watching.delete(rid);
    });
}

/** Every run the list shows that is not settled is followed live; a run gone from the list is let go. */
function watchLive(runs: RunSummary[]): void {
  for (const r of runs) if (!SETTLED.has(r.state)) watch(r.rid);
  for (const [rid, stop] of watching) {
    if (rid !== viewed && !runs.some((r) => r.rid === rid)) {
      stop.abort();
      watching.delete(rid);
    }
  }
}

/** The run page follows its run's stream: every event folds into the view, its row and the Inbox at once. */
export function followView(rid: string): void {
  viewed = rid;
  watch(rid);
}

/**
 * The person commits what an ended run left (ADR-0048 item 6). The engine records it as one fact,
 * which the page draws as it comes over the run's stream, as any event: no second read of the page.
 */
export function commitRunWork(rid: string, body: { message: string; author?: { name: string; email: string } }): Promise<void> {
  return commandAndDraw(rid, 'commitWork', body);
}

/**
 * The person undoes a run control (ADR-0060): the engine records the undo as a fact of its own,
 * which the page draws when it comes over the run's stream, as any event.
 */
export function undoRunControl(rid: string, seq: number): Promise<void> {
  return commandAndDraw(rid, 'control', { undo: seq });
}

/** A person's command, then the page drawn from the run's stream once its event has come. */
async function commandAndDraw(rid: string, type: 'commitWork' | 'control', body: Record<string, unknown>): Promise<void> {
  const src = runsSource();
  const seq = await src.commandAt(rid, type, body);
  const st = runsStore();
  await src.followTo(rid, seq, () => {
    const fold = src.foldOf(rid);
    const v = st.getState().view;
    if (!fold || v?.rid !== rid) return;
    const { run, lines } = fold.view();
    st.setState({ view: { ...v, run, lines, lastEventAt: run.lastEventAt ?? v.lastEventAt } });
  });
}

/** Starts reading runs (once): the list now and every LIST_EVERY_MS; the open run's page follows its stream. */
export function startRuns(deps: StreamDeps): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  notifier = createNotifier({
    where: (rid) => ({ visible: document.visibilityState === 'visible', onThatRun: deps.currentRid() === rid, permission: notificationPermission() }),
    toast: deps.toast,
    open: deps.open,
    items: loadItems,
    system: systemNotify,
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    notifier?.visible();
    // back on the page: read now, and fast again
    polling.quiet = 0;
    void pollList();
  });
  void pollList();
  // the Run dialog's launch progress (dress, commit, preflight) comes from the server that prepares the repository, through the Gateway
  followLaunches((data) => {
    const e = parseEvent(data);
    if (e) runsStore().setState(reduceRuns(runsStore().getState(), e));
  }, new AbortController().signal);
}

/** The run page's title: its own title ("Add CSV export"), else "Feature · flowbench" (the run id until it is known). */
export const runTitle = (s: RunsState, rid: string): string => {
  const r = (s.view?.rid === rid ? s.view.run : undefined) ?? s.runs.find((x) => x.rid === rid);
  return r ? r.title ?? `${r.workflow} · ${r.folderName}` : rid;
};
export const useRunTitle = (rid: string): string => useRuns((s) => runTitle(s, rid));
