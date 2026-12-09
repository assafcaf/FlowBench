/**
 * `node-link/2`: the WebSocket between Fleet and a node agent. The handshake names the node's
 * public key, slots, harnesses and a fresh nonce; Fleet answers with a challenge it signs over
 * that nonce, the node signs the challenge, and Fleet welcomes or refuses it (ADR-0065). A
 * heartbeat follows every 10 s; `worker/1` messages travel in a `{machine, message}` envelope.
 *
 * Each side reads what the other sends strictly, so every message is a command (ADR-0055):
 * Node → Fleet each on its own, Fleet → node as the one union `FleetToNode`.
 */
import { z } from 'zod';
import { VERSIONS } from './versions.gen.js';
import { SignInState } from './engine-api.js';
import { HarnessId } from './machine.js';
import { ToWorker, FromWorker } from './worker.js';

// The version is worked out from changes/node-link/ (ADR-0055 item 7).
export const NODE_LINK_CONTRACT = VERSIONS['node-link'];
export const NODE_LINK_SERVICE = 'node-link';
export const NODE_HEARTBEAT_SECONDS = 10;
/** Where a node opens its link on Fleet's port: a WebSocket upgrade, with no token (ADR-0066). */
export const NODE_LINK_PATH = '/v1/node-link';

/** A nonce: base64url, 22 to 64 characters (`NONCE` in `@flowbench/fleet`). */
export const LinkNonce = z.string().regex(/^[A-Za-z0-9_-]{22,64}$/u, 'a nonce: 22 to 64 base64url characters');

export const NodeHandshake = z.strictObject({
  type: z.literal('hello'),
  publicKey: z.string().min(1),
  slots: z.number().int().positive(),
  harnesses: z.array(z.strictObject({ id: HarnessId, installed: z.boolean(), signedIn: SignInState })),
  /** Fresh for each connection: Fleet signs it with its challenge, so an old answer cannot be replayed. */
  nonce: LinkNonce,
}).meta({ direction: 'command' });
export type NodeHandshake = z.infer<typeof NodeHandshake>;

/** The node's signature (base64) over `node:<challenge>`. */
export const NodeChallengeReply = z.strictObject({ type: z.literal('challenge-reply'), signature: z.string().min(1) }).meta({ direction: 'command' });
export type NodeChallengeReply = z.infer<typeof NodeChallengeReply>;

export const NodeHeartbeat = z.strictObject({
  type: z.literal('heartbeat'),
  slotsUsed: z.number().int().nonnegative(),
  cpuFree: z.number().min(0).optional(),
  memoryFreeMb: z.number().nonnegative().optional(),
  diskFreeMb: z.number().nonnegative().optional(),
}).meta({ direction: 'command' });
export type NodeHeartbeat = z.infer<typeof NodeHeartbeat>;

/**
 * What Fleet sends a node during the handshake: a challenge with Fleet's signature over
 * `fleet:<nonce>:<challenge>`, then welcome with the machine's id, or refused with a reason.
 */
export const FleetToNode = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('challenge'), challenge: z.string().min(1).max(200), fleetSignature: z.string().min(1).max(200) }),
  z.strictObject({ type: z.literal('welcome'), machine: z.string().min(1).max(200) }),
  z.strictObject({ type: z.literal('refused'), reason: z.string().min(1).max(500) }),
]).meta({ direction: 'command' });
export type FleetToNode = z.infer<typeof FleetToNode>;
export type FleetChallenge = Extract<FleetToNode, { type: 'challenge' }>;
export type FleetWelcome = Extract<FleetToNode, { type: 'welcome' }>;
export type FleetRefused = Extract<FleetToNode, { type: 'refused' }>;

export const NodeEnvelope = z.strictObject({
  machine: z.string().min(1),
  message: z.union([ToWorker, FromWorker]),
});
export type NodeEnvelope = z.infer<typeof NodeEnvelope>;
