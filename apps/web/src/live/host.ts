/**
 * The browser's live host (ADR-0050): the one place that opens the live stream. It runs once per
 * browser, in the SharedWorker (`worker.ts`), or in the leader tab where there is no SharedWorker
 * (`leader.ts`). Tabs connect to it and ask for topics by reader; it shares one `LiveLink` between
 * them through a `LiveShare`, so every reader gets the events after its own position.
 *
 * A tab that goes away without saying so (closed, crashed) is noticed through its lock: the tab
 * holds `tabLock(tab)` while it lives, and the host's request for it is granted only when the tab
 * is gone. Its readers go with it.
 */
import { LiveLink, LiveShare } from '@flowbench/gateway-client';
import { tabLock, type HostMsg, type TabMsg } from './protocol';

/** The door the web app reaches the Gateway through (packages/stack, `gatewayDoor`). */
export const DOOR = '/__flowbench/gateway';

/** The wait before the `n`th try to open the stream, or a topic, again: 0.5 s, doubling, at most 30 s. */
export const backoffMs = (n: number): number => Math.min(30_000, 500 * 2 ** (n - 1));

export interface HostOptions {
  /** Where the Gateway answers (the door). */
  url?: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  wait?: (attempt: number) => Promise<void>;
  /** The browser's lock manager, to learn that a tab is gone; none where the browser has none. */
  locks?: Pick<LockManager, 'request'> | undefined;
}

export class Host {
  private readonly share: LiveShare;
  private readonly tabs = new Map<string, { post: (m: HostMsg) => void; readers: Set<string> }>();
  private readonly stop = new AbortController();

  constructor(private readonly o: HostOptions = {}) {
    const link = new LiveLink(
      {
        url: o.url ?? DOOR,
        client: 'web',
        ...(o.fetch !== undefined ? { fetch: o.fetch } : {}),
        wait: o.wait ?? ((n) => new Promise<void>((r) => setTimeout(r, backoffMs(n)))),
      },
      (f) => {
        this.share.frame(f);
      },
    );
    this.share = new LiveShare(link);
    void link.run(this.stop.signal);
  }

  /** How many readers the host serves (of `tab`, when named). */
  readers(tab?: string): number {
    if (tab !== undefined) return this.tabs.get(tab)?.readers.size ?? 0;
    return this.share.count();
  }

  /** A tab's message. `post` answers that tab; the first message of a tab connects it. */
  message(m: TabMsg, post: (m: HostMsg) => void): void {
    if (m.t === 'bye') {
      this.gone(m.tab);
      return;
    }
    const tab = this.connect(m.tab, post);
    if (m.t === 'hello') {
      post({ t: 'hi', tab: m.tab });
      return;
    }
    const key = `${m.tab}/${m.id}`;
    if (m.t === 'remove') {
      tab.readers.delete(m.id);
      this.share.remove(key);
      return;
    }
    tab.readers.add(m.id);
    this.share.add(key, m.topic, m.after, (f) => {
      if (f.kind === 'ended') tab.readers.delete(m.id);
      tab.post({ t: 'frame', tab: m.tab, id: m.id, f });
    });
  }

  /** Ends the host's stream (the leader tab hands over, or a test ends). */
  close(): void {
    this.stop.abort();
    for (const tab of [...this.tabs.keys()]) this.gone(tab);
  }

  private connect(tab: string, post: (m: HostMsg) => void): { post: (m: HostMsg) => void; readers: Set<string> } {
    const known = this.tabs.get(tab);
    if (known !== undefined) {
      known.post = post;
      return known;
    }
    const t = { post, readers: new Set<string>() };
    this.tabs.set(tab, t);
    // granted only once the tab no longer holds it: the tab is gone
    void this.o.locks?.request(tabLock(tab), () => {
      if (this.tabs.get(tab) === t) this.gone(tab);
    });
    return t;
  }

  private gone(tab: string): void {
    const t = this.tabs.get(tab);
    if (t === undefined) return;
    this.tabs.delete(tab);
    for (const id of t.readers) this.share.remove(`${tab}/${id}`);
  }
}
