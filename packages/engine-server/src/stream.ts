/**
 * The run event stream (docs/engine-service-spec.md ES10): server-sent events, one per log line,
 * `id:` = its seq. A client names the last seq it has (`Last-Event-ID` or `?after=`) and gets
 * every line after it, in order, with no gap and no repeat, then each new line as it is appended.
 *
 * Order of work, so nothing falls between replay and live: the subscriber is registered first and
 * holds what arrives; the stored lines are sent page by page; then what it held is sent, skipping
 * what the replay already sent.
 *
 * Bounds (R5): at most `streamsPerRun` streams per run; a client that lets `streamBacklog` lines
 * pile up unsent is cut off (it resumes with `Last-Event-ID`). Idle links get a comment every
 * `HEARTBEAT_MS` (P7).
 */
import type { ServerResponse } from 'node:http';
import { ENGINE_API_LIMITS, checkEvent, type EngineEvent } from '@flowbench/contracts';

/** P7: a comment line every 15 s keeps proxies from closing an idle stream. */
export const HEARTBEAT_MS = 15_000;

/** What the hub needs of the store: the stored lines after a seq, a page at a time. */
export type PageOf = (runId: string, after: number, limit: number) => Promise<unknown[]>;

interface Sub {
  res: ServerResponse;
  /** The last seq sent to this client. */
  sent: number;
  /** Lines appended while the replay was still being sent. */
  held: EngineEvent[] | undefined;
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
      for (const set of this.subs.values()) for (const s of set) if (s.held === undefined) s.res.write(': keep-alive\n\n');
    }, heartbeatMs);
    this.beat.unref();
  }

  /** How many clients follow the run now. */
  count(runId: string): number {
    return this.subs.get(runId)?.size ?? 0;
  }

  /** Whether one more stream of the run fits (ES10). */
  room(runId: string): boolean {
    return this.count(runId) < ENGINE_API_LIMITS.streamsPerRun;
  }

  /** Follow the run from seq `after` on. The response's headers must not be sent yet. */
  async follow(runId: string, after: number, res: ServerResponse): Promise<void> {
    const sub: Sub = { res, sent: after, held: [] };
    const set = this.subs.get(runId) ?? new Set<Sub>();
    set.add(sub);
    this.subs.set(runId, set);
    res.on('close', () => {
      this.drop(runId, sub);
    });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(': following\n\n');
    try {
      // bounded: each page moves `sent` forward by at least one line, and the log is finite
      for (;;) {
        const lines = await this.page(runId, sub.sent, ENGINE_API_LIMITS.page);
        for (const line of lines) {
          // what the store gives back is proven before it leaves the engine (R4)
          const e = checkEvent(line);
          if (!e.ok) throw new Error(`a stored line after seq ${String(sub.sent)} is not a valid event: ${e.error.message}`);
          this.send(sub, e.value);
        }
        if (lines.length < ENGINE_API_LIMITS.page || res.destroyed) break;
      }
    } catch (e) {
      this.report(`Could not replay run ${runId} to a stream`, e);
      res.destroy();
      return;
    }
    const held = sub.held ?? [];
    sub.held = undefined;
    for (const e of held) this.send(sub, e);
  }

  /** Lines a run appended: to every client following it. */
  publish(runId: string, events: readonly EngineEvent[]): void {
    const set = this.subs.get(runId);
    if (set === undefined) return;
    for (const sub of set) {
      if (sub.held !== undefined) {
        sub.held.push(...events);
        if (sub.held.length > ENGINE_API_LIMITS.streamBacklog) this.cut(runId, sub);
        continue;
      }
      for (const e of events) this.send(sub, e);
      if (sub.res.writableLength > ENGINE_API_LIMITS.streamBacklog * 4096) this.cut(runId, sub);
    }
  }

  /** End every stream of one run (it was deleted). */
  end(runId: string): void {
    for (const s of this.subs.get(runId) ?? []) s.res.end();
    this.subs.delete(runId);
  }

  /** End every stream (shutdown). */
  close(): void {
    clearInterval(this.beat);
    for (const set of this.subs.values()) for (const s of set) s.res.end();
    this.subs.clear();
  }

  /** One line to one client, once: a line at or below what it has is not sent again. */
  private send(sub: Sub, e: EngineEvent): void {
    if (e.seq <= sub.sent) return;
    sub.res.write(`id: ${String(e.seq)}\nevent: engine\ndata: ${JSON.stringify(e)}\n\n`);
    sub.sent = e.seq;
  }

  /** A client too far behind: its stream ends; it resumes from its Last-Event-ID. */
  private cut(runId: string, sub: Sub): void {
    this.drop(runId, sub);
    sub.res.end();
  }

  private drop(runId: string, sub: Sub): void {
    const set = this.subs.get(runId);
    if (set === undefined) return;
    set.delete(sub);
    if (set.size === 0) this.subs.delete(runId);
  }
}
