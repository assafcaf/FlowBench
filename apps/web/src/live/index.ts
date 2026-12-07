/**
 * The browser's one live stream (ADR-0050), as a tab uses it: `live()` is the `Subscribe` every
 * view reads its topics through (a run, a talk, the Assistant, the Run dialog's launch progress).
 * This module is the only one in the web app that may reach a stream; the lint rule
 * `no-restricted-*` in eslint.config.js refuses `EventSource`, `SharedWorker`, `BroadcastChannel`
 * and `text/event-stream` everywhere else in `apps/web/src`.
 *
 * Where the stream lives, best first:
 * 1. A SharedWorker (`worker.ts`): one per browser, whatever the number of tabs.
 * 2. Without one: the tabs elect a leader with the Web Locks API (`HOST_LOCK`); it holds the
 *    stream and relays over a BroadcastChannel. When the leader goes, the next tab takes the lock,
 *    says so, and every tab asks again for what it reads, from where each reader is.
 * 3. Without either: the tab holds a stream of its own (one per tab, never one per view).
 *
 * A way counts only once its host answers the tab's `hello` within `HELLO_MS`. A worker whose script
 * fails to load, that throws, or that stays silent is not there: the tab moves to the next way and
 * asks again for every reader from where it is. `liveState()` names the way in use, for the debug
 * line and Settings.
 */
import type { Subscribe, TopicFrame } from '@flowbench/gateway-client';
import { Host } from './host';
import { CHANNEL, HOST_LOCK, hostMsg, tabLock, tabMsg, type HostMsg, type TabMsg } from './protocol';

interface Reader {
  topic: string;
  /** The last seq it got: where it starts again when a new host takes over. */
  last: number;
  on: (f: TopicFrame) => void;
}

/** One tab's readers, and what it says to the host. */
export class TabClient {
  private readonly readers = new Map<string, Reader>();
  private n = 0;

  constructor(
    readonly tab: string,
    private readonly send: (m: TabMsg) => void,
  ) {}

  readonly subscribe: Subscribe = (topic, after, on) => {
    const id = String((this.n += 1));
    this.readers.set(id, { topic, last: after, on });
    this.send({ t: 'add', tab: this.tab, id, topic, after });
    return () => {
      if (this.readers.delete(id)) this.send({ t: 'remove', tab: this.tab, id });
    };
  };

  /** How many readers this tab has. */
  count(): number {
    return this.readers.size;
  }

  /** What the host said. */
  heard(m: HostMsg): void {
    if (m.t === 'host') {
      this.again();
      return;
    }
    if (m.t === 'hi' || m.tab !== this.tab) return;
    const r = this.readers.get(m.id);
    if (r === undefined) return;
    if (m.f.kind === 'event') r.last = m.f.seq;
    if (m.f.kind === 'ended') this.readers.delete(m.id);
    r.on(m.f);
  }

  /** Ask the host again for every reader, each from where it is (a new host, or the page came back). */
  again(): void {
    for (const [id, r] of this.readers) this.send({ t: 'add', tab: this.tab, id, topic: r.topic, after: r.last });
  }

  /** The page goes away. */
  bye(): void {
    this.send({ t: 'bye', tab: this.tab });
  }

  /** Is the host there? */
  hello(): void {
    this.send({ t: 'hello', tab: this.tab });
  }
}

/** Holds the tab's lock while the page lives, so the host can tell when it is gone. */
function holdTabLock(locks: LockManager, tab: string): Promise<void> {
  return new Promise<void>((held) => {
    void locks.request(tabLock(tab), () => {
      held();
      return new Promise<never>(() => undefined);
    });
  });
}

/** GA18: how long a way to the host has to answer the tab's `hello` before the tab takes the next one. */
export const HELLO_MS = 2_000;


/** The way a tab reaches the browser's live stream. */
export type LivePath = 'shared' | 'leader' | 'direct';

/** Which way the tab uses now, and why it left the ones before. */
export interface LiveState {
  path: LivePath | 'starting';
  /** Why each way before it was left, in order. */
  skipped: string[];
}

/** An open way: `send` to its host, `close` when the tab leaves it. */
interface Opened {
  send: (m: TabMsg) => void;
  close: () => void;
}

/** A way to the host. `failed` may be called once, at any time: the way is gone. */
interface Way {
  path: LivePath;
  open: (heard: (m: HostMsg) => void, failed: (why: string) => void) => Opened;
}

/** What the tab's browser offers, passed in so a test can stand in for it. */
export interface LiveEnv {
  tab: string;
  /** Starts the browser's live worker, where the browser has shared workers. */
  worker?: (() => SharedWorker) | undefined;
  BroadcastChannel?: (new (name: string) => BroadcastChannel) | undefined;
  locks?: LockManager | undefined;
  /** The host of the leader or direct way (a test's own Gateway). */
  host: (locks?: LockManager) => Host;
  /** How long a way has to answer the tab's `hello` (HELLO_MS in the app). */
  helloMs: number;
  setTimeout: (f: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
  /** The way changed. */
  onState?: (s: LiveState) => void;
}

const why = (e: unknown): string => (e instanceof Error ? e.message : typeof e === 'string' ? e : 'it failed');

/**
 * The browser's live worker. Written as `new SharedWorker(new URL(…, import.meta.url))` and nothing
 * else: that is the form the bundler finds and builds into its own chunk (any other form ships the
 * source as an asset, and the worker cannot start).
 */
const startWorker = (): SharedWorker => new SharedWorker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'flowbench-live' });

/** 1: the SharedWorker. Its script failing to load fires `error` on it. */
const viaWorker = (start: () => SharedWorker): Way => ({
  path: 'shared',
  open: (heard, failed) => {
    const w = start();
    w.onerror = (e: Event) => {
      // a script that fails to load gives an Event; one that fails while running, an ErrorEvent
      const said = (e as { message?: unknown }).message;
      failed(`the shared worker failed${typeof said === 'string' && said !== '' ? `: ${said}` : ' to load'}`);
    };
    w.port.onmessage = (ev: MessageEvent) => {
      const m = hostMsg(ev.data);
      if (m !== undefined) heard(m);
    };
    w.port.start();
    return {
      send: (m) => {
        w.port.postMessage(m);
      },
      // a worker the tab gave up on keeps nothing of the tab's: its port closed, nothing listening (QA P15-3)
      close: () => {
        w.onerror = null;
        w.port.onmessage = null;
        w.port.close();
      },
    };
  },
});

/** 2: the leader tab, over a BroadcastChannel. */
const viaLeader = (Channel: NonNullable<LiveEnv['BroadcastChannel']>, locks: LockManager, env: LiveEnv, onHost: () => void): Way => ({
  path: 'leader',
  open: (heard, failed) => {
    const ch = new Channel(CHANNEL);
    let host: Host | undefined;
    let closed = false;
    ch.onmessage = (ev: MessageEvent) => {
      if (host !== undefined) {
        const m = tabMsg(ev.data);
        const h = host;
        if (m !== undefined) h.message(m, (a) => ch.postMessage(a));
        return;
      }
      const m = hostMsg(ev.data);
      if (m !== undefined) heard(m);
    };
    locks
      .request(HOST_LOCK, () => {
        if (closed) return undefined;
        host = env.host(locks);
        // the other tabs ask again; this tab's own readers move to its own host
        ch.postMessage({ t: 'host' } satisfies HostMsg);
        onHost();
        return new Promise<never>(() => undefined);
      })
      .catch((e: unknown) => {
        failed(`the leader lock failed: ${why(e)}`);
      });
    return {
      send: (m) => {
        if (host !== undefined) host.message(m, heard);
        else ch.postMessage(m);
      },
      close: () => {
        closed = true;
        ch.onmessage = null;
        ch.close();
        host?.close();
      },
    };
  },
});

/** 3: a host in this tab: it cannot fail, so it is the last way. */
const direct = (env: LiveEnv): Way => ({
  path: 'direct',
  open: (heard) => {
    const host = env.host();
    return {
      send: (m) => {
        host.message(m, heard);
      },
      close: () => {
        host.close();
      },
    };
  },
});

/** The ways this browser offers, best first; one it lacks says why. */
function waysOf(env: LiveEnv, onHost: () => void): Array<Way | string> {
  return [
    env.worker !== undefined ? viaWorker(env.worker) : 'this browser has no shared workers',
    env.BroadcastChannel !== undefined && env.locks !== undefined ? viaLeader(env.BroadcastChannel, env.locks, env, onHost) : 'this browser has no Web Locks or BroadcastChannel',
    direct(env),
  ];
}

/**
 * The tab's client, on the first way whose host answers. A way that fails, at once or later, or
 * that does not answer `hello` within `HELLO_MS`, is left for the next, and every reader is asked
 * for again from where it is: the page keeps updating whatever the browser does with the worker.
 */
export function connect(env: LiveEnv, ready: Promise<void> = Promise.resolve()): TabClient {
  let current: Opened | undefined;
  const c = new TabClient(env.tab, (m) => {
    void ready.then(() => {
      current?.send(m);
    });
  });
  // this tab became the leader: its own host answers the hello the channel carried to nobody
  const ways = waysOf(env, () => {
    c.hello();
    c.again();
  });
  const state: LiveState = { path: 'starting', skipped: [] };
  let i = -1;
  const next = (): void => {
    i += 1;
    const way = ways[i];
    if (way === undefined) return;
    if (typeof way === 'string') {
      state.skipped = [...state.skipped, way];
      next();
      return;
    }
    const mine = i;
    let timer: unknown;
    let answered = false;
    const failed = (reason: string): void => {
      if (mine !== i) return;
      env.clearTimeout(timer);
      current?.close();
      current = undefined;
      state.skipped = [...state.skipped, reason];
      next();
      // what the readers asked of the way that failed, they ask of the next
      c.again();
    };
    const heard = (m: HostMsg): void => {
      if (mine !== i) return;
      if (m.t === 'hi' && m.tab === env.tab && !answered) {
        answered = true;
        env.clearTimeout(timer);
        state.path = way.path;
        env.onState?.({ ...state });
      }
      // a new leader: it is the one to answer now
      if (m.t === 'host' && !answered) c.hello();
      c.heard(m);
    };
    let opened: Opened;
    try {
      opened = way.open(heard, failed);
    } catch (e) {
      // a way the page may not start (a policy): the next one
      state.skipped = [...state.skipped, `the ${way.path} way could not start: ${why(e)}`];
      next();
      return;
    }
    // a way that failed while it opened has already handed over to the next
    if (mine !== i) {
      opened.close();
      return;
    }
    current = opened;
    const wait = env.helloMs;
    if (way.path !== 'direct') {
      timer = env.setTimeout(() => {
        if (!answered) failed(`the ${way.path === 'shared' ? 'shared worker' : 'leader tab'} did not answer within ${String(wait / 1000)} s`);
      }, wait);
    }
    c.hello();
  };
  next();
  return c;
}

let client: TabClient | undefined;
let state: LiveState = { path: 'starting', skipped: [] };
const watchers = new Set<(s: LiveState) => void>();

/** The way this tab reaches the live stream now (`starting` until the first subscription). */
export function liveState(): LiveState {
  return state;
}

/** Calls `f` whenever the way changes; returns the call that stops it. */
export function watchLive(f: (s: LiveState) => void): () => void {
  watchers.add(f);
  return () => {
    watchers.delete(f);
  };
}

/** The tab's subscription to the browser's one live stream. */
export function live(): Subscribe {
  client ??= start();
  return client.subscribe;
}

/** `live()`, started on its first subscription only (a client built at load opens nothing). */
export const onLive: Subscribe = (topic, after, on) => live()(topic, after, on);

/**
 * The hello deadline the tab starts with, read once here: `HELLO_MS`, unless the page set
 * `FLOWBENCH_LIVE_HELLO_MS` on its global before the app started. That global is only how a UI
 * test passes this parameter (a deadline far past a runner's jitter, so only a worker's own
 * `error` can move the tab on); nothing else reads it.
 */
function helloAtStart(): number {
  const set = (globalThis as { FLOWBENCH_LIVE_HELLO_MS?: unknown }).FLOWBENCH_LIVE_HELLO_MS;
  return typeof set === 'number' && set > 0 ? set : HELLO_MS;
}

function start(): TabClient {
  const tab = crypto.randomUUID();
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  // messages wait until the tab holds its lock, so a host never mistakes it for gone
  const ready = locks !== undefined ? holdTabLock(locks, tab) : Promise.resolve();
  const c = connect(
    {
      tab,
      worker: typeof SharedWorker !== 'undefined' ? startWorker : undefined,
      BroadcastChannel: typeof BroadcastChannel !== 'undefined' ? BroadcastChannel : undefined,
      locks,
      host: (l) => new Host(l !== undefined ? { locks: l } : {}),
      helloMs: helloAtStart(),
      setTimeout: (f, ms) => setTimeout(f, ms),
      clearTimeout: (t) => {
        clearTimeout(t as ReturnType<typeof setTimeout>);
      },
      onState: (s) => {
        state = s;
        // the one line that says which way this tab's live updates come (P6-2: a silent way must show)
        console.info(`[flowbench live] ${s.path}${s.skipped.length > 0 ? ` (${s.skipped.join('; ')})` : ''}`);
        for (const f of watchers) f(s);
      },
    },
    ready,
  );
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => {
      c.bye();
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) c.again();
    });
  }
  return c;
}
