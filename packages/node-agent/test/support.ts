import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONTRACT_HEADER, FLEET_API_CONTRACT } from '@flowbench/contracts';
import { startFleet, tokens, type RunningFleet } from '@flowbench/fleet-server';

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'node-'));

export const GATEWAY_TOKEN = 'gateway-token-0123456789abcdef';
const ENGINE_TOKEN = 'engine-token-fedcba9876543210';

/** A real Fleet on port 0 in a fresh folder, on the clock `now`. */
export async function aFleet(now: () => number = Date.now): Promise<RunningFleet & { dir: string }> {
  const t = tokens(GATEWAY_TOKEN, ENGINE_TOKEN);
  if (!t.ok) throw new Error(t.error.message);
  const dir = tmp();
  const f = await startFleet({ dataDir: dir, host: '127.0.0.1', port: 0 }, { tokens: t.value, now, report: () => undefined });
  return { ...f, dir };
}

/** A fresh enrolment code from `fleet`, asked for as the Gateway. */
export async function codeFrom(fleet: RunningFleet, name = 'build-01'): Promise<string> {
  const r = await fetch(`${fleet.url}/v1/enrol/code`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${GATEWAY_TOKEN}`, [CONTRACT_HEADER]: FLEET_API_CONTRACT }, body: JSON.stringify({ name }) });
  const a = (await r.json()) as { code: string };
  return a.code;
}
