/**
 * The live stream (gateway/1.5, ADR-0050, docs/engine-service-spec.md GW17): one server-sent-event
 * stream per client, split by topic. A browser opens it once, whatever the number of its tabs and
 * of the runs and talks they show, so it never uses up the six connections a browser allows per
 * host over HTTP/1.1.
 *
 * - `GET LIVE_PATH` opens the stream. Its first event is `live` with a `LiveHello`, naming the
 *   stream; every later one is `frame` with a `LiveFrame`.
 * - `POST LIVE_PATH/<stream>` with a `LiveChange` changes what the stream carries. Subscribing to a
 *   topic it already carries starts that topic again from the new `after`; unsubscribing one it
 *   does not carry does nothing. So the request is the same however often it is sent, and needs no
 *   idempotency key.
 *
 * Each topic starts with a `subscribed` frame naming where it starts. A topic whose source keeps
 * its events (a run, a conversation) then sends them as `event` frames, numbered by the source's
 * own seq, one after another with no gap: a client that reconnects subscribes again from the last
 * seq it holds. The Registry's topic is one such source: its events are the Registry's own. What a source does not keep (an Assistant's words before they are stored, the
 * Run dialog's launch progress) comes as `live` frames, which a reconnect does not replay. A topic
 * the source stops ends with `ended`: retryable means "subscribe again from your last seq".
 */
import { z } from 'zod';
import { ServiceErrorSchema } from './envelope.js';
import { RunId } from './engine-api.js';
import { ConversationId } from './assistant-api.js';

/** Where the Gateway serves the live stream. */
export const LIVE_PATH = '/v1/live';

/** Bounds of the live stream (rule R5). Each is an assumption in docs/assumptions.md (GA rows). */
export const LIVE_LIMITS = {
  /** GA12: topics one stream carries at once. */
  topicsPerStream: 200,
  /** GA13: live streams one person holds at once (one per browser, plus the odd tool). */
  streamsPerPerson: 16,
  /** GA14: bytes a stream may have unsent before it is cut (the client reconnects and resumes). */
  backlogBytes: 8 * 1024 * 1024,
  /** GA15: topics one `LiveChange` names. */
  changeTopics: 200,
} as const;

/** The launch progress of the person's Run dialog (no resume: the dialog reads its state again). */
export const LAUNCH_TOPIC = 'launch';
/** A run's events: `run:<run id>`. */
export const runTopic = (runId: string): string => `run:${runId}`;
/** A conversation's events and words: `assistant:<conversation id>`. */
export const assistantTopic = (conversation: string): string => `assistant:${conversation}`;
/**
 * The Registry's events (registry/1 `RegistryEvent`, numbered by its own seq): every project, draft
 * and version change the person can see, so an open tab learns of a save made elsewhere
 * (ADR-0050 amendment 1). A client starts it from the Registry's `head` (`events.read`).
 */
export const REGISTRY_TOPIC = 'registry';

/** What a topic names. */
export type TopicOf = { kind: 'run'; run: string } | { kind: 'assistant'; conversation: string } | { kind: 'launch' } | { kind: 'registry' };

/** A topic's name, proven: `launch`, `registry`, `run:<RunId>` or `assistant:<ConversationId>`. */
export const Topic = z.string().superRefine((t, ctx) => {
  if (parseTopic(t) === undefined) ctx.addIssue({ code: 'custom', message: `"${t.slice(0, 80)}" is not a topic: name "launch", "registry", "run:<run id>" or "assistant:<conversation id>"` });
});

/** What a topic names, or undefined when it names nothing this contract knows. */
export function parseTopic(t: string): TopicOf | undefined {
  if (t === LAUNCH_TOPIC) return { kind: 'launch' };
  if (t === REGISTRY_TOPIC) return { kind: 'registry' };
  if (t.startsWith('run:')) {
    const r = RunId.safeParse(t.slice('run:'.length));
    return r.success ? { kind: 'run', run: r.data } : undefined;
  }
  if (t.startsWith('assistant:')) {
    const c = ConversationId.safeParse(t.slice('assistant:'.length));
    return c.success ? { kind: 'assistant', conversation: c.data } : undefined;
  }
  return undefined;
}

/** A stream's id, as the Gateway names it. */
export const LiveStreamId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'a stream id is 16 to 64 letters, digits, "-" or "_"').meta({ direction: 'command' });

/** The stream's first event: its id, to change its topics with. */
export const LiveHello = z.strictObject({ stream: LiveStreamId });
export type LiveHello = z.infer<typeof LiveHello>;

/** `POST LIVE_PATH/<stream>`: topics to carry from a seq on, and topics to stop. */
export const LiveChange = z
  .strictObject({
    subscribe: z.array(z.strictObject({ topic: Topic, after: z.number().int().nonnegative() })).max(LIVE_LIMITS.changeTopics).default([]),
    unsubscribe: z.array(Topic).max(LIVE_LIMITS.changeTopics).default([]),
  })
  .refine((c) => c.subscribe.length + c.unsubscribe.length > 0, 'name at least one topic to subscribe to or unsubscribe from').meta({ direction: 'command' });
export type LiveChange = z.output<typeof LiveChange>;

/** The answer to a `LiveChange`: the topics the stream carries now. */
export const LiveTopics = z.strictObject({ topics: z.array(Topic).max(LIVE_LIMITS.topicsPerStream) });
export type LiveTopics = z.infer<typeof LiveTopics>;

/**
 * One frame of the stream. `event` carries the source's stored event as its own contract shapes it
 * (an `EngineEvent`, an `AssistantEvent`); the client proves it against that contract by topic.
 */
export const LiveFrame = z.discriminatedUnion('kind', [
  /** The topic starts here: its next `event` is `after + 1`. */
  z.strictObject({ kind: z.literal('subscribed'), topic: Topic, after: z.number().int().nonnegative() }),
  /** A stored event, numbered by its source. */
  z.strictObject({ kind: z.literal('event'), topic: Topic, seq: z.number().int().positive(), event: z.unknown() }),
  /** Something the source does not keep: an Assistant delta, a launch step. */
  z.strictObject({ kind: z.literal('live'), topic: Topic, event: z.unknown() }),
  /** The topic stopped. Retryable: subscribe again from the last seq held. Otherwise it is over (refused, gone). */
  z.strictObject({ kind: z.literal('ended'), topic: Topic, error: ServiceErrorSchema }),
  // ADR-0055: a client skips a kind of frame a newer Gateway added
]).meta({ open: true });
export type LiveFrame = z.infer<typeof LiveFrame>;

/** The SSE event names on the stream. */
export const LIVE_EVENTS = { hello: 'live', frame: 'frame' } as const;
