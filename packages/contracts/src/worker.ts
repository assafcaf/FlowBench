/**
 * The worker contract, `worker/1` (finding F16, docs/engine-service-spec.md ES19): every message
 * between the engine and a worker that does its effects, so a worker can live in another process
 * or language (the planned node agent) and still be proven at the boundary (R4).
 *
 * One call is one effect. The engine sends `perform`; the worker answers with exactly one `done`
 * or `failed` for it, and may send `progress`, `permission` and `steerable` before that. The
 * engine may send `abort`, `answer` (to a permission) and `steer` (the person's words) while the
 * call is open. A message for a call that is not open is dropped by the receiver: it is late, and
 * says nothing the receiver can still use.
 */
import { z } from 'zod';
import { EffectInput, EffectResult, Progress, RunFilesTracked, RunLayout, RunPlace } from './engine.js';

// 1.1: `perform.pinned` carries the run folder's layout (ADR-0049)
// 1.2: a tool call's progress carries its id and status from its start (`call`, `status`; ADR-0051)
// 1.3: a turn effect names its tool servers with their pinned definitions (ADR-0047)
// 1.4: a `work` effect may ask to commit what the run left (`commit`, ADR-0048 item 6)
// 1.5: `perform.pinned.layout` may be 3 (ADR-0049 amendment 1).
// 1.6: a `work` result names the uncommitted files (`files`).
// 1.7: a turn's result keeps the end of the agent's stderr (`stderr`, ADR-0051)
// 1.8: a person's commit names its author; a `work` result names the commit made and the repository's author.
// 1.9: a turn's result names FlowBench's run files its branch tracks (`tracked`); a failed effect may say so too; a `work` effect's `untrack` removes them (ADR-0049 amendment 2).
// 1.10: a turn names the run's repository (`repository`, ADR-0047 amendment 1)
export const WORKER_CONTRACT = 'worker/1.10';
export const WORKER_SERVICE = 'worker';

/** A call's id: the engine's effect id. */
const call = z.string().min(1).max(200);
const n = z.number().int().positive();

/** The first message: the worker says what it speaks and which effect kinds it does. The engine answers with `welcome` (envelope.ts). */
export const WorkerHello = z.strictObject({
  type: z.literal('hello'),
  service: z.literal(WORKER_SERVICE),
  contract: z.string().min(1),
  client: z.string().min(1),
  capabilities: z.array(z.string().min(1)),
}).meta({ direction: 'command' });
export type WorkerHello = z.infer<typeof WorkerHello>;

/**
 * A permission as a worker asks it: the `permission` progress report without its item id, which
 * is the engine's to give. A test keeps the two equal (test/worker.test.ts).
 */
export const PermissionAsk = z.strictObject({
  title: z.string().min(1),
  detail: z.string().optional(),
  options: z.array(z.strictObject({ id: z.string().min(1), label: z.string().min(1), kind: z.string().optional() })).min(1),
});
export type PermissionAsk = z.infer<typeof PermissionAsk>;

/** What the engine sends a worker. */
export const ToWorker = z.discriminatedUnion('type', [
  /** The answer to `hello`: the engine takes calls from this worker (`welcome`), or says why not (`refused`). */
  z.strictObject({ type: z.literal('welcome'), contract: z.string().min(1) }),
  z.strictObject({ type: z.literal('refused'), message: z.string().min(1) }),
  z.strictObject({ type: z.literal('perform'), call, runId: z.string().min(1), effect: EffectInput, pinned: z.strictObject({ harness: z.string().min(1), place: RunPlace, layout: RunLayout.optional() }) }),
  z.strictObject({ type: z.literal('abort'), call }),
  /** The person's choice for permission `ask`, or none when it can no longer be answered. */
  z.strictObject({ type: z.literal('answer'), call, ask: n, option: z.string().min(1).optional() }),
  /** The person's words for the working agent. */
  z.strictObject({ type: z.literal('steer'), call, text: z.string().min(1) }),
]).meta({ direction: 'command' });
export type ToWorker = z.infer<typeof ToWorker>;

/** What a worker sends the engine. */
export const FromWorker = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('progress'), call, progress: Progress.refine((p) => p.kind !== 'permission', { error: 'a permission is asked with its own message' }) }),
  /** A permission the person must answer; `ask` numbers it within the call. */
  z.strictObject({ type: z.literal('permission'), call, ask: n, ...PermissionAsk.shape }),
  /** The call can take the person's words from now on (`true`), or no longer (`false`). */
  z.strictObject({ type: z.literal('steerable'), call, steerable: z.boolean() }),
  z.strictObject({ type: z.literal('done'), call, result: EffectResult }),
  z.strictObject({ type: z.literal('failed'), call, error: z.string().min(1), tracked: RunFilesTracked.optional() }),
]).meta({ direction: 'command' });
export type FromWorker = z.infer<typeof FromWorker>;
