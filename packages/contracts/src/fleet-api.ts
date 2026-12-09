/**
 * `fleet-api/1`: HTTP between Fleet and its clients (the Gateway and the engine). The engine asks
 * for a placement, takes and releases a slot, and reports usage and limits. The Gateway asks for
 * an enrolment code, and a node agent redeems it on the one open route (ADR-0065). Since 1.2 the
 * Gateway lists the machines with their liveness and slots, and lowers a machine's slots or sets
 * its grace (ADR-0066).
 */
import { z } from 'zod';
import { VERSIONS } from './versions.gen.js';
import { SignInState } from './engine-api.js';
import { HarnessId } from './machine.js';
import { LinkNonce } from './node-link.js';

// The version is worked out from changes/fleet-api/ (ADR-0055 item 7).
export const FLEET_API_CONTRACT = VERSIONS['fleet-api'];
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
 * reads it strictly before it pins anything, so it is a command (ADR-0055, ADR-0065).
 */
export const FleetEnrolAnswer = z.strictObject({ machine: z.string().regex(/^[0-9a-f]{64}$/u), fleetPublicKey: z.string().min(1).max(2000), fleetSignature: z.string().min(1).max(200) }).meta({ direction: 'command' });
export type FleetEnrolAnswer = z.infer<typeof FleetEnrolAnswer>;

const machineId = z.string().regex(/^[0-9a-f]{64}$/u);
/** A machine's grace before its work is handed back (FLOW-11), in seconds: 0 to an hour. */
export const GRACE_SECONDS = { min: 0, max: 3600, default: 120 } as const;
const grace = z.number().int().min(GRACE_SECONDS.min).max(GRACE_SECONDS.max);

/**
 * An enrolled machine as Fleet sees it (ADR-0066): its status derived from its last heartbeat
 * (offline after 30 s of silence), its slots (the node's offer, lowered by the admin's cap) and how
 * many are busy, and what the last heartbeat said of the machine. Times are ISO.
 */
export const FleetMachine = z.strictObject({
  id: machineId,
  name: z.string().min(1).max(100),
  enrolledAt: z.iso.datetime(),
  status: z.enum(['online', 'busy', 'offline']),
  lastSeen: z.iso.datetime().optional(),
  offlineSince: z.iso.datetime().optional(),
  slots: z.number().int().nonnegative(),
  busy: z.number().int().nonnegative(),
  slotsOffered: z.number().int().positive().optional(),
  slotsCap: z.number().int().positive().optional(),
  graceSeconds: grace,
  cpuFree: z.number().min(0).optional(),
  memoryFreeMb: z.number().nonnegative().optional(),
  diskFreeMb: z.number().nonnegative().optional(),
  harnesses: z.array(z.strictObject({ id: HarnessId, installed: z.boolean(), signedIn: SignInState })),
});
export type FleetMachine = z.infer<typeof FleetMachine>;

/** `GET /v1/machines`: every enrolled machine. */
export const FleetMachineList = z.strictObject({ machines: z.array(FleetMachine) });
export type FleetMachineList = z.infer<typeof FleetMachineList>;

/**
 * `POST /v1/machines/settings`: the Gateway lowers a machine's slots (1 to what the node offers;
 * never above it, US-7) or sets its grace. A field left out is left as it is.
 */
export const FleetMachineSettings = z.strictObject({ machine: machineId, slots: z.number().int().positive().optional(), graceSeconds: grace.optional() }).meta({ direction: 'command' });
export type FleetMachineSettings = z.infer<typeof FleetMachineSettings>;
