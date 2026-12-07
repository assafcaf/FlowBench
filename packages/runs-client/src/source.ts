/**
 * Runs from the Gateway (docs/cutover-spec.md §1). The engine's log is the one truth of a run; the
 * page's shapes are a fold of it (@flowbench/run-view), kept here per run, in memory only. A run's
 * page follows its stream from the last event it holds; the list catches its live runs up from
 * theirs. Nothing is copied or stored in the browser.
 */
import type { GatewayClient } from '@flowbench/gateway-client';
import { ReviewFold, RunFold, importedView, type RunReview } from '@flowbench/run-view';
import { isSkipped, type EngineEvent, type ImportedEvent, type MyRun, type Result, type RunCommandType, type RunDeleted, type RunFilesAnswer, type RunLine } from '@flowbench/contracts';
import type { RunSummary, RunView, TranscriptLine } from '@flowbench/schema/runs';

/** The newest runs the list holds: two pages of the Gateway's. */
export const LIST_PAGES = 2;
/** A page of events while catching a run up. */
const EVENT_PAGE = 1000;

/** What the source needs of the Gateway (the client, or a fake in tests). */
/** A run file's path as `files` takes it: relative to the run's files (`.work/runs/<run>/` in front and a trailing `/` dropped). */
export const runPath = (path: string): string => path.replace(/^\.work\/runs\/[^/]+\/?/, '').replace(/\/+$/, '');

export type Gateway = Pick<GatewayClient, 'me' | 'runs' | 'events' | 'importedEvents' | 'command' | 'start' | 'stream' | 'files' | 'deleteRun'>;

/** What an imported run answers to anything that would change it. */
export const READ_ONLY = 'This run was imported from the old app: it is a record, read only. Start a new run of its workflow instead.';

export class RunsError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

const unwrap = <T,>(r: Result<T>): T => {
  if (r.ok) return r.value;
  throw new RunsError(r.error.message, r.error.code);
};

type Started = Extract<EngineEvent, { type: 'RunStarted' }>;

interface Held {
  fold: RunFold;
  mine: MyRun;
  /** What the run is pinned to, for Restart. */
  started?: Started;
  /** One catch-up at a time per run. */
  busy?: Promise<void> | undefined;
  /** An imported run (GW12): its lines, and its page once whole; `RunFold` never sees it. */
  old?: { lines: ImportedEvent[]; page?: { run: RunView; lines: TranscriptLine[] } };
}

/** The run as the fold has it, plus where the engine keeps it on its disk, when the engine names that (ADR-0049). */
function withFolder<R extends { engineFolder?: string }>(r: R, m: MyRun): R {
  const folder = m.engine?.folder;
  return folder === undefined ? r : { ...r, engineFolder: folder };
}

/** The wait before the `n`th try (1, 2, …): 2 s, doubling, at most a minute. */
export const backoffMs = (n: number): number => Math.min(2000 * 2 ** (n - 1), 60_000);

/** Waits `backoffMs(n)`. */
export const backoff = (n: number): Promise<void> => new Promise<void>((r) => setTimeout(r, backoffMs(n)));

const FINISHED = new Set(['done', 'failed', 'cancelled', 'abandoned']);

/**
 * Whether another page follows one that brought the reader to `seq`: the log's last seq is past it,
 * or the page came full (an engine before engine-api/1.4 named only the page's own last event as
 * `last`, which read as "nothing more" after the first page of a long run).
 */
export const more = (page: { events: readonly unknown[]; last: number }, seq: number): boolean => page.events.length > 0 && (seq < page.last || page.events.length >= EVENT_PAGE);

/** The run's log holds events after `seq` (the list's summary names its last); unknown: assume so. */
const behind = (m: MyRun, seq: number): boolean => m.engine === null || m.engine.seq > seq;

export class RunsSource {
  private readonly held = new Map<string, Held>();
  /** Commands sent whose answer never came, by what they ask: their key, sent again with them. */
  private readonly unsettled = new Map<string, string>();
  private viewer: Promise<string | undefined> | undefined;

  /**
   * `wait`: how long to wait before the `n`th try to open a dropped stream again (the default
   * doubles from 2 s up to a minute).
   */
  constructor(
    private readonly gw: Gateway,
    private readonly wait: (n: number) => Promise<void> = backoff,
  ) {}

  /** Who reads: their own answers read "you". */
  private me(): Promise<string | undefined> {
    this.viewer ??= this.gw.me().then((r) => (r.ok ? r.value.person : undefined));
    return this.viewer;
  }

  private async hold(mine: MyRun): Promise<Held> {
    let h = this.held.get(mine.runId);
    if (!h) {
      const viewer = await this.me();
      h = { fold: new RunFold(viewer !== undefined ? { viewer } : {}), mine, ...(mine.imported === true ? { old: { lines: [] } } : {}) };
      this.held.set(mine.runId, h);
    } else h.mine = mine;
    return h;
  }

  /** Reads the run's events after what the fold holds, page by page, until the last. */
  private catchUp(h: Held): Promise<void> {
    h.busy ??= (async () => {
      try {
        if (h.old) {
          await this.catchUpOld(h.mine.runId, h.old);
          return;
        }
        for (;;) {
          const page = unwrap(await this.gw.events(h.mine.runId, h.fold.seq, EVENT_PAGE));
          // events the stream folded while this page was on its way are skipped, never applied twice
          for (const e of page.events) if (e.seq > h.fold.seq) this.fold(h, e);
          if (!more(page, h.fold.seq)) return;
        }
      } finally {
        h.busy = undefined;
      }
    })();
    return h.busy;
  }

  /** An imported run is read once, whole: it never changes. */
  private async catchUpOld(runId: string, old: NonNullable<Held['old']>): Promise<void> {
    if (old.page) return;
    for (;;) {
      const page = unwrap(await this.gw.importedEvents(runId, old.lines.length, EVENT_PAGE));
      old.lines.push(...page.events);
      if (!more(page, old.lines.length)) break;
    }
    old.page = importedView(old.lines);
  }

  /** The person's newest runs, each caught up; `project` keeps that project's. */
  async list(project?: string): Promise<RunSummary[]> {
    const mine: MyRun[] = [];
    let before: string | undefined;
    for (let i = 0; i < LIST_PAGES; i++) {
      const page = unwrap(await this.gw.runs(before));
      mine.push(...page.runs);
      if (page.next === undefined) break;
      before = page.next;
    }
    const out: RunSummary[] = [];
    await Promise.all(
      mine
        // an imported run that named no project shows in every project's list (with the runs from before projects)
        .filter((m) => m.engine !== null && (project === undefined || m.project === project || (m.imported === true && m.project === undefined)))
        .map(async (m) => {
          const h = await this.hold(m);
          if (h.old) {
            await this.catchUp(h);
            if (h.old.page) out.push(h.old.page.run);
            return;
          }
          // only a run whose log grew past what the fold holds is read again (the list names each
          // run's last event); a finished run's summary does not change: read it once
          if (h.fold.seq === 0 || (!FINISHED.has(h.fold.summary().state) && behind(m, h.fold.seq))) await this.catchUp(h);
          out.push(withFolder(h.fold.summary(), m));
        }),
    );
    for (const r of out) {
      const as = this.continuedAs(r.runId);
      if (as !== undefined) r.continuedAs = as;
    }
    return out;
  }

  /** The run held here that continues `runId` on a newer version (its start names it), if any. */
  private continuedAs(runId: string): string | undefined {
    for (const [id, h] of this.held) if (h.started?.continues?.run === runId) return id;
    return undefined;
  }

  /** One run's page, caught up. */
  async get(runId: string): Promise<{ run: RunView; lines: TranscriptLine[] }> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    await this.catchUp(h);
    if (h.old?.page) return h.old.page;
    const v = h.fold.view();
    const as = this.continuedAs(runId);
    const run = withFolder(v.run, h.mine);
    return { ...v, run: as === undefined ? run : { ...run, continuedAs: as } };
  }

  private async find(runId: string): Promise<Held> {
    const page = unwrap(await this.gw.runs(undefined, 100));
    const m = page.runs.find((r) => r.runId === runId);
    if (!m) throw new RunsError('This run is not one of yours, or it does not exist.', 'not_found');
    return this.hold(m);
  }

  /**
   * A look back at a run (docs/run-view-spec.md §Review): its whole log read again from the start
   * into a review of its own, so the page's fold is left as it is. Nothing is kept. An imported
   * run has no engine log to hold it to.
   */
  async review(runId: string): Promise<RunReview> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    if (h.old) throw new RunsError('This run was imported from the old app: it has no engine log to review.', 'refused');
    const f = new ReviewFold();
    for (;;) {
      const page = unwrap(await this.gw.events(runId, f.seq, EVENT_PAGE));
      for (const e of page.events) f.apply(e);
      if (!more(page, f.seq)) return f.review();
    }
  }

  /**
   * What a run held here shows now, from its fold, with nothing read: its row (as `list` gives it)
   * and its page (as `get` gives it). Everything that shows a run draws from this one place, so the
   * row, the Inbox and the run page change together.
   */
  now(runId: string): { summary: RunSummary; run: RunView; lines: TranscriptLine[] } | undefined {
    const h = this.held.get(runId);
    if (h === undefined) return undefined;
    if (h.old) return h.old.page ? { summary: h.old.page.run, ...h.old.page } : undefined;
    // a run held but not read yet has nothing to show
    if (h.fold.seq === 0) return undefined;
    const as = this.continuedAs(runId);
    const summary = h.fold.summary();
    const v = h.fold.view();
    return as === undefined ? { summary, ...v } : { summary: { ...summary, continuedAs: as }, run: { ...v.run, continuedAs: as }, lines: v.lines };
  }

  /** The fold that holds a run (after `get`). */
  foldOf(runId: string): RunFold | undefined {
    return this.held.get(runId)?.fold;
  }

  /**
   * Follows one run's stream from the last event the fold holds, folding each as it comes, until
   * `signal` ends it. `changed` hears each event; `onLink` each change of the link.
   */
  async follow(runId: string, signal: AbortSignal, changed: (e: EngineEvent) => void, onLink: (s: 'open' | 'lost') => void): Promise<void> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    // an imported run never changes: there is nothing to follow
    if (h.old) return;
    // nor does a finished one, once caught up (its engine no longer holds it, so a stream would only be refused)
    if (h.fold.seq > 0 && FINISHED.has(h.fold.summary().state)) {
      await this.catchUp(h);
      return;
    }
    const it = this.gw.stream(runId, h.fold.seq, signal, onLink, this.wait);
    for (;;) {
      const next = await it.next();
      if (next.done === true) {
        if (!next.value.ok) throw new RunsError(next.value.error.message, next.value.error.code);
        return;
      }
      // events the fold already has (a catch-up raced the stream) are skipped, never applied twice
      if (next.value.seq <= h.fold.seq) continue;
      this.fold(h, next.value);
      // a line of a type a newer engine added keeps the fold's place and changes nothing to show
      if (!isSkipped(next.value)) changed(next.value);
    }
  }

  private fold(h: Held, e: RunLine): void {
    h.fold.apply(e);
    if (!isSkipped(e) && e.type === 'RunStarted') h.started = e;
  }

  /** Starts the run again from the start: the same version, place, bindings and inputs; the old one is linked. */
  async restart(runId: string): Promise<string> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    if (h.old) throw new RunsError(READ_ONLY, 'refused');
    if (!h.started) await this.catchUp(h);
    const s = h.started;
    if (!s) throw new RunsError('This run has not started yet, so it cannot start again.', 'refused');
    const version = h.mine.version ?? s.version;
    if (version === undefined) throw new RunsError('This run names no saved version, so it cannot start again.', 'refused');
    const a = unwrap(await this.gw.start(crypto.randomUUID(), { project: s.project, version, workflow: s.workflow, place: s.place, bindings: s.bindings, inputs: s.inputs, params: s.params, secrets: s.secrets, restartOf: runId }));
    return a.runId;
  }

  /** One command to a run. */
  async command(runId: string, type: RunCommandType, body: Record<string, unknown>): Promise<void> {
    await this.commandAt(runId, type, body);
  }

  /** One command to a run; answers the seq the run's log reached with it. */
  async commandAt(runId: string, type: RunCommandType, body: Record<string, unknown>): Promise<number> {
    // a command whose answer never came (a deadline, a server that went away) may have landed: the
    // same command sent again carries the same key, so the engine answers it once (QA P15-3)
    const same = JSON.stringify([runId, type, body]);
    const key = this.unsettled.get(same) ?? crypto.randomUUID();
    this.unsettled.set(same, key);
    const r = await this.gw.command(runId, key, type, body);
    if (r.ok || r.error.code !== 'unavailable') this.unsettled.delete(same);
    return unwrap(r).seq;
  }

  /**
   * Brings the fold up to `seq` over the run's stream, one event at a time as for a live run, then
   * stops: a person's act on a finished run (a commit of its work) is drawn from its own event, never
   * from a second read of the page. An engine that no longer holds the run refuses the stream: the
   * events are then read from the log instead.
   */
  async followTo(runId: string, seq: number, changed: () => void): Promise<void> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    if (h.old || h.fold.seq >= seq) return;
    const stop = new AbortController();
    // one try: a link that drops, or an engine that refuses it, sends the read to the log
    const once = (): Promise<void> => Promise.reject(new Error('the stream is not served now'));
    try {
      const it = this.gw.stream(runId, h.fold.seq, stop.signal, () => undefined, once);
      while (h.fold.seq < seq) {
        const next = await it.next();
        if (next.done === true) break;
        if (next.value.seq <= h.fold.seq) continue;
        this.fold(h, next.value);
        if (!isSkipped(next.value)) changed();
      }
    } catch {
      // read from the log below
    } finally {
      stop.abort();
    }
    if (h.fold.seq < seq) {
      await this.catchUp(h);
      changed();
    }
  }

  /** The fold of a run, caught up when nothing is held yet. */
  private async held_(runId: string): Promise<RunFold> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    if (h.old) throw new RunsError(READ_ONLY, 'refused');
    if (h.fold.seq === 0) await this.catchUp(h);
    return h.fold;
  }

  /** A file of the run's own (as text), or a folder's entries; `path` is relative to the run's files. */
  async files(runId: string, path = '', after?: string): Promise<RunFilesAnswer> {
    return unwrap(await this.gw.files(runId, path, after));
  }

  /** Deletes a run that ended (a run still going is refused: abandon it first); it leaves the list. */
  async delete(runId: string, branches: boolean): Promise<RunDeleted> {
    const r = unwrap(await this.gw.deleteRun(runId, branches));
    this.held.delete(runId);
    return r;
  }

  /** The person's answer to an item, as the engine command its kind takes (gate, question, permission, halt). */
  async answer(runId: string, item: string, answer: string, comment?: string, author?: { name: string; email: string }): Promise<void> {
    const c = (await this.held_(runId)).commandFor(item, answer, comment, author);
    if (!c) throw new RunsError('That question is no longer open, or that answer is not one it takes. Look again.', 'conflict');
    await this.command(runId, c.type, c.body);
  }

  /** Words for a working agent: the lane's, else the first that works now. The engine takes them only while it works. */
  async message(runId: string, text: string, lane?: string): Promise<void> {
    const fold = await this.held_(runId);
    const inst = (lane !== undefined ? fold.instOfLane(lane) : undefined) ?? fold.working()[0];
    if (inst === undefined) throw new RunsError('No agent is working now, so there is no one to tell.', 'conflict');
    await this.command(runId, 'message', { inst, text });
  }
}
