/**
 * The machine routes over real HTTP (FLOW-6, ADR-0066, US-4, US-7), on an injected clock: status
 * goes online → busy → offline after 30 s of silence; the Gateway lowers slots and sets grace; the
 * engine and a caller with no token are kept out.
 */
import { newNonce, signedText, type SigningKey } from '@flowbench/fleet';
import { CONTRACT_HEADER, NODE_LINK_CONTRACT, NODE_LINK_PATH, type FleetMachine, type FleetMachineList } from '@flowbench/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { SETTINGS_BODY_BYTES, startFleet, tokens, type LinkRecord, type RunningFleet } from '../src/index.js';
import { ENGINE_TOKEN, GATEWAY_TOKEN, Seen, enrolled, headers, tmp } from './support.js';

const t = tokens(GATEWAY_TOKEN, ENGINE_TOKEN);
if (!t.ok) throw new Error(t.error.message);

const T0 = Date.parse('2026-12-09T14:00:00.000Z');
let now = T0;
let fleet: RunningFleet;
let kept = new Seen<LinkRecord>();

beforeEach(async () => {
  now = T0;
  kept = new Seen<LinkRecord>();
  fleet = await startFleet({ dataDir: tmp(), host: '127.0.0.1', port: 0 }, { tokens: t.value, now: () => now, kept: kept.push, report: () => undefined });
});
afterEach(async () => {
  await fleet.close();
});

const list = async (token = GATEWAY_TOKEN): Promise<Response> => fetch(`${fleet.url}/v1/machines`, { headers: headers(token) });
const one = async (): Promise<FleetMachine> => {
  const m = ((await (await list()).json()) as FleetMachineList).machines[0];
  if (m === undefined) throw new Error('no machine');
  return m;
};
const settings = (body: unknown, token: string | null = GATEWAY_TOKEN) => fetch(`${fleet.url}/v1/machines/settings`, { method: 'POST', headers: headers(token ?? undefined), body: typeof body === 'string' ? body : JSON.stringify(body) });

/** A linked socket for `key`, offering `slots`; resolves once welcomed. */
async function link(key: SigningKey, slots: number): Promise<WebSocket> {
  const ws = new WebSocket(`${fleet.url.replace(/^http/u, 'ws')}${NODE_LINK_PATH}`, { headers: { [CONTRACT_HEADER]: NODE_LINK_CONTRACT } });
  await new Promise((r) => ws.once('open', r));
  const welcomed = new Promise<void>((resolve) => {
    ws.on('message', (data) => {
      const m = JSON.parse((data as Buffer).toString('utf8')) as { type: string; challenge?: string };
      if (m.type === 'challenge') ws.send(JSON.stringify({ type: 'challenge-reply', signature: key.sign(signedText({ role: 'node', challenge: m.challenge ?? '' })) }));
      if (m.type === 'welcome') resolve();
    });
  });
  ws.send(JSON.stringify({ type: 'hello', publicKey: key.publicKeyPem, slots, harnesses: [], nonce: newNonce() }));
  await welcomed;
  return ws;
}


describe('GET /v1/machines', () => {
  it('derives status on read: online, busy when every slot is used, offline 30 s after the last heartbeat', async () => {
    const key = await enrolled(fleet.url);
    const ws = await link(key, 2);
    expect(await one()).toMatchObject({ status: 'online', slots: 2, busy: 0, lastSeen: '2026-12-09T14:00:00.000Z' });
    now = T0 + 10_000;
    const beat = kept.next((r) => r.kind === 'heartbeat', kept.all.length);
    ws.send(JSON.stringify({ type: 'heartbeat', slotsUsed: 2 }));
    await beat;
    expect(await one()).toMatchObject({ status: 'busy', slots: 2, busy: 2 });
    now = T0 + 40_000;
    expect((await one()).status).toBe('busy');
    now = T0 + 40_001;
    const m = await one();
    expect(m).toMatchObject({ status: 'offline', lastSeen: '2026-12-09T14:00:10.000Z', offlineSince: '2026-12-09T14:00:40.000Z' });
    ws.close();
  });

  it('is the Gateway\'s: the engine gets 403 and no token 401', async () => {
    expect((await list(ENGINE_TOKEN)).status).toBe(403);
    expect((await fetch(`${fleet.url}/v1/machines`, { headers: headers(undefined) })).status).toBe(401);
    expect((await settings({ machine: 'a'.repeat(64) }, ENGINE_TOKEN)).status).toBe(403);
    expect((await settings({ machine: 'a'.repeat(64) }, null)).status).toBe(401);
  });

  it('honours an injected offline window', async () => {
    await fleet.close();
    fleet = await startFleet({ dataDir: tmp(), host: '127.0.0.1', port: 0 }, { tokens: t.value, now: () => now, offlineMs: 1000, report: () => undefined });
    const ws = await link(await enrolled(fleet.url), 1);
    now = T0 + 1001;
    expect(await one()).toMatchObject({ status: 'offline', offlineSince: '2026-12-09T14:00:01.000Z' });
    ws.close();
  });
});

describe('POST /v1/machines/settings', () => {
  it('lowers slots and sets grace (120 s by default), answering the machine as it now is', async () => {
    const key = await enrolled(fleet.url);
    const ws = await link(key, 3);
    expect((await one()).graceSeconds).toBe(120);
    const r = await settings({ machine: key.id, slots: 2 });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ id: key.id, slots: 2, slotsOffered: 3, slotsCap: 2, graceSeconds: 120, status: 'online' });
    const g = await settings({ machine: key.id, graceSeconds: 0 });
    expect(await g.json()).toMatchObject({ slots: 2, slotsCap: 2, graceSeconds: 0 });
    expect(await one()).toMatchObject({ slots: 2, graceSeconds: 0 });
    // the node's offer itself is allowed
    expect((await settings({ machine: key.id, slots: 3 })).status).toBe(200);
    ws.close();
  });

  it('refuses slots above what the node offers, naming the number', async () => {
    const key = await enrolled(fleet.url);
    const ws = await link(key, 3);
    const r = await settings({ machine: key.id, slots: 4 });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ code: 'invalid', message: 'build-01 offers 3 slots; you can only lower that, to between 1 and 3.' });
    expect((await one()).slotsCap).toBeUndefined();
    ws.close();
  });

  it('keeps a cap set before the first link, applied through the minimum', async () => {
    const key = await enrolled(fleet.url);
    expect(await (await settings({ machine: key.id, slots: 5 })).json()).toMatchObject({ status: 'offline', slots: 0, slotsCap: 5 });
    const ws = await link(key, 2);
    expect(await one()).toMatchObject({ slots: 2, slotsOffered: 2, slotsCap: 5 });
    ws.close();
  });

  it('refuses slots of 0, grace out of range, an unknown field, a body that is not JSON or too large, and an unknown machine', async () => {
    const key = await enrolled(fleet.url);
    for (const bad of [{ machine: key.id, slots: 0 }, { machine: key.id, graceSeconds: 3601 }, { machine: key.id, graceSeconds: -1 }, { machine: key.id, extra: 1 }, 'not json']) {
      const r = await settings(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(await r.json()).toMatchObject({ code: 'invalid' });
    }
    expect((await settings('x'.repeat(SETTINGS_BODY_BYTES + 1))).status).toBe(413);
    const nf = await settings({ machine: 'c'.repeat(64), slots: 1 });
    expect(nf.status).toBe(404);
    expect(await nf.json()).toMatchObject({ code: 'not_found', message: `No machine ${'c'.repeat(64)} is enrolled with this Fleet.` });
  });
});
