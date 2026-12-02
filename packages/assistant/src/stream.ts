/**
 * A conversation's event stream (docs/assistant-spec.md AS12): server-sent events, one per stored
 * event (`id:` = its seq, `event: assistant`), plus live `event: delta` frames with no id for the
 * words the agent is saying now. A client names the last seq it has (`Last-Event-ID` or `?after=`)
 * and gets every stored event after it, in order, with no gap and no repeat, then each new one.
 *
 * Nothing falls between replay and live: the store is read synchronously, so the replay runs to
 * its end before any append can be published (one event loop turn), and the subscriber is in the
 * set from the moment after it. A delta is never replayed: its words reach the log as a `text`
 * event, which the client gets either way.
 *
 * Bounds (R5): at most `streamsPerConversation` streams per conversation; a client that lets
 * `streamBacklog` events pile up unsent is cut off (it resumes with `Last-Event-ID`). Idle links get
 * a comment every `HEARTBEAT_MS` (AA6).
 */
import type { ServerResponse } from 'node:http';
import { ASSISTANT_LIMITS, type AssistantDelta, type AssistantEvent } from '@flowbench/contracts';

/** AA6: a comment line every 15 s keeps proxies from closing an idle stream. */
export const HEARTBEAT_MS = 15_000;

/** The stored events after a seq, a page at a time (proven by the store). */
export type PageOf = (conversation: string, after: number, limit: number) => AssistantEvent[];

interface Sub {
  res: ServerResponse;
  sent: number;
}

export class StreamHub {
  private readonly subs = new Map<string, Set<Sub>>();
  private readonly beat: NodeJS.Timeout;

  constructor(
    private readonly page: PageOf,
    private readonly report: (what: string, error: unknown) => void,
    heartbeatMs: number = HEARTBEAT_MS,
  ) {
    this.beat = setInterval(() => {
      for (const set of this.subs.values()) for (const s of set) s.res.write(': keep-alive\n\n');
    }, heartbeatMs);
    this.beat.unref();
  }

  count(conversation: string): number {
    return this.subs.get(conversation)?.size ?? 0;
  }

  room(conversation: string): boolean {
    return this.count(conversation) < ASSISTANT_LIMITS.streamsPerConversation;
  }

  /** Follow the conversation from seq `after` on. The response's headers must not be sent yet. Synchronous: see above. */
  follow(conversation: string, after: number, res: ServerResponse): void {
    const sub: Sub = { res, sent: after };
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(': following\n\n');
    try {
      // bounded: each full page moves `sent` forward by a page, and the log is finite
      for (;;) {
        const events = this.page(conversation, sub.sent, ASSISTANT_LIMITS.page);
        for (const e of events) this.send(sub, e);
        if (events.length < ASSISTANT_LIMITS.page) break;
      }
    } catch (e) {
      this.report(`Could not replay conversation ${conversation} to a stream`, e);
      res.destroy();
      return;
    }
    const set = this.subs.get(conversation) ?? new Set<Sub>();
    set.add(sub);
    this.subs.set(conversation, set);
    res.on('close', () => {
      this.drop(conversation, sub);
    });
    this.check(conversation, sub);
  }

  /** Events a conversation appended: to every client following it. */
  publish(conversation: string, events: readonly AssistantEvent[]): void {
    for (const sub of [...(this.subs.get(conversation) ?? [])]) {
      for (const e of events) this.send(sub, e);
      this.check(conversation, sub);
    }
  }

  /** Words the agent is saying now: to every client that is live (not replaying). */
  delta(d: AssistantDelta): void {
    for (const sub of [...(this.subs.get(d.conversation) ?? [])]) {
      sub.res.write(`event: delta\ndata: ${JSON.stringify(d)}\n\n`);
      this.check(d.conversation, sub);
    }
  }

  /** End every stream (shutdown). */
  close(): void {
    clearInterval(this.beat);
    for (const set of this.subs.values()) for (const s of set) s.res.end();
    this.subs.clear();
  }

  /** End the streams of a conversation that was deleted. */
  end(conversation: string): void {
    for (const s of this.subs.get(conversation) ?? []) s.res.end();
    this.subs.delete(conversation);
  }

  private send(sub: Sub, e: AssistantEvent): void {
    if (e.seq <= sub.sent) return;
    sub.res.write(`id: ${String(e.seq)}\nevent: assistant\ndata: ${JSON.stringify(e)}\n\n`);
    sub.sent = e.seq;
  }

  /** A client too far behind is cut off; it resumes from its Last-Event-ID. */
  private check(conversation: string, sub: Sub): void {
    if (sub.res.writableLength > ASSISTANT_LIMITS.streamBacklog * 4096) this.cut(conversation, sub);
  }

  private cut(conversation: string, sub: Sub): void {
    this.drop(conversation, sub);
    sub.res.end();
  }

  private drop(conversation: string, sub: Sub): void {
    const set = this.subs.get(conversation);
    if (set === undefined) return;
    set.delete(sub);
    if (set.size === 0) this.subs.delete(conversation);
  }
}
