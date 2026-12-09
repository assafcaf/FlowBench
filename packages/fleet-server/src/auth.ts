/**
 * Fleet's two clients (ADR-0057): the Gateway and the engine, each with its own service token.
 * Only the tokens' digests are kept, and a request's bearer is compared with both in constant
 * time, so neither a token's value nor its length leaks, nor which one it nearly matched.
 */
import type { IncomingMessage } from 'node:http';
import { fail, ok, type Result } from '@flowbench/contracts';
import { bearer, digest, sameSecret } from '@flowbench/service-node';

export type FleetClient = 'gateway' | 'engine';

/** How each client is named to a person. */
export const CLIENT_NAMES: Readonly<Record<FleetClient, string>> = { gateway: 'the Gateway', engine: 'the engine' };

export interface Tokens {
  /** The client whose token `given` is, or undefined. */
  clientOf(given: string): FleetClient | undefined;
}

/** FL2: two tokens, never one for both clients (then the per-route check would mean nothing). */
export function tokens(gateway: string, engine: string): Result<Tokens> {
  if (gateway.length === 0 || engine.length === 0) return fail('invalid', 'Fleet needs a service token for the Gateway and one for the engine; one of them is empty.');
  if (gateway === engine) return fail('invalid', 'The Gateway and the engine have the same service token (FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE, FLOWBENCH_FLEET_ENGINE_TOKEN_FILE). Give each its own, so one cannot speak for the other.');
  const g = digest(gateway);
  const e = digest(engine);
  return ok({
    clientOf(given) {
      // both are always compared, so the time taken does not say which one was near
      const isGateway = sameSecret(given, g);
      const isEngine = sameSecret(given, e);
      return isGateway ? 'gateway' : isEngine ? 'engine' : undefined;
    },
  });
}

/** The client a request's bearer token belongs to, or undefined. */
export const clientOf = (t: Tokens, req: IncomingMessage): FleetClient | undefined => t.clientOf(bearer(req));

/** Whether `client` may use a route that answers `clients`. */
export const allowed = (clients: readonly FleetClient[], client: FleetClient): boolean => clients.includes(client);
