/**
 * `fleet-api/1`: HTTP between Fleet and its clients (the Gateway and the engine). The engine asks
 * for a placement, takes and releases a slot, and reports usage and limits.
 */
import { z } from 'zod';
import { HarnessId } from './machine.js';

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
