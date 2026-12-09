import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONTRACT_HEADER, FLEET_API_CONTRACT } from '@flowbench/contracts';
import { startFleet, tokens, type LinkRecord, type RunningFleet } from '@flowbench/fleet-server';

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'node-'));

export const GATEWAY_TOKEN = 'gateway-token-0123456789abcdef';
const ENGINE_TOKEN = 'engine-token-fedcba9876543210';

/** A real Fleet on the clock `now`: on port 0 in a fresh folder unless told which; `kept` is what it kept from its links. */
export async function aFleet(now: () => number = Date.now, at: { dir?: string; port?: number } = {}): Promise<RunningFleet & { dir: string; kept: Seen<LinkRecord> }> {
  const t = tokens(GATEWAY_TOKEN, ENGINE_TOKEN);
  if (!t.ok) throw new Error(t.error.message);
  const dir = at.dir ?? tmp();
  const kept = new Seen<LinkRecord>();
  const f = await startFleet({ dataDir: dir, host: '127.0.0.1', port: at.port ?? 0 }, { tokens: t.value, now, kept: kept.push, report: () => undefined });
  return { ...f, dir, kept };
}

/** A fresh enrolment code from `fleet`, asked for as the Gateway. */
export async function codeFrom(fleet: RunningFleet, name = 'build-01'): Promise<string> {
  const r = await fetch(`${fleet.url}/v1/enrol/code`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${GATEWAY_TOKEN}`, [CONTRACT_HEADER]: FLEET_API_CONTRACT }, body: JSON.stringify({ name }) });
  const body = await r.text();
  // a failed ask names Fleet's answer, so a test that cannot get a code says why
  if (!r.ok) throw new Error(`Fleet refused an enrolment code: ${String(r.status)} ${body}`);
  return (JSON.parse(body) as { code: string }).code;
}

/** Fleet's machine list, asked for as the Gateway. */
export async function machinesOf(fleet: RunningFleet): Promise<{ id: string; status: string; slots: number; lastSeen?: string; memoryFreeMb?: number }[]> {
  const r = await fetch(`${fleet.url}/v1/machines`, { headers: { authorization: `Bearer ${GATEWAY_TOKEN}`, [CONTRACT_HEADER]: FLEET_API_CONTRACT } });
  return ((await r.json()) as { machines: { id: string; status: string; slots: number; lastSeen?: string }[] }).machines;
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
