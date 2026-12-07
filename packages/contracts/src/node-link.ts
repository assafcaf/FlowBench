/**
 * `node-link/1`: the WebSocket between Fleet and a node agent. The handshake names the node's
 * public key, slots and harnesses, then answers a signed challenge; a heartbeat follows every
 * 10 s; `worker/1` messages travel in a `{machine, message}` envelope.
 */
import { z } from 'zod';
import { SignInState } from './engine-api.js';
import { HarnessId } from './machine.js';
import { ToWorker, FromWorker } from './worker.js';

export const NODE_LINK_CONTRACT = 'node-link/1.0';
export const NODE_LINK_SERVICE = 'node-link';
export const NODE_HEARTBEAT_SECONDS = 10;

export const NodeHandshake = z.strictObject({
  type: z.literal('hello'),
  publicKey: z.string().min(1),
  slots: z.number().int().positive(),
  harnesses: z.array(z.strictObject({ id: HarnessId, installed: z.boolean(), signedIn: SignInState })),
});
export type NodeHandshake = z.infer<typeof NodeHandshake>;

export const NodeChallengeReply = z.strictObject({ type: z.literal('challenge-reply'), signature: z.string().min(1) });
export type NodeChallengeReply = z.infer<typeof NodeChallengeReply>;

export const NodeHeartbeat = z.strictObject({
  type: z.literal('heartbeat'),
  slotsUsed: z.number().int().nonnegative(),
  cpuFree: z.number().min(0).optional(),
  memoryFreeMb: z.number().nonnegative().optional(),
  diskFreeMb: z.number().nonnegative().optional(),
});
export type NodeHeartbeat = z.infer<typeof NodeHeartbeat>;

export const NodeEnvelope = z.strictObject({
  machine: z.string().min(1),
  message: z.union([ToWorker, FromWorker]),
});
export type NodeEnvelope = z.infer<typeof NodeEnvelope>;
