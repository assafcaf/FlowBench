import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keyFromPem, newKeyPem, newNonce, type SigningKey } from '@flowbench/fleet';
import { CONTRACT_HEADER, FLEET_API_CONTRACT } from '@flowbench/contracts';

export const GATEWAY_TOKEN = 'gateway-token-0123456789abcdef';
export const ENGINE_TOKEN = 'engine-token-fedcba9876543210';

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'fleet-'));

/** Headers for a request with `token` and the contract `contract` (no header when null). */
export function headers(token: string | undefined, contract: string | null = FLEET_API_CONTRACT): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
    ...(contract !== null ? { [CONTRACT_HEADER]: contract } : {}),
  };
}

export const helloBody = (client: string, contract: string = FLEET_API_CONTRACT): string => JSON.stringify({ service: 'fleet-api', contract, client, capabilities: [] });

/** A new machine key enrolled with the Fleet at `url` through its real routes, as `name`. */
export async function enrolled(url: string, name = 'build-01'): Promise<SigningKey> {
  const c = await fetch(`${url}/v1/enrol/code`, { method: 'POST', headers: headers(GATEWAY_TOKEN), body: JSON.stringify({ name }) });
  const { code } = (await c.json()) as { code: string };
  const key = keyFromPem(newKeyPem());
  const r = await fetch(`${url}/v1/enrol`, { method: 'POST', headers: headers(undefined), body: JSON.stringify({ code, publicKey: key.publicKeyPem, nonce: newNonce() }) });
  if (r.status !== 200) throw new Error(`enrolment failed: ${String(r.status)}`);
  return key;
}

/**
 * What the code under test has signalled, in order, for a test to wait on (R8: never on time):
 * `next` resolves with the first item from `from` on that matches, now or when it arrives.
 */
export class Seen<T> {
  readonly all: T[] = [];
  private waiting: { match: (x: T) => boolean; from: number; resolve: (x: T) => void }[] = [];

  readonly push = (x: T): void => {
    const at = this.all.push(x) - 1;
    this.waiting = this.waiting.filter((w) => {
      if (at < w.from || !w.match(x)) return true;
      w.resolve(x);
      return false;
    });
  };

  next(match: (x: T) => boolean = () => true, from = 0): Promise<T> {
    const hit = this.all.slice(from).find(match);
    if (hit !== undefined) return Promise.resolve(hit);
    return new Promise((resolve) => this.waiting.push({ match, from, resolve }));
  }
}
