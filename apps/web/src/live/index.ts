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
    if (m.tab !== this.tab) return;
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

type Transport = (heard: (m: HostMsg) => void) => (m: TabMsg) => void;

/** 1: the SharedWorker. */
const viaWorker: Transport = (heard) => {
  const w = new SharedWorker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'flowbench-live' });
  w.port.onmessage = (ev: MessageEvent) => {
    const m = hostMsg(ev.data);
    if (m !== undefined) heard(m);
  };
  w.port.start();
  return (m) => {
    w.port.postMessage(m);
  };
};

/** 2: the leader tab, over a BroadcastChannel. */
const viaLeader =
  (locks: LockManager, onHost: () => void): Transport =>
  (heard) => {
    const ch = new BroadcastChannel(CHANNEL);
    let host: Host | undefined;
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
    void locks.request(HOST_LOCK, () => {
      host = new Host({ locks });
      // the other tabs ask again; this tab's own readers move to its own host
      ch.postMessage({ t: 'host' } satisfies HostMsg);
      onHost();
      return new Promise<never>(() => undefined);
    });
    return (m) => {
      if (host !== undefined) host.message(m, heard);
      else ch.postMessage(m);
    };
  };

/** 3: a host in this tab. */
const inTab: Transport = (heard) => {
  const host = new Host();
  return (m) => {
    host.message(m, heard);
  };
};

let client: TabClient | undefined;

/** The tab's subscription to the browser's one live stream. */
export function live(): Subscribe {
  client ??= start();
  return client.subscribe;
}

/** `live()`, started on its first subscription only (a client built at load opens nothing). */
export const onLive: Subscribe = (topic, after, on) => live()(topic, after, on);

function start(): TabClient {
  const tab = crypto.randomUUID();
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  // messages wait until the tab holds its lock, so a host never mistakes it for gone
  const ready = locks !== undefined ? holdTabLock(locks, tab) : Promise.resolve();
  let send: (m: TabMsg) => void = () => undefined;
  const c = new TabClient(tab, (m) => {
    void ready.then(() => {
      send(m);
    });
  });
  const heard = (m: HostMsg): void => {
    c.heard(m);
  };
  send = pick(locks, () => {
    c.again();
  })(heard);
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

function pick(locks: LockManager | undefined, onHost: () => void): Transport {
  const next: Transport = typeof BroadcastChannel !== 'undefined' && locks !== undefined ? viaLeader(locks, onHost) : inTab;
  if (typeof SharedWorker === 'undefined') return next;
  return (heard) => {
    try {
      return viaWorker(heard);
    } catch {
      // a SharedWorker the page may not start (a policy): the next way
      return next(heard);
    }
  };
}
