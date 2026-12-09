/**
 * `fleet-api/1`: HTTP between Fleet and its clients (the Gateway and the engine). The engine asks
 * for a placement, takes and releases a slot, and reports usage and limits. The Gateway asks for
 * an enrolment code, and a node agent redeems it on the one open route (ADR-0058).
 */
import { z } from 'zod';
import { HarnessId } from './machine.js';
import { LinkNonce } from './node-link.js';

export const FLEET_API_CONTRACT = 'fleet-api/1.0';
export const FLEET_API_SERVICE = 'fleet-api';

const id = z.string().min(1).max(200);
const reason = z.string().min(1).max(500);

/** The answer to a placement: a machine and login, a wait, or a refusal; each wait or refusal says why in words. */
export const FleetPlacementAnswer = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('placed'), machine: id, login: id.optional() }),
  z.strictObject({ kind: z.literal('wait'), reason }),
  z.strictObject({ kind: z.literal('refusal'), reason }),
]);
export type FleetPlacementAnswer = z.infer<typeof FleetPlacementAnswer>;

/** Take (or release) a slot on a machine for one call. */
export const FleetSlotRequest = z.strictObject({ machine: id, callId: id });
export type FleetSlotRequest = z.infer<typeof FleetSlotRequest>;

/** What a subscription spent; idempotent by `effectId`, so a replayed report counts once. */
export const FleetUsageReport = z.strictObject({ effectId: id, subscription: id, harness: HarnessId, tokens: z.number().int().nonnegative() });
export type FleetUsageReport = z.infer<typeof FleetUsageReport>;

/** A subscription hit its limit; when it resets, if the harness said. */
export const FleetLimitReport = z.strictObject({ subscription: id, harness: HarnessId, resetsAt: z.iso.datetime().optional() });
export type FleetLimitReport = z.infer<typeof FleetLimitReport>;

/** The Gateway asks for an enrolment code for a machine it names. */
export const FleetEnrolCodeRequest = z.strictObject({ name: z.string().trim().min(1).max(100) }).meta({ direction: 'command' });
export type FleetEnrolCodeRequest = z.infer<typeof FleetEnrolCodeRequest>;

/**
 * An enrolment code, `<secret>.<fingerprint>`: single use, until `expiresAt`. The fingerprint is
 * Fleet's key's, which the node pins; `command` is the line to run on the machine.
 */
export const FleetEnrolCode = z.strictObject({ code: z.string().min(1).max(200), fingerprint: z.string().regex(/^[0-9a-f]{64}$/u), expiresAt: z.iso.datetime(), command: z.string().min(1).max(2000) });
export type FleetEnrolCode = z.infer<typeof FleetEnrolCode>;

/** A node redeems a code with its public key (PEM) and a fresh nonce for Fleet to sign. */
export const FleetEnrolRequest = z.strictObject({ code: z.string().min(1).max(200), publicKey: z.string().min(1).max(2000), nonce: LinkNonce }).meta({ direction: 'command' });
export type FleetEnrolRequest = z.infer<typeof FleetEnrolRequest>;

/**
 * The machine's id, Fleet's public key (PEM) and Fleet's signature over `fleet:<nonce>`. The node
 * reads it strictly before it pins anything, so it is a command (ADR-0055, ADR-0058).
 */
export const FleetEnrolAnswer = z.strictObject({ machine: z.string().regex(/^[0-9a-f]{64}$/u), fleetPublicKey: z.string().min(1).max(2000), fleetSignature: z.string().min(1).max(200) }).meta({ direction: 'command' });
export type FleetEnrolAnswer = z.infer<typeof FleetEnrolAnswer>;
