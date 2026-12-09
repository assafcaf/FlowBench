/**
 * The live stream (gateway/1.5, GW17, ADR-0050): one server-sent-event stream per client, split by
 * topic. The client opens it once and changes what it carries with `LiveChange` requests. Each
 * topic reads its own source (the engine's stream of a run, the Assistant's stream of a
 * conversation, the launcher's launch progress, the Registry's events) for the stream's person, proves what the source
 * sends against the source's contract (R4), and writes it as `LiveFrame`s.
 *
 * Order: a topic's `subscribed` frame is written before anything its reader sends, and a topic
 * subscribed again stops its old reader before the new `subscribed` frame, so the frames of a topic
 * after its last `subscribed` all come from one reader, numbered from that frame's `after`.
 *
 * A view (`view()`) is the same hub seen through one topic, in the source's own SSE form: the
 * per-run `/v1/runs/<id>/stream` and the Assistant's conversation stream, kept for the CLI and MCP
 * clients, are views, so there is one way a source is read, proven and bounded (ADR-0050).
 *
 * Bounds (R5): `LIVE_LIMITS`. A stream whose client lets more than `backlogBytes` pile up unsent is
 * cut; the client reconnects and subscribes again from the seqs it holds. An idle stream gets a
 * comment every `HEARTBEAT_MS`.
 */
import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  AssistantDelta,
  LIVE_EVENTS,
  RegistryEvent,
  isSkipped,
  readEvent,
  LIVE_LIMITS,
  SseParser,
  fail,
  ok,
  parseTopic,
  readAnswer,
  readAssistantEvent,
  readEngineEvent,
  type LiveChange,
  type LiveFrame,
  type LiveTopics,
  type Result,
  type ServiceError,
  type SseEvent,
  type TopicOf,
  asServiceError,
} from '@flowbench/contracts';

/** P7: a comment line every 15 s keeps proxies from closing an idle stream (as the engine's, ES10). */
export const HEARTBEAT_MS = 15_000;

/** Where a topic's events come from, each opened for the stream's person. */
export interface LiveSources {
  /** The engine's stream of the person's run, from `after` (GW7). */
  run(person: string, runId: string, after: number, signal: AbortSignal): Promise<Result<Response>>;
  /** The Assistant's stream of the person's conversation, from `after`, when this Gateway has an Assistant. */
  assistant?: (person: string, conversation: string, after: number, signal: AbortSignal) => Promise<Result<Response>>;
  /** The launcher's launch progress, when this Gateway has a launcher (GW14). */
  launch?: (person: string, signal: AbortSignal) => Promise<Result<Response>>;
  /** The Registry's events the person can see, from `after` (`RegistryFeed`), when this Gateway follows them. */
  registry?: (person: string, after: number, signal: AbortSignal) => Promise<Result<Response>>;
}

interface Stream {
  id: string;
  person: string;
  res: ServerResponse;
  /** The topics it carries, each with the controller that stops its reader. */
  topics: Map<string, AbortController>;
  /** It ended: nothing more is written or subscribed. */
  closed: boolean;
  /** A view of one topic, written in the source's own form, with `refuse` for a source that refused before it opened. */
  view?: { started: boolean; refuse: (error: ServiceError) => void };
}

const SSE_HEAD = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' } as const;

/** What one SSE event of a source becomes: a frame, nothing (a kind the topic does not carry), or a broken source. */
type Mapped = { frame: LiveFrame; seq?: number } | { skip: true } | { broken: string };

export class LiveHub {
  private readonly streams = new Map<string, Stream>();
  private readonly beat: NodeJS.Timeout;

  constructor(
    private readonly sources: LiveSources,
    private readonly report: (what: string, error: unknown) => void,
    heartbeatMs: number = HEARTBEAT_MS,
  ) {
    this.beat = setInterval(() => {
      for (const s of this.streams.values()) if (s.view?.started !== false) s.res.write(': ping\n\n');
    }, heartbeatMs);
    this.beat.unref();
  }

  /** How many live streams the person holds now. */
  count(person: string): number {
    let n = 0;
    for (const s of this.streams.values()) if (s.person === person && s.view === undefined) n++;
    return n;
  }

  /**
   * Opens a stream for the person on `res` (its headers not yet sent): the hello names it. A person
   * at `streamsPerPerson` is refused, so a runaway client cannot hold the Gateway's sockets.
   */
  open(person: string, res: ServerResponse): Result<string> {
    if (this.count(person) >= LIVE_LIMITS.streamsPerPerson) {
      return fail('refused', `Too many live connections for you (${String(LIVE_LIMITS.streamsPerPerson)}): close some FlowBench tabs or windows, then try again.`);
    }
    const id = randomBytes(16).toString('base64url');
    const s: Stream = { id, person, res, topics: new Map(), closed: false };
    this.streams.set(id, s);
    res.on('close', () => {
      this.drop(s);
    });
    res.writeHead(200, SSE_HEAD);
    res.write(`event: ${LIVE_EVENTS.hello}\ndata: ${JSON.stringify({ stream: id })}\n\n`);
    return ok(id);
  }

  /**
   * Changes what a stream carries: unsubscribes first, then subscribes, each topic from its own
   * `after`. Another person's stream, or one that ended, answers as one that does not exist.
   */
  change(person: string, id: string, change: LiveChange): Result<LiveTopics> {
    const s = this.streams.get(id);
    if (s?.person !== person) return fail('not_found', `There is no live stream ${id} of yours: it ended. Open a new one and subscribe again.`);
    const carried = new Set([...s.topics.keys()].filter((t) => !change.unsubscribe.includes(t)));
    for (const t of change.subscribe) carried.add(t.topic);
    if (carried.size > LIVE_LIMITS.topicsPerStream) {
      return fail('refused', `A live stream carries at most ${String(LIVE_LIMITS.topicsPerStream)} topics. Unsubscribe from the ones no longer shown.`);
    }
    const parsed: { topic: string; of: TopicOf; after: number }[] = [];
    for (const { topic, after } of change.subscribe) {
      const of = parseTopic(topic);
      // the contract proved every topic before this: a topic it let through and this does not know is a fault here
      if (of === undefined) throw new Error(`gateway/1.5 let "${topic}" through as a topic, and the Gateway does not know it.`);
      parsed.push({ topic, of, after });
    }
    for (const topic of change.unsubscribe) this.stop(s, topic);
    for (const { topic, of, after } of parsed) {
      this.stop(s, topic);
      const ctl = new AbortController();
      s.topics.set(topic, ctl);
      this.write(s, { kind: 'subscribed', topic, after });
      // the write may have cut a client too far behind: its stream is gone, and so is every topic
      if (s.closed) return fail('not_found', `The live stream ${id} fell too far behind and was cut. Open a new one and subscribe again.`);
      void this.read(s, topic, of, after, ctl);
    }
    return ok({ topics: [...s.topics.keys()] });
  }

  /**
   * One topic, from `after`, on `res` in its source's own SSE form (`id:` = seq, `event: engine`, or
   * `event: assistant` / `event: delta`): the per-run and conversation streams of the CLI and MCP
   * clients. Its headers wait for the source to open, so a refusal is answered as one (`refuse`);
   * once open, the response ends when the topic ends, and the client resumes with `Last-Event-ID`.
   */
  view(person: string, topic: string, after: number, res: ServerResponse, refuse: (error: ServiceError) => void): void {
    const of = parseTopic(topic);
    if (of === undefined || of.kind === 'launch' || of.kind === 'registry') {
      refuse(fail('not_found', `There is no stream of ${topic}.`).error);
      return;
    }
    const s: Stream = { id: randomBytes(16).toString('base64url'), person, res, topics: new Map(), closed: false, view: { started: false, refuse } };
    this.streams.set(s.id, s);
    res.on('close', () => {
      this.drop(s);
    });
    const ctl = new AbortController();
    s.topics.set(topic, ctl);
    void this.read(s, topic, of, after, ctl);
  }

  /** Ends every stream (shutdown). */
  close(): void {
    clearInterval(this.beat);
    for (const s of [...this.streams.values()]) {
      this.drop(s);
      if (s.view?.started === false) s.view.refuse(fail('unavailable', 'The Gateway is shutting down. Try again.').error);
      else s.res.end();
    }
  }

  /** One topic's reader: opens its source, proves and writes what it sends, and ends the topic when the source stops. */
  private async read(s: Stream, topic: string, of: TopicOf, after: number, ctl: AbortController): Promise<void> {
    let up: Result<Response>;
    try {
      up = await this.source(s.person, of, after, ctl.signal);
    } catch (e) {
      if (ctl.signal.aborted) return;
      this.report(`Could not open the source of ${topic}`, e);
      this.end(s, topic, ctl, fail('unavailable', `The source of ${topic} does not answer. Subscribe again from your last event.`).error);
      return;
    }
    if (!up.ok) {
      this.end(s, topic, ctl, up.error);
      return;
    }
    const body = up.value.body;
    if (body === null) {
      this.end(s, topic, ctl, fail('unavailable', `The source of ${topic} opened its stream with no body. Subscribe again.`).error);
      return;
    }
    if (s.view !== undefined && !s.closed) {
      s.view.started = true;
      s.res.writeHead(200, SSE_HEAD);
    }
    const parser = new SseParser();
    const text = new TextDecoder();
    // the reader stops when unsubscribed, subscribed again, or its stream ends (a write may cut it)
    const stopped = (): boolean => ctl.signal.aborted;
    let last = after;
    try {
      for await (const chunk of body) {
        const bytes: unknown = chunk;
        if (!(bytes instanceof Uint8Array)) throw new Error(`the source of ${topic} sent something that is not bytes`);
        for (const ev of parser.push(text.decode(bytes, { stream: true }))) {
          if (stopped()) break;
          const m = mapEvent(topic, of, ev, last);
          if ('skip' in m) continue;
          if ('broken' in m) {
            this.report(`The source of ${topic} broke its contract`, new Error(m.broken));
            this.end(s, topic, ctl, fail('unavailable', `The source of ${topic} sent something its contract does not allow (${m.broken}). Subscribe again from your last event.`).error);
            await body.cancel().catch(() => undefined);
            return;
          }
          if (m.seq !== undefined) last = m.seq;
          this.write(s, m.frame);
        }
        if (stopped()) break;
      }
    } catch (e) {
      if (stopped()) return;
      this.report(`The source of ${topic} broke`, e);
    }
    if (stopped()) {
      await body.cancel().catch(() => undefined);
      return;
    }
    this.end(s, topic, ctl, fail('unavailable', `The source of ${topic} closed its stream. Subscribe again from your last event.`).error);
  }

  private source(person: string, of: TopicOf, after: number, signal: AbortSignal): Promise<Result<Response>> {
    switch (of.kind) {
      case 'run':
        return this.sources.run(person, of.run, after, signal);
      case 'assistant':
        return this.sources.assistant !== undefined ? this.sources.assistant(person, of.conversation, after, signal) : Promise.resolve(fail('not_found', 'This Gateway has no Assistant.'));
      case 'launch':
        return this.sources.launch !== undefined ? this.sources.launch(person, signal) : Promise.resolve(fail('not_found', 'This Gateway has no launcher, so there is no launch progress to follow.'));
      case 'registry':
        return this.sources.registry !== undefined ? this.sources.registry(person, after, signal) : Promise.resolve(fail('not_found', 'This Gateway does not follow the Registry, so there are no project changes to follow. Reload the page to see them.'));
    }
  }

  /** A topic's reader is done: the topic ends with `error`, unless a newer reader or an unsubscribe took it. */
  private end(s: Stream, topic: string, ctl: AbortController, error: ServiceError): void {
    if (s.topics.get(topic) !== ctl) return;
    s.topics.delete(topic);
    ctl.abort();
    this.write(s, { kind: 'ended', topic, error });
  }

  private stop(s: Stream, topic: string): void {
    s.topics.get(topic)?.abort();
    s.topics.delete(topic);
  }

  private write(s: Stream, frame: LiveFrame): void {
    if (s.closed || s.res.writableEnded || s.res.destroyed) return;
    if (s.view !== undefined) {
      this.writeView(s, s.view, frame);
      return;
    }
    s.res.write(`event: ${LIVE_EVENTS.frame}\ndata: ${JSON.stringify(frame)}\n\n`);
    this.cut(s);
  }

  /** A view's frame in its source's own form; its topic's end ends the response (or refuses it, before it opened). */
  private writeView(s: Stream, view: NonNullable<Stream['view']>, frame: LiveFrame): void {
    if (frame.kind === 'subscribed') return;
    if (frame.kind === 'ended') {
      this.drop(s);
      if (view.started) s.res.end();
      else {
        view.refuse(asServiceError(frame.error));
      }
      return;
    }
    const type = frame.kind === 'live' ? 'delta' : parseTopic(frame.topic)?.kind === 'run' ? 'engine' : 'assistant';
    const id = frame.kind === 'event' ? `id: ${String(frame.seq)}\n` : '';
    s.res.write(`${id}event: ${type}\ndata: ${JSON.stringify(frame.event)}\n\n`);
    this.cut(s);
  }

  private cut(s: Stream): void {
    // a client too far behind is cut; it reconnects and subscribes again from what it holds
    if (s.res.writableLength > LIVE_LIMITS.backlogBytes) {
      this.drop(s);
      s.res.end();
    }
  }

  private drop(s: Stream): void {
    if (s.closed) return;
    s.closed = true;
    this.streams.delete(s.id);
    for (const ctl of s.topics.values()) ctl.abort();
    s.topics.clear();
  }
}

/**
 * One SSE event of a topic's source as a frame. A run sends `engine` events (engine-api ES10) and a
 * conversation `assistant` events and `delta`s (assistant-api): each is proven, and stored events
 * must follow `last` with no gap. The Registry sends `registry` events (registry/1 `RegistryEvent`),
 * proven and numbered the same way. The launcher sends its own launch events as `data:` lines, passed
 * on as they are (GW14).
 */
export function mapEvent(topic: string, of: TopicOf, ev: SseEvent, last: number): Mapped {
  let json: unknown;
  const parse = (): string | undefined => {
    try {
      json = JSON.parse(ev.data);
      return undefined;
    } catch {
      return `an event is not JSON`;
    }
  };
  switch (of.kind) {
    case 'run': {
      if (ev.type !== 'engine') return { skip: true };
      const bad = parse();
      if (bad !== undefined) return { broken: bad };
      // ADR-0055: proven as far as this Gateway knows the contract, and passed on as the engine sent
      // it, so a newer client still gets the fields and event types this Gateway does not know
      const e = readEngineEvent(json);
      if (!e.ok) return { broken: e.error.message };
      if (e.value.seq !== last + 1) return { broken: `event ${String(e.value.seq)} came after ${String(last)}` };
      return { frame: { kind: 'event', topic, seq: e.value.seq, event: json }, seq: e.value.seq };
    }
    case 'assistant': {
      if (ev.type !== 'assistant' && ev.type !== 'delta') return { skip: true };
      const bad = parse();
      if (bad !== undefined) return { broken: bad };
      if (ev.type === 'delta') {
        const d = readAnswer(AssistantDelta, json);
        return d.ok ? { frame: { kind: 'live', topic, event: json } } : { broken: d.error.message };
      }
      const e = readAssistantEvent(json);
      if (!e.ok) return { broken: e.error.message };
      if (e.value.seq !== last + 1) return { broken: `event ${String(e.value.seq)} came after ${String(last)}` };
      return { frame: { kind: 'event', topic, seq: e.value.seq, event: json }, seq: e.value.seq };
    }
    case 'registry': {
      if (ev.type !== 'registry') return { skip: true };
      const bad = parse();
      if (bad !== undefined) return { broken: bad };
      const e = readEvent(RegistryEvent, json);
      if (!e.ok) return { broken: e.error.message };
      const seq = isSkipped(e.value) ? Number(ev.id) : e.value.seq;
      if (!Number.isInteger(seq) || seq !== last + 1) return { broken: `event ${String(seq)} came after ${String(last)}` };
      return { frame: { kind: 'event', topic, seq, event: json }, seq };
    }
    case 'launch': {
      if (ev.type !== 'message') return { skip: true };
      const bad = parse();
      if (bad !== undefined) return { broken: bad };
      return { frame: { kind: 'live', topic, event: json } };
    }
  }
}
