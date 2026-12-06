/**
 * The client of the live stream (gateway/1.5, ADR-0050): one stream per browser, split by topic.
 *
 * - `LiveLink` holds the one connection: it opens `GET /v1/live`, subscribes to the topics it is
 *   asked for, checks that each topic's events come one after another from where it subscribed,
 *   and when the link breaks it opens a new one and subscribes to every topic again from the last
 *   seq it holds. A topic its source ended retryably is subscribed again the same way.
 * - `LiveShare` lets many readers (the browser's tabs, each page's views) share that link. Each
 *   reader has its own position: it gets every event after it once, in order. A reader that starts
 *   behind the topic makes the link start the topic again from its position; readers ahead skip
 *   what they have.
 * - `liveFrames` turns one subscription into an async iterator, which `GatewayClient.stream` and
 *   `AssistantClient.stream` read when they are given a `live` subscription.
 *
 * Nothing here decides anything about a run or a conversation: it carries frames and proves them.
 */
import { CLIENT_HEADER, CONTRACT_HEADER, GATEWAY_CONTRACT, LIVE_EVENTS, LIVE_PATH, LiveFrame, LiveHello, LiveTopics, ServiceErrorSchema, SseParser, isSkipped, readAnswer, readEvent, type LiveChange, type ServiceError } from '@flowbench/contracts';
import type { Fetch } from './client.js';

/** What a reader of one topic hears. */
export type TopicFrame =
  /** A stored event of the topic, the one after the reader's last. */
  | { kind: 'event'; seq: number; event: unknown }
  /** Something the source does not keep (an Assistant's words, a launch step). */
  | { kind: 'live'; event: unknown }
  /** The topic flows (`open`), or its link is down and being opened again (`lost`). */
  | { kind: 'link'; state: 'open' | 'lost' }
  /** The topic is over: refused or gone. The reader is removed. */
  | { kind: 'ended'; error: ServiceError };

/** Subscribes `on` to `topic` from `after`; the answer unsubscribes. */
export type Subscribe = (topic: string, after: number, on: (f: TopicFrame) => void) => () => void;

/** What the link tells its share: a topic's frame, or the state of the whole link. */
export type LinkFrame = LiveFrame | { kind: 'link'; state: 'open' | 'lost' };

export interface LinkOptions {
  /** Where the Gateway answers, as `ClientOptions.url`. */
  url: string;
  client: string;
  session?: () => string | undefined;
  fetch?: Fetch;
  /** The wait before the `n`th try (1, 2, …) to open the link, or a topic, again. */
  wait: (attempt: number) => Promise<void>;
}

interface Wanted {
  /** The seq the topic is subscribed from, then the last seq it delivered. */
  last: number;
  /** Its `subscribed` frame has come: events are checked against `last`. */
  flowing: boolean;
  /** Tries to subscribe again in a row, for the backoff. */
  attempts: number;
  /** A try is waiting its turn. */
  retrying: boolean;
}

export class LiveLink {
  private readonly topics = new Map<string, Wanted>();
  private stream: string | undefined;
  private readonly fetchFn: Fetch;
  private pending: { subscribe: Map<string, number>; unsubscribe: Set<string> } | undefined;

  constructor(
    private readonly o: LinkOptions,
    private readonly on: (f: LinkFrame) => void,
  ) {
    this.fetchFn = o.fetch ?? ((url, init) => fetch(url, init));
  }

  /** The topics the link carries now. */
  carried(): string[] {
    return [...this.topics.keys()];
  }

  /** Carry `topic` from `after`: a topic it carries from later on starts again from `after`. */
  want(topic: string, after: number): void {
    const t = this.topics.get(topic);
    if (t !== undefined && after >= t.last) return;
    this.topics.set(topic, { last: after, flowing: false, attempts: t?.attempts ?? 0, retrying: false });
    this.change(topic, after);
  }

  /** Stop carrying `topic`. */
  drop(topic: string): void {
    if (!this.topics.delete(topic)) return;
    if (this.stream === undefined) return;
    this.pending ??= this.flushSoon();
    this.pending.subscribe.delete(topic);
    this.pending.unsubscribe.add(topic);
  }

  /**
   * Holds the link until `signal` ends it: opens the stream, and opens it again after every break,
   * waiting longer each time it fails in a row. Bounded by `signal` (R5): nothing else ends it.
   */
  async run(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    const stopped = (): boolean => signal.aborted;
    while (!stopped()) {
      const opened = await this.open(signal);
      if (opened) attempt = 0;
      this.stream = undefined;
      this.pending = undefined;
      for (const t of this.topics.values()) t.flowing = false;
      if (stopped()) return;
      this.on({ kind: 'link', state: 'lost' });
      await this.o.wait(++attempt);
    }
  }

  /** One connection, read until it ends; true when it was open (its hello came). */
  private async open(signal: AbortSignal): Promise<boolean> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.o.url}${LIVE_PATH}`, { method: 'GET', headers: { ...this.headers(), accept: 'text/event-stream' }, signal });
    } catch {
      return false;
    }
    if (!res.ok || res.body === null) {
      await res.body?.cancel().catch(() => undefined);
      return false;
    }
    const parser = new SseParser();
    const text = new TextDecoder();
    const reader = res.body.getReader();
    let hello = false;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const bytes: unknown = chunk.value;
        if (!(bytes instanceof Uint8Array)) break;
        for (const ev of parser.push(text.decode(bytes, { stream: true }))) {
          let json: unknown;
          try {
            json = JSON.parse(ev.data);
          } catch {
            return hello; // a broken stream: open a new one
          }
          if (ev.type === LIVE_EVENTS.hello) {
            const h = readAnswer(LiveHello, json);
            if (!h.ok) return hello;
            hello = true;
            this.stream = h.value.stream;
            this.on({ kind: 'link', state: 'open' });
            this.resubscribeAll();
            continue;
          }
          if (ev.type !== LIVE_EVENTS.frame) continue;
          // ADR-0055: a kind of frame a newer Gateway added is left out; a known one is read tolerantly
          const f = readEvent(LiveFrame, json);
          if (!f.ok) return hello;
          if (!isSkipped(f.value)) this.frame(f.value);
        }
      }
    } catch {
      // the link broke, or `signal` ended it
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return hello;
  }

  private frame(f: LiveFrame): void {
    const t = this.topics.get(f.topic);
    // a topic dropped since: its last frames are not anyone's
    if (t === undefined) return;
    switch (f.kind) {
      case 'subscribed':
        // frames before this one came from an older subscription; from here on they follow `after`
        if (f.after !== t.last) return;
        t.flowing = true;
        this.on(f);
        return;
      case 'event':
        if (!t.flowing) return;
        if (f.seq !== t.last + 1) {
          // a gap or a repeat: the topic is not to be trusted from here; start it again from what it holds
          t.flowing = false;
          this.retry(f.topic, t);
          return;
        }
        t.last = f.seq;
        t.attempts = 0;
        this.on(f);
        return;
      case 'live':
        if (t.flowing) this.on(f);
        return;
      case 'ended':
        t.flowing = false;
        if (f.error.retryable) {
          this.on({ kind: 'ended', topic: f.topic, error: f.error });
          this.retry(f.topic, t);
          return;
        }
        this.topics.delete(f.topic);
        this.on(f);
        return;
    }
  }

  /** Subscribe to the topic again from what it holds, after the backoff. */
  private retry(topic: string, t: Wanted): void {
    if (t.retrying) return;
    t.retrying = true;
    void this.o.wait(++t.attempts).then(() => {
      t.retrying = false;
      if (this.topics.get(topic) !== t) return;
      this.change(topic, t.last);
    });
  }

  private resubscribeAll(): void {
    for (const [topic, t] of this.topics) this.change(topic, t.last);
  }

  private change(topic: string, after: number): void {
    if (this.stream === undefined) return; // the hello subscribes to every topic
    this.pending ??= this.flushSoon();
    this.pending.unsubscribe.delete(topic);
    this.pending.subscribe.set(topic, after);
  }

  /** Changes made in one turn go in one request. */
  private flushSoon(): { subscribe: Map<string, number>; unsubscribe: Set<string> } {
    const p = { subscribe: new Map<string, number>(), unsubscribe: new Set<string>() };
    queueMicrotask(() => {
      if (this.pending !== p) return;
      this.pending = undefined;
      void this.send(p);
    });
    return p;
  }

  private async send(p: { subscribe: Map<string, number>; unsubscribe: Set<string> }): Promise<void> {
    const stream = this.stream;
    if (stream === undefined) return;
    const body: LiveChange = { subscribe: [...p.subscribe].map(([topic, after]) => ({ topic, after })), unsubscribe: [...p.unsubscribe] };
    if (body.subscribe.length === 0 && body.unsubscribe.length === 0) return;
    let res: Response;
    try {
      res = await this.fetchFn(`${this.o.url}${LIVE_PATH}/${encodeURIComponent(stream)}`, { method: 'POST', headers: { ...this.headers(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      return; // the link is down: its reopening subscribes to every topic again
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    if (res.ok) {
      if (!readAnswer(LiveTopics, json).ok) this.refuse(body, { code: 'unavailable', message: `The Gateway at ${this.o.url} answered a live change outside ${GATEWAY_CONTRACT}.`, retryable: true });
      return;
    }
    const e = readAnswer(ServiceErrorSchema, json);
    const error: ServiceError = e.ok ? serviceError(e.value) : { code: 'unavailable', message: `The Gateway answered a live change with HTTP ${String(res.status)}.`, retryable: true };
    // the stream ended under it: the new one subscribes to every topic again
    if (error.code === 'not_found') return;
    this.refuse(body, error);
  }

  /** A change the Gateway refused: its topics end with the refusal, or try again when it may pass later. */
  private refuse(body: LiveChange, error: ServiceError): void {
    for (const { topic } of body.subscribe) {
      const t = this.topics.get(topic);
      if (t === undefined) continue;
      if (error.retryable) {
        this.retry(topic, t);
        continue;
      }
      this.topics.delete(topic);
      this.on({ kind: 'ended', topic, error });
    }
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { [CONTRACT_HEADER]: GATEWAY_CONTRACT, [CLIENT_HEADER]: this.o.client };
    const s = this.o.session?.();
    if (s !== undefined) h['authorization'] = `Bearer ${s}`;
    return h;
  }
}

/** An error as the contract proved it, as the platform's `ServiceError`. */
const serviceError = (e: Extract<LiveFrame, { kind: 'ended' }>['error']): ServiceError => ({ code: e.code, message: e.message, retryable: e.retryable, ...(e.details !== undefined ? { details: e.details } : {}) });

interface Reader {
  topic: string;
  /** The last seq this reader got (or the one it started after). */
  last: number;
  on: (f: TopicFrame) => void;
}

/** Many readers on one link, each at its own position. */
export class LiveShare {
  private readonly readers = new Map<string, Reader>();

  constructor(private readonly link: Pick<LiveLink, 'want' | 'drop'>) {}

  /** Adds reader `id` to `topic` from `after`. An id already reading is replaced. */
  add(id: string, topic: string, after: number, on: (f: TopicFrame) => void): void {
    this.remove(id);
    this.readers.set(id, { topic, last: after, on });
    this.link.want(topic, after);
  }

  /** Removes reader `id`; the last reader of a topic drops it. */
  remove(id: string): void {
    const r = this.readers.get(id);
    if (r === undefined) return;
    this.readers.delete(id);
    if (![...this.readers.values()].some((x) => x.topic === r.topic)) this.link.drop(r.topic);
  }

  /** How many readers there are (of `topic`, when named). */
  count(topic?: string): number {
    let n = 0;
    for (const r of this.readers.values()) if (topic === undefined || r.topic === topic) n++;
    return n;
  }

  /** What the link heard, to each reader it concerns. */
  frame(f: LinkFrame): void {
    if (f.kind === 'link') {
      // the link's own state: every reader hears it when it goes down; `open` comes per topic, with its `subscribed`
      if (f.state === 'lost') for (const r of [...this.readers.values()]) r.on(f);
      return;
    }
    for (const [id, r] of [...this.readers]) {
      if (r.topic !== f.topic || this.readers.get(id) !== r) continue;
      switch (f.kind) {
        case 'subscribed':
          r.on({ kind: 'link', state: 'open' });
          break;
        case 'event':
          // each reader gets the event after its own last, once: a reader behind waits for the replay it asked for
          if (f.seq !== r.last + 1) break;
          r.last = f.seq;
          r.on({ kind: 'event', seq: f.seq, event: f.event });
          break;
        case 'live':
          r.on({ kind: 'live', event: f.event });
          break;
        case 'ended':
          if (f.error.retryable) {
            r.on({ kind: 'link', state: 'lost' });
            break;
          }
          this.readers.delete(id);
          r.on({ kind: 'ended', error: serviceError(f.error) });
          break;
      }
    }
  }
}

/** GA16: frames a reader may hold unread before it starts again from its last event. */
export const QUEUE_LIMIT = 10_000;

/**
 * One subscription as an async iterator, until `signal` ends it or the topic ends (its error is
 * the iterator's answer). A reader that lets more than `QUEUE_LIMIT` frames pile up unread
 * subscribes again from the last event it took, so memory stays bounded and nothing is lost.
 */
export async function* liveFrames(subscribe: Subscribe, topic: string, after: number, signal: AbortSignal): AsyncGenerator<TopicFrame, ServiceError | undefined> {
  const queue: TopicFrame[] = [];
  let wake: (() => void) | undefined;
  let last = after;
  let over: ServiceError | undefined;
  let unsubscribe = (): void => undefined;
  const push = (f: TopicFrame): void => {
    queue.push(f);
    if (queue.length > QUEUE_LIMIT) {
      // the reader fell behind: drop what it has not taken and start again from what it has
      queue.length = 0;
      unsubscribe();
      unsubscribe = subscribe(topic, last, push);
    }
    wake?.();
  };
  unsubscribe = subscribe(topic, after, push);
  const onAbort = (): void => wake?.();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    while (!signal.aborted) {
      const f = queue.shift();
      if (f === undefined) {
        await new Promise<void>((r) => {
          wake = r;
        });
        wake = undefined;
        continue;
      }
      if (f.kind === 'ended') {
        over = f.error;
        break;
      }
      if (f.kind === 'event') last = f.seq;
      yield f;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    unsubscribe();
  }
  return over;
}
