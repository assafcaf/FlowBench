import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
