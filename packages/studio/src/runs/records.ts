/**
 * The runs server's memory: run records (cached, saved through the store), their transcript
 * lines, the SSE streams, and the view of each run that a refresh derives from the run folder.
 * Every other part of the runs server works through the `RunCtx` made here.
 */
import { basename } from 'node:path';
import type { Steer } from '../acp.js';
import type { StudioEvent } from '../events.js';
import { allLanes, diskLanes, endLanes, readOutputs } from './activity.js';
import { EMPTY, FINISHED, INTERRUPTED, RunError, type RunManagerOptions } from './common.js';
import { copiesOf } from './copies.js';
import { deriveRun, isOpen } from './derive.js';
import { parseState, readDisk, runDirOf, shellFb, type Fb } from './fb.js';
import { fbAt, listNow, runManifest, withMade } from './files.js';
import { isEmptyQuery, matchRun, number, parseQuery, readInputs, runTitle } from './history.js';
import { runStore, type RunStore } from './store.js';
import type { Manifest } from '@flowbench/schema';
import type { RunEvent, RunRecord, RunState, RunSummary, RunView, TranscriptLine } from './types.js';

declare global {
  /** Turns in flight; above 0 the dev server does not reload the studio module (vite.config.ts). */
  var __flowbenchBusy: number | undefined;
  /** SSE listeners, kept across a reload of this module so open streams keep getting events. */
  var __flowbenchRunStreams: Set<(e: RunEvent) => void> | undefined;
}
globalThis.__flowbenchBusy ??= 0;

/** A run that works now: its drive (or turn), and what waits on it. */
export interface Live {
  abort: AbortController;
  finished: Promise<void>;
  text: string;
  /** Something else happened since the last words (an agent worked): the next words start a new paragraph. */
  brk?: boolean;
  lastMessage: string;
  /** What each agent the orchestrator started is saying, by its Agent call id. */
  sub: Map<string, string>;
  /** The `done` event of the turn. */
  done?: Extract<StudioEvent, { type: 'done' }>;
  /** ACP permission id → item id. */
  acp: Map<string, string>;
  resolvers: Map<string, (optionId: string | undefined) => void>;
  /** An answer given while the turn was still running: the next turn's line 2. */
  pending?: string;
  /** Puts a message into the running turn, when the agent can take one mid-turn. */
  steer?: Steer;
  debounce?: ReturnType<typeof setTimeout>;
  /** A refresh asked for by a subagent's tool call (at most one waiting). */
  activity?: ReturnType<typeof setTimeout>;
  /** An engine drive (drive.ts): what waits on the person, and each running agent's way in. */
  engine?: EngineLive;
}

export interface EngineLive {
  /** Answers the drive waits for, by `ask:<key>` / `gate:<key>`. */
  waits: Map<string, (v: unknown) => void>;
  /** A running agent instance's steering, by its lane. */
  steers: Map<string, Steer>;
  /** Instances whose session is in a turn now, by key. */
  running: Set<string>;
  /** Something changed that the walk must see again (an answer it was not waiting for): walk once more. */
  again?: boolean;
}

/** A fresh `Live`; with `engine`, one for an engine drive. */
export const newLive = (engine?: true): Live => ({
  abort: new AbortController(),
  finished: Promise.resolve(),
  text: '',
  lastMessage: '',
  sub: new Map(),
  acp: new Map(),
  resolvers: new Map(),
  ...(engine ? { engine: { waits: new Map(), steers: new Map(), running: new Set() } } : {}),
});

export interface RunCtx {
  o: RunManagerOptions;
  fb: Fb;
  store: RunStore;
  streams: Set<(e: RunEvent) => void>;
  records: Map<string, RunRecord>;
  lives: Map<string, Live>;
  /** folder → rid of the run whose turn holds the repo's own checkout (a run without its own
   *  worktree), or '' while a launch dresses and commits there or a run starts. Runs with their own
   *  worktree never take it: their turns are one per run (`lives`). */
  busy: Map<string, string>;
  views: Map<string, RunView>;
  lastSent: Map<string, string>;
  lastActivity: Map<string, string>;
  lastEvent: Map<string, string>;
  chains: Map<string, Promise<unknown>>;
  /** Turns an idle agent session takes outside a drive (the person wrote to it), by `<rid>:<key>`. */
  asides: Map<string, Promise<unknown>>;
  now(): string;
  send(e: RunEvent): void;
  init(): void;
  rec(rid: string): RunRecord;
  save(r: RunRecord): void;
  line(rid: string, l: Omit<TranscriptLine, 'at'>): void;
  refresh(rid: string): Promise<RunView>;
  backfill(r: RunRecord, m: Manifest | undefined): void;
}

export function createRunCtx(o: RunManagerOptions): RunCtx {
  const fb = o.fb ?? shellFb;
  const store: RunStore = runStore(o.root);
  const streams = o.streams ?? (globalThis.__flowbenchRunStreams ??= new Set());
  const records = new Map<string, RunRecord>();
  const lives = new Map<string, Live>();
  const busy = new Map<string, string>();
  const views = new Map<string, RunView>();
  const lastSent = new Map<string, string>();
  const lastActivity = new Map<string, string>();
  const lastEvent = new Map<string, string>();
  const chains = new Map<string, Promise<unknown>>();
  const asides = new Map<string, Promise<unknown>>();
  let ready = false;

  const now = () => new Date().toISOString();
  const send = (e: RunEvent) => {
    for (const s of streams) {
      try {
        s(e);
      } catch {
        /* a closed stream */
      }
    }
  };

  /** On the first request after loading: a turn that was in flight is gone (design §3.5 Restart). */
  function init(): void {
    if (ready) return;
    ready = true;
    for (const r of store.list()) {
      if (r.turn) {
        delete r.turn;
        if (r.lanes) endLanes(r.lanes, now());
        r.note = INTERRUPTED;
        for (const i of r.items) if (i.kind === 'permission' && isOpen(i)) i.expired = true;
        store.save(r);
      }
      records.set(r.rid, r);
    }
    for (const r of number([...records.values()])) store.save(r);
  }

  /** Records from before inputs were kept: read them back once, for the title, search and Restart. */
  function backfill(r: RunRecord, m: Manifest | undefined): void {
    if (r.inputs || !m) return;
    r.inputs = readInputs(m, r);
    const t = runTitle(r.inputs);
    if (t) r.title = t;
    save(r);
  }

  const rec = (rid: string): RunRecord => {
    init();
    const r = records.get(rid) ?? store.get(rid);
    if (!r) throw new RunError(404, 'There is no such run.');
    records.set(rid, r);
    return r;
  };
  const save = (r: RunRecord) => store.save(r);
  const line = (rid: string, l: Omit<TranscriptLine, 'at'>) => {
    const full: TranscriptLine = { at: now(), ...l };
    store.append(rid, full);
    lastEvent.set(rid, full.at);
    send({ type: 'line', rid, line: full });
  };

  /** Re-read fb.sh state, log.md, the waits and the files; send `summary` when it changed. */
  function refresh(rid: string): Promise<RunView> {
    const prev = chains.get(rid) ?? Promise.resolve();
    const next = prev.then(() => doRefresh(rid));
    chains.set(rid, next.catch(() => undefined));
    return next;
  }

  async function doRefresh(rid: string): Promise<RunView> {
    const first = rec(rid);
    const st = await fb(fbAt(first), ['state', first.runId]);
    const r = rec(rid); // after the await: answers given meanwhile are in it
    const m = runManifest(r) ?? EMPTY;
    const fbState = parseState(st.code === 0 ? st.stdout : '');
    const disk = readDisk(r.folder, r.runId);
    const d = deriveRun(r, fbState, disk.log, disk.waits, { manifest: m, ...(disk.abandoned ? { abandoned: disk.abandoned } : {}), targets: disk.targets, now: now() });
    if (JSON.stringify(d.items) !== JSON.stringify(r.items)) {
      r.items = d.items;
      save(r);
    }
    backfill(r, runManifest(r));
    const wf = m.workflows.find((w) => w.id === r.workflowId);
    const summary: RunSummary = {
      rid,
      runId: r.runId,
      folder: r.folder,
      folderName: basename(r.folder),
      ...(r.dir && r.dir !== r.folder ? { dir: r.dir } : {}),
      command: r.command,
      workflow: wf?.name ?? r.workflowId,
      ...(d.branch ? { branch: d.branch } : {}),
      state: d.state,
      ...(d.current ? { current: d.current } : {}),
      ...(d.note ? { note: d.note } : {}),
      startedAt: r.startedAt,
      ...(d.endedAt ? { endedAt: d.endedAt } : {}),
      open: d.open,
      ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}),
      ...(r.project ? { project: r.project } : {}),
      workflowId: r.workflowId,
      ...(r.version !== undefined ? { version: r.version } : {}),
      ...(r.harnessHash ? { harnessHash: r.harnessHash } : {}),
      ...(r.title ? { title: r.title } : {}),
      ...(r.n ? { n: r.n } : {}),
      ...(r.restartOf ? { restartOf: r.restartOf } : {}),
      ...(r.restartedAs ? { restartedAs: r.restartedAs } : {}),
      ...(r.continues ? { continues: r.continues } : {}),
      ...(r.continuedAs ? { continuedAs: r.continuedAs } : {}),
      ...(r.driver ? { driver: r.driver } : {}),
    };
    const working = lives.has(rid) && !['done', 'failed', 'abandoned'].includes(d.state);
    const lanes = allLanes(diskLanes(disk.log, readOutputs(runDirOf(r.folder, r.runId), disk.log), working), r.lanes);
    const le = lastEvent.get(rid);
    const steps = withMade(r, d.steps);
    const copies = copiesOf(m, r.workflowId, disk.log, { runId: r.runId, items: (k) => listNow(r, m, k) });
    const view: RunView = { ...summary, steps, lanes, items: d.items, files: disk.files, ...(le ? { lastEventAt: le } : {}), ...(copies.length ? { copies } : {}), ...(lives.get(rid)?.steer || lives.get(rid)?.engine?.steers.size ? { answersNow: true } : {}) };
    views.set(rid, view);
    // What runs inside the steps changes without the summary changing: its own event.
    const act = JSON.stringify([steps, lanes, copies]);
    if (lastActivity.get(rid) !== act) {
      lastActivity.set(rid, act);
      send({ type: 'activity', rid, steps, lanes, copies });
    }
    const key = JSON.stringify(summary);
    if (lastSent.get(rid) !== key) {
      lastSent.set(rid, key);
      send({ type: 'summary', run: summary });
    }
    return view;
  }

  return { o, fb, store, streams, records, lives, busy, views, lastSent, lastActivity, lastEvent, chains, asides, now, send, init, rec, save, line, refresh, backfill };
}

/** Every record on disk is in the cache; true when some were not. */
function loadAll(ctx: RunCtx): boolean {
  let added = false;
  for (const r of ctx.store.list())
    if (!ctx.records.has(r.rid)) {
      ctx.records.set(r.rid, r);
      added = true;
    }
  return added;
}

/** The unfinished runs in a folder (running, needing you or stopped): the newest and how many; finished runs and launches in flight don't count. */
export function openIn(ctx: RunCtx, folder: string): { rid: string; runId: string; state: RunState; count: number } | undefined {
  ctx.init();
  loadAll(ctx);
  const mine = [...ctx.records.values()].filter((r) => r.folder === folder).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  let first: { rid: string; runId: string; state: RunState } | undefined;
  let count = 0;
  for (const r of mine) {
    const state: RunState = ctx.views.get(r.rid)?.state ?? (r.endedAt ? 'done' : 'running');
    if (FINISHED.has(state)) continue;
    first ??= { rid: r.rid, runId: r.runId, state };
    count++;
  }
  return first ? { ...first, count } : undefined;
}

/** Derive every run that has no view yet (after a restart), so openIn says what fb.sh says, not
 *  "running" for a finished run whose record has no endedAt. */
export async function settle(ctx: RunCtx): Promise<void> {
  ctx.init();
  loadAll(ctx);
  await Promise.all([...ctx.records.keys()].filter((rid) => !ctx.views.has(rid)).map((rid) => ctx.refresh(rid).catch(() => undefined)));
}

/**
 * Every run, or with `project` that project's runs plus the runs that belong to none, newest first.
 * With `q` (docs/runs-history.md §Search): only the runs it finds, each with where a word matched.
 */
export async function listRuns(ctx: RunCtx, project?: string, q?: string): Promise<RunSummary[]> {
  ctx.init();
  if (loadAll(ctx)) for (const r of number([...ctx.records.values()])) ctx.save(r);
  // A finished run does not change: its cached view stands, with no fb.sh call.
  const out = await Promise.all(
    [...ctx.records.keys()].map((rid) => {
      const v = ctx.views.get(rid);
      if (v && FINISHED.has(v.state) && !ctx.lives.has(rid)) return v;
      return ctx.refresh(rid).catch(() => ctx.views.get(rid));
    }),
  );
  const query = parseQuery(q ?? '');
  const rows: RunSummary[] = [];
  for (const v of out) {
    if (!v || (project && v.project && v.project !== project) || !ctx.records.has(v.rid)) continue;
    const { steps: _s, items: _i, files: _f, lastEventAt: _l, lanes: _n, ...s } = v;
    if (isEmptyQuery(query)) {
      rows.push(s);
      continue;
    }
    const r = ctx.records.get(v.rid)!;
    const hit = matchRun(s, query, {
      ...(r.inputs ? { inputs: r.inputs } : {}),
      asked: r.items.map((i) => i.question),
      answers: r.items.flatMap((i) => (i.answered?.comment ? [i.answered.comment] : [])),
      transcript: () => ctx.store.lines(v.rid, 5000).map((l) => l.text),
    });
    if (hit) rows.push({ ...s, ...(hit.match ? { match: hit.match } : {}) });
  }
  return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.rid.localeCompare(a.rid));
}
