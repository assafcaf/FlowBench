/**
 * The Registry's events as a source of the live stream's `registry` topic (GW17, ADR-0050
 * amendment 1). An open tab reads it to learn that a project, its draft or its versions changed
 * somewhere else (another tab, person or the Assistant), and reads that project again.
 *
 * - `watch(port)` is the Registry as the Gateway reaches it, with one addition: every command the
 *   Registry accepts wakes the readers. Every write a person, a grant or the Gateway itself makes
 *   goes through that port (the Registry runs in the Gateway's process, ADR-0004), so a reader
 *   never waits for a poll (assumption GA20).
 * - `open(person, after, signal)` is the topic's source, in the same form as a run's or a
 *   conversation's: an SSE response, `id:` seq and `event: registry`, one `RegistryEvent` per
 *   event, read with `events.read` from `after`, page by page, as the person.
 *
 * Every project is shared by everyone who can sign in (docs/registry-spec.md: one shared draft
 * per project), so a person may see every event; nothing is filtered out today. A Registry that
 * gains per-person projects filters here.
 */
import { REGISTRY_LIMITS, fail, isRegistryCommand, readRegistryEvents, ok, type RequestEnvelope, type Result } from '@flowbench/contracts';
import { GATEWAY_CLIENT, type RegistryPort } from './registry.js';

/** GA20: a reader that waited this many times for a write and found nothing new ends; the client subscribes again from its last seq. */
export const IDLE_WAKES = 1_000;

export interface FeedIds {
  now: () => number;
  requestId: () => string;
}

export class RegistryFeed {
  /** Bumped on every accepted command: a reader that saw an older value reads again. */
  private generation = 0;
  private readonly waiting = new Set<() => void>();

  constructor(
    private readonly registry: RegistryPort,
    private readonly ids: FeedIds,
    private readonly idleWakes: number = IDLE_WAKES,
  ) {}

  /** The Registry as the Gateway reaches it, waking the readers after every command it accepts. */
  watch(): RegistryPort {
    const port = this.registry;
    return {
      handle: async (request: RequestEnvelope) => {
        const answer = await port.handle(request);
        if (answer.ok && isRegistryCommand(request.type)) this.wake();
        return answer;
      },
      ready: () => port.ready(),
    };
  }

  /** Something was written: every reader reads again. */
  wake(): void {
    this.generation += 1;
    const all = [...this.waiting];
    this.waiting.clear();
    for (const f of all) f();
  }

  /** How many readers wait for a write now. */
  waiters(): number {
    return this.waiting.size;
  }

  /**
   * The person's `registry` topic from `after`. The first page is read before the answer, so a
   * Registry that does not answer refuses the topic at once; after it, each pull sends the next
   * page, or waits for the next write.
   */
  async open(person: string, after: number, signal: AbortSignal): Promise<Result<Response>> {
    let readAt = this.generation;
    const first = await this.page(person, after);
    if (!first.ok) return first;
    let last = after;
    let pending: Result<Array<{ seq: number }>> | undefined = first;
    // the last page read was short and no write came since: nothing is there until the next one
    let caughtUp = false;
    const text = new TextEncoder();
    const sse = (items: readonly { seq: number }[]): Uint8Array => text.encode(items.map((e) => `id: ${String(e.seq)}\nevent: registry\ndata: ${JSON.stringify(e)}\n\n`).join(''));
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        // bounded (R5): a reader that waited IDLE_WAKES times with nothing new ends, and is subscribed again;
        // every turn either reads or waits, so twice that many turns is enough
        let idle = 0;
        for (let turn = 0; turn < 2 * (this.idleWakes + 1); turn++) {
          if (signal.aborted) break;
          if (pending === undefined && caughtUp && this.generation === readAt) {
            if (idle >= this.idleWakes) break;
            idle += 1;
            await this.next(signal);
            continue;
          }
          const seen = this.generation;
          const page = pending ?? (await this.page(person, last));
          pending = undefined;
          readAt = seen;
          // the Registry stopped answering: the topic ends (retryable) and the client subscribes again
          if (!page.ok) break;
          caughtUp = page.value.length < REGISTRY_LIMITS.page;
          if (page.value.length > 0) {
            last = page.value.at(-1)?.seq ?? last;
            controller.enqueue(sse(page.value));
            return;
          }
        }
        controller.close();
      },
      cancel: () => undefined,
    });
    return ok(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  }

  /** The events after `after`, one page, read as the person and proven by registry/1. */
  private async page(person: string, after: number): Promise<Result<Array<{ seq: number }>>> {
    let answer: Result<unknown>;
    try {
      answer = await this.registry.handle({ id: this.ids.requestId(), type: 'events.read', v: 1, at: new Date(this.ids.now()).toISOString(), by: { client: GATEWAY_CLIENT, person }, body: { after, limit: REGISTRY_LIMITS.page } });
    } catch (e) {
      return fail('unavailable', `The Registry did not answer for its events: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!answer.ok) return answer;
    // ADR-0055: an event type a newer Registry added is passed on as it came (each tab skips what it does not know), never a reason to stop the topic
    const read = readRegistryEvents(answer.value);
    if (!read.ok) return fail('unavailable', `The Registry answered "events.read" with something registry/1 does not allow: ${read.error.message}`);
    const raw = (answer.value as { items: unknown[] }).items;
    return ok(read.value.items.map((e, i) => (('unknownType' in e ? raw[i] : e) as { seq: number })));
  }

  /** Resolves at the next write, or when `signal` ends. */
  private next(signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.waiting.delete(done);
        signal.removeEventListener('abort', done);
        resolve();
      };
      this.waiting.add(done);
      signal.addEventListener('abort', done, { once: true });
    });
  }
}
