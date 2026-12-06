/**
 * What a tab and the browser's live host say to each other (ADR-0050). The host holds the one live
 * stream (in a SharedWorker, or in the leader tab where there is none); each tab asks it for topics
 * by reader id, and hears each reader's frames. Messages cross a structured-clone boundary, so each
 * side proves what it gets (R4).
 */
import { z } from 'zod';
import { ServiceErrorSchema } from '@flowbench/contracts';
import type { TopicFrame } from '@flowbench/gateway-client';

/** The tab that speaks: a random id per page load. */
const Tab = z.string().min(1).max(64);
const ReaderId = z.string().min(1).max(64);

/** A tab to the host. */
export const TabMsg = z.discriminatedUnion('t', [
  /** Reader `id` of `tab` reads `topic` from `after`. */
  z.strictObject({ t: z.literal('add'), tab: Tab, id: ReaderId, topic: z.string().min(1).max(200), after: z.number().int().nonnegative() }),
  z.strictObject({ t: z.literal('remove'), tab: Tab, id: ReaderId }),
  /** The tab is going away: every reader of its goes. */
  z.strictObject({ t: z.literal('bye'), tab: Tab }),
  /** Is a host there? It answers `hi`: a way to the host that stays silent is not one. */
  z.strictObject({ t: z.literal('hello'), tab: Tab }),
]);
export type TabMsg = z.infer<typeof TabMsg>;

const Frame = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('event'), seq: z.number().int().positive(), event: z.unknown() }),
  z.strictObject({ kind: z.literal('live'), event: z.unknown() }),
  z.strictObject({ kind: z.literal('link'), state: z.enum(['open', 'lost']) }),
  z.strictObject({ kind: z.literal('ended'), error: ServiceErrorSchema }),
]);

/** The host to a tab. */
export const HostMsg = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('frame'), tab: Tab, id: ReaderId, f: Frame }),
  /** A new host took over (the leader tab changed): every tab asks again for what it reads. */
  z.strictObject({ t: z.literal('host') }),
  /** The answer to a tab's `hello`. */
  z.strictObject({ t: z.literal('hi'), tab: Tab }),
]);
export type HostMsg = { t: 'frame'; tab: string; id: string; f: TopicFrame } | { t: 'host' } | { t: 'hi'; tab: string };

/** The lock a tab holds while it lives; the host waits on it to learn that the tab is gone. */
export const tabLock = (tab: string): string => `flowbench-live-tab:${tab}`;
/** The lock the leader tab holds while it hosts the stream (where there is no SharedWorker). */
export const HOST_LOCK = 'flowbench-live-host';
/** The channel tabs and the leader talk on (where there is no SharedWorker). */
export const CHANNEL = 'flowbench-live';

/** A frame as the platform's `TopicFrame` (an error's absent `details` stays absent). */
export function frameOf(f: z.infer<typeof Frame>): TopicFrame {
  if (f.kind !== 'ended') return f;
  const e = f.error;
  return { kind: 'ended', error: { code: e.code, message: e.message, retryable: e.retryable, ...(e.details !== undefined ? { details: e.details } : {}) } };
}

/** What the host said, proven; undefined when it is not a host message. */
export function hostMsg(data: unknown): HostMsg | undefined {
  const m = HostMsg.safeParse(data);
  if (!m.success) return undefined;
  return m.data.t === 'frame' ? { ...m.data, f: frameOf(m.data.f) } : m.data;
}

/** What a tab said, proven; undefined when it is not a tab message. */
export function tabMsg(data: unknown): TabMsg | undefined {
  const m = TabMsg.safeParse(data);
  return m.success ? m.data : undefined;
}
