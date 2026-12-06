/**
 * A person's client of the Assistant (`assistant-api/1.3`, docs/assistant-spec.md), reached through
 * the Gateway under `/v1/assistant` (ADR-0027): the web app through its door, the CLI and MCP with
 * their own session. Every answer is proven against the contract before it is used (R4).
 *
 * It decides nothing: which profiles exist and what a conversation's agent may do are the
 * service's configuration. The client carries the request and proves the answer.
 */
import type {
  AssistantEvent,
  AssistantEventPage} from '@flowbench/contracts';
import {
  ASSISTANT_CONTRACT,
  AgentCheck,
  AssistantSettings,
  AssistantDelta,
  CLIENT_HEADER,
  CONTRACT_HEADER,
  Conversation,
  ConversationPage,
  GATEWAY_CONTRACT,
  IDEMPOTENCY_HEADER,
  ProfileList,
  ReadGrants,
  ServiceErrorSchema,
  TurnAnswer,
  readAnswer,
  unreadable,
  readAssistantEvent,
  readAssistantEventPage,
  fail,
  ok,
  type ConversationPageQuery,
  type NewConversation,
  type QuestionAnswer,
  type Result,
  type SendMessageInput,
  type ServiceError,
} from '@flowbench/contracts';
import { z } from 'zod';
import type { ClientOptions, Fetch } from './client.js';
import { SseParser, assistantTopic } from '@flowbench/contracts';
import { liveFrames, type Subscribe } from './live.js';

/** Where the Gateway serves the Assistant. */
export const ASSISTANT_PATH = '/v1/assistant';

const Removed = z.strictObject({ conversation: z.string().min(1) });

/** What a conversation's stream carries: a stored event (gap-free by seq), or live words not yet stored. */
export type AssistantItem = { kind: 'event'; event: AssistantEvent } | { kind: 'delta'; delta: AssistantDelta };

export class AssistantClient {
  private readonly fetchFn: Fetch;
  /** The contract the Gateway last named on an answer (ADR-0055): why an answer could not be read, when it is another version. */
  private speaks: string | null = null;

  constructor(private readonly o: ClientOptions) {
    const base = o.fetch ?? ((url, init) => fetch(url, init));
    this.fetchFn = async (url, init) => {
      const res = await base(url, init);
      this.speaks = res.headers.get(CONTRACT_HEADER);
      return res;
    };
  }

  /** The kinds of conversation the service is configured with. */
  profiles(): Promise<Result<ProfileList>> {
    return this.call('GET', '/profiles', ProfileList);
  }

  /** 1.1: the folders the person told the Assistant it may always read. */
  readGrants(): Promise<Result<ReadGrants>> {
    return this.call('GET', '/read-grants', ReadGrants);
  }

  /** 1.1: ask again before reading `folder`; answers the folders left. */
  forgetReadGrant(key: string, folder: string): Promise<Result<ReadGrants>> {
    return this.call('DELETE', `/read-grants?${new URLSearchParams({ folder }).toString()}`, ReadGrants, undefined, key);
  }

  /** 1.3: the agent the Assistant runs, checked now (it starts the agent and opens a session; no tokens). */
  agent(): Promise<Result<AgentCheck>> {
    return this.call('GET', '/agent', AgentCheck);
  }

  /** 1.3: what the person chose for their own conversations. */
  settings(): Promise<Result<AssistantSettings>> {
    return this.call('GET', '/settings', AssistantSettings);
  }

  /** 1.3: keep the person's choice; `key`: the same for a retry of this one. */
  saveSettings(key: string, s: AssistantSettings): Promise<Result<AssistantSettings>> {
    return this.call('PUT', '/settings', AssistantSettings, s, key);
  }

  /** The person's conversations, newest change first. */
  conversations(q: Partial<ConversationPageQuery> = {}): Promise<Result<ConversationPage>> {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined) s.set(k, String(v));
    const qs = s.toString();
    return this.call('GET', `/conversations${qs === '' ? '' : `?${qs}`}`, ConversationPage);
  }

  conversation(id: string): Promise<Result<Conversation>> {
    return this.call('GET', `/conversations/${encodeURIComponent(id)}`, Conversation);
  }

  /** A new conversation; `key`: the same for a retry of this one. */
  create(key: string, c: NewConversation): Promise<Result<Conversation>> {
    return this.call('POST', '/conversations', Conversation, c, key);
  }

  remove(key: string, id: string): Promise<Result<{ conversation: string }>> {
    return this.call('DELETE', `/conversations/${encodeURIComponent(id)}`, Removed, undefined, key);
  }

  /** The person's message: it starts a turn (`mode`: `ask`, the default, or `edit`). */
  send(key: string, id: string, m: SendMessageInput): Promise<Result<TurnAnswer>> {
    return this.call('POST', `/conversations/${encodeURIComponent(id)}/turns`, TurnAnswer, m, key);
  }

  stop(key: string, id: string): Promise<Result<TurnAnswer>> {
    return this.call('POST', `/conversations/${encodeURIComponent(id)}/stop`, TurnAnswer, undefined, key);
  }

  /** The person's answer to the agent's question (`option: null` declines it). */
  answer(key: string, id: string, a: QuestionAnswer): Promise<Result<TurnAnswer>> {
    return this.call('POST', `/conversations/${encodeURIComponent(id)}/answers`, TurnAnswer, a, key);
  }

  /** The conversation's events with seq above `after`. */
  events(id: string, after = 0, limit?: number): Promise<Result<AssistantEventPage>> {
    const q = new URLSearchParams({ after: String(after) });
    if (limit !== undefined) q.set('limit', String(limit));
    return this.call('GET', `/conversations/${encodeURIComponent(id)}/events?${q.toString()}`, readAssistantEventPage);
  }

  /**
   * The conversation's events from `after` on, and live words, until `signal` ends it. A dropped
   * link is opened again from the last stored event, so none is missed or repeated (a delta may be:
   * the stored text that follows it is what counts). A refusal ends it.
   */
  async *stream(id: string, after: number, signal: AbortSignal, retryMs: (attempt: number) => Promise<void> = () => Promise.resolve()): AsyncGenerator<AssistantItem, Result<null>> {
    if (this.o.live !== undefined) return yield* this.liveStream(this.o.live, id, after, signal);
    let last = after;
    let attempt = 0;
    const stopped = (): boolean => signal.aborted;
    const where = `/conversations/${encodeURIComponent(id)}/stream`;
    while (!stopped()) {
      let res: Response;
      try {
        res = await this.fetchFn(`${this.o.url}${ASSISTANT_PATH}${where}`, { method: 'GET', headers: { ...this.headers(), 'last-event-id': String(last), accept: 'text/event-stream' }, signal });
      } catch {
        if (stopped()) break;
        await retryMs(++attempt);
        continue;
      }
      if (!res.ok) {
        const refused = await this.refusal(res);
        if (!refused.error.retryable) return refused;
        await retryMs(++attempt);
        continue;
      }
      if (res.body === null) return this.broken('the stream has no body');
      attempt = 0;
      const parser = new SseParser(String(last));
      const text = new TextDecoder();
      const reader = res.body.getReader();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          for (const ev of parser.push(text.decode(chunk.value as Uint8Array, { stream: true }))) {
            let json: unknown;
            try {
              json = JSON.parse(ev.data);
            } catch {
              return this.broken(`an event of ${id} is not JSON`);
            }
            if (ev.type === 'delta') {
              const d = readAnswer(AssistantDelta, json);
              if (!d.ok) return this.broken(`a delta of ${id}: ${d.error.message}`);
              yield { kind: 'delta', delta: d.value };
              continue;
            }
            if (ev.type !== 'assistant') continue;
            // ADR-0055: an event of a type a newer Assistant added keeps its place and is not shown
            const e = readAssistantEvent(json);
            if (!e.ok) return this.broken(`an event of ${id}: ${e.error.message}`);
            if (e.value.seq !== last + 1) return this.broken(`the stream of ${id} sent event ${String(e.value.seq)} after ${String(last)}`);
            last = e.value.seq;
            if (!('unknownType' in e.value)) yield { kind: 'event', event: e.value };
          }
        }
      } catch {
        if (stopped()) break;
      }
      if (stopped()) break;
      await retryMs(++attempt);
    }
    return ok(null);
  }

  /** GW17: the conversation's topic on the shared live stream, proven as its stream is. */
  private async *liveStream(live: Subscribe, id: string, after: number, signal: AbortSignal): AsyncGenerator<AssistantItem, Result<null>> {
    const it = liveFrames(live, assistantTopic(id), after, signal);
    let last = after;
    for (;;) {
      const n = await it.next();
      if (n.done === true) return n.value === undefined ? ok(null) : { ok: false, error: n.value };
      const f = n.value;
      if (f.kind === 'live') {
        const d = readAnswer(AssistantDelta, f.event);
        if (!d.ok) return this.broken(`a delta of ${id}: ${d.error.message}`);
        yield { kind: 'delta', delta: d.value };
        continue;
      }
      if (f.kind !== 'event') continue;
      // ADR-0055: an event of a type a newer Assistant added keeps its place and is not shown
      const e = readAssistantEvent(f.event);
      if (!e.ok) return this.broken(`an event of ${id}: ${e.error.message}`);
      if (e.value.seq !== last + 1 || f.seq !== e.value.seq) return this.broken(`the stream of ${id} sent event ${String(e.value.seq)} after ${String(last)}`);
      last = e.value.seq;
      if (!('unknownType' in e.value)) yield { kind: 'event', event: e.value };
    }
  }

  private headers(key?: string): Record<string, string> {
    const h: Record<string, string> = { [CONTRACT_HEADER]: GATEWAY_CONTRACT, [CLIENT_HEADER]: this.o.client };
    const s = this.o.session?.();
    if (s !== undefined) h['authorization'] = `Bearer ${s}`;
    if (key !== undefined) h[IDEMPOTENCY_HEADER] = key;
    return h;
  }

  /** `read` is the answer's schema (read tolerantly, ADR-0055) or a reader of its own. */
  private async call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, read: z.ZodType<T> | ((json: unknown) => Result<T>), body?: unknown, key?: string): Promise<Result<T>> {
    const headers = this.headers(key);
    // a POST always carries a body (the Gateway reads one), even a command with nothing to say
    const sent = body ?? (method === 'POST' ? {} : undefined);
    if (sent !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetchFn(`${this.o.url}${ASSISTANT_PATH}${path}`, { method, headers, ...(sent !== undefined ? { body: JSON.stringify(sent) } : {}) });
    } catch (e) {
      return fail('unavailable', `The Assistant at ${this.o.url} does not answer (${e instanceof Error ? e.message : String(e)}). Is FlowBench running?`);
    }
    if (!res.ok) return this.refusal(res);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return this.broken(`its answer to ${method} ${path} is not JSON`);
    }
    const r = typeof read === 'function' ? read(json) : readAnswer(read, json);
    return r.ok ? r : this.broken(`its answer to ${method} ${path}: ${r.error.message}`);
  }

  private async refusal(res: Response): Promise<{ ok: false; error: ServiceError }> {
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return fail(res.status >= 500 ? 'unavailable' : 'invalid', `The Assistant answered ${String(res.status)} with no error in its contract's shape.`);
    }
    const e = readAnswer(ServiceErrorSchema, json);
    if (e.ok) return { ok: false, error: { code: e.value.code, message: e.value.message, retryable: e.value.retryable, ...(e.value.details !== undefined ? { details: e.value.details } : {}) } };
    return fail(res.status >= 500 ? 'unavailable' : 'invalid', `The Assistant answered ${String(res.status)} with no error in its contract's shape.`);
  }

  /** An answer this client cannot read: another version of the Gateway it comes through, said in plain words, or the Assistant's fault. */
  private broken(what: string): { ok: false; error: ServiceError } {
    return unreadable(this.o.client, GATEWAY_CONTRACT, 'gateway', this.speaks, fail('unavailable', `The Assistant at ${this.o.url} broke ${ASSISTANT_CONTRACT}: ${what}.`));
  }
}
