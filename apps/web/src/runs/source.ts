/**
 * Runs from the Gateway (docs/cutover-spec.md §1). The engine's log is the one truth of a run; the
 * page's shapes are a fold of it (@flowbench/run-view), kept here per run, in memory only. A run's
 * page follows its stream from the last event it holds; the list catches its live runs up from
 * theirs. Nothing is copied or stored in the browser.
 */
import { GatewayClient, type Fetch } from '@flowbench/gateway-client';
import { RunFold } from '@flowbench/run-view';
import type { EngineEvent, MyRun, Result, RunCommandType } from '@flowbench/contracts';
import type { RunSummary, RunView, TranscriptLine } from '@flowbench/schema';

/** The door the dev server serves (packages/stack, `gatewayDoor`). */
export const DOOR = '/__flowbench/gateway';
/** The newest runs the list holds: two pages of the Gateway's. */
export const LIST_PAGES = 2;
/** A page of events while catching a run up. */
const EVENT_PAGE = 1000;

/** What the source needs of the Gateway (the client, or a fake in tests). */
export type Gateway = Pick<GatewayClient, 'me' | 'runs' | 'events' | 'command' | 'start' | 'stream'>;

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
  busy?: Promise<void>;
}

const FINISHED = new Set(['done', 'failed', 'abandoned']);

export class RunsSource {
  private readonly held = new Map<string, Held>();
  private viewer: Promise<string | undefined> | undefined;

  constructor(private readonly gw: Gateway) {}

  /** Who reads: their own answers read "you". */
  private me(): Promise<string | undefined> {
    this.viewer ??= this.gw.me().then((r) => (r.ok ? r.value.person : undefined));
    return this.viewer;
  }

  private async hold(mine: MyRun): Promise<Held> {
    let h = this.held.get(mine.runId);
    if (!h) {
      const viewer = await this.me();
      h = { fold: new RunFold(viewer !== undefined ? { viewer } : {}), mine };
      this.held.set(mine.runId, h);
    } else h.mine = mine;
    return h;
  }

  /** Reads the run's events after what the fold holds, page by page, until the last. */
  private catchUp(h: Held): Promise<void> {
    h.busy ??= (async () => {
      try {
        for (;;) {
          const page = unwrap(await this.gw.events(h.mine.runId, h.fold.seq, EVENT_PAGE));
          for (const e of page.events) this.fold(h, e);
          if (page.events.length === 0 || h.fold.seq >= page.last) return;
        }
      } finally {
        h.busy = undefined;
      }
    })();
    return h.busy;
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
        .filter((m) => m.engine !== null && (project === undefined || m.project === project))
        .map(async (m) => {
          const h = await this.hold(m);
          // a finished run's summary does not change: read it once
          if (h.fold.seq === 0 || !FINISHED.has(h.fold.summary().state)) await this.catchUp(h);
          out.push(h.fold.summary());
        }),
    );
    return out;
  }

  /** One run's page, caught up. */
  async get(runId: string): Promise<{ run: RunView; lines: TranscriptLine[] }> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    await this.catchUp(h);
    return h.fold.view();
  }

  private async find(runId: string): Promise<Held> {
    const page = unwrap(await this.gw.runs(undefined, 100));
    const m = page.runs.find((r) => r.runId === runId);
    if (!m) throw new RunsError('This run is not one of yours, or it does not exist.', 'not_found');
    return this.hold(m);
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
    const it = this.gw.stream(runId, h.fold.seq, signal, onLink, (n) => new Promise((r) => setTimeout(r, Math.min(2000 * 2 ** (n - 1), 60000))));
    for (;;) {
      const next = await it.next();
      if (next.done === true) {
        if (!next.value.ok) throw new RunsError(next.value.error.message, next.value.error.code);
        return;
      }
      // events the fold already has (a catch-up raced the stream) are skipped, never applied twice
      if (next.value.seq <= h.fold.seq) continue;
      this.fold(h, next.value);
      changed(next.value);
    }
  }

  private fold(h: Held, e: EngineEvent): void {
    h.fold.apply(e);
    if (e.type === 'RunStarted') h.started = e;
  }

  /** Starts the run again from the start: the same version, place, bindings and inputs; the old one is linked. */
  async restart(runId: string): Promise<string> {
    const h = this.held.get(runId) ?? (await this.find(runId));
    if (!h.started) await this.catchUp(h);
    const s = h.started;
    if (!s) throw new RunsError('This run has not started yet, so it cannot start again.', 'refused');
    const a = unwrap(await this.gw.start(crypto.randomUUID(), { project: s.project, version: h.mine.version, place: s.place, bindings: s.bindings, inputs: s.inputs, params: s.params, secrets: s.secrets, restartOf: runId }));
    return a.runId;
  }

  /** One command to a run. */
  async command(runId: string, type: RunCommandType, body: Record<string, unknown>): Promise<void> {
    unwrap(await this.gw.command(runId, crypto.randomUUID(), type, body));
  }
}

let source: RunsSource | undefined;
/** The app's one source, through the dev server's door. */
export const runsSource = (f?: Fetch): RunsSource => (source ??= new RunsSource(new GatewayClient({ url: DOOR, client: 'web', ...(f ? { fetch: f } : {}) })));
