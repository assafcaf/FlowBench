/**
 * The node link over a real socket (FLOW-6, ADR-0059): a real Fleet on port 0 and a raw `ws` client
 * signing with `@flowbench/fleet` (not the node agent, whose tests import this package). Every
 * upgrade is answered in the door's order; a link is welcomed, its heartbeats kept, and it is closed
 * when late, replaced, sent something that is not node-link/2, or when Fleet shuts down.
 */
import { keyFromPem, newKeyPem, newNonce, signedText, type SigningKey } from '@flowbench/fleet';
import { CONTRACT_HEADER, FLEET_API_CONTRACT, NODE_LINK_CONTRACT, NODE_LINK_PATH, type FleetMachineList } from '@flowbench/contracts';
import { connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { CLOSE, NODE_LINK_FRAME_BYTES, startFleet, tokens, type FleetDeps, type LinkRecord, type RunningFleet } from '../src/index.js';
import { ENGINE_TOKEN, GATEWAY_TOKEN, Seen, enrolled, headers, tmp } from './support.js';

const t = tokens(GATEWAY_TOKEN, ENGINE_TOKEN);
if (!t.ok) throw new Error(t.error.message);

const T0 = Date.parse('2026-12-09T14:00:00.000Z');
let now = T0;
let fleet: RunningFleet;
const reports: string[] = [];
/** What Fleet kept from its links, as it signals them. */
let kept = new Seen<LinkRecord>();

const start = (over: Partial<FleetDeps> = {}) => startFleet({ dataDir: tmp(), host: '127.0.0.1', port: 0 }, { tokens: t.value, now: () => now, report: (what) => reports.push(what), kept: kept.push, ...over });

beforeEach(async () => {
  now = T0;
  reports.length = 0;
  kept = new Seen<LinkRecord>();
  fleet = await start();
});
afterEach(async () => {
  await fleet.close();
});

const wsUrl = (f: RunningFleet, path: string): string => `${f.url.replace(/^http/u, 'ws')}${path}`;
const LINK_HEADERS = { [CONTRACT_HEADER]: NODE_LINK_CONTRACT };

/** A WebSocket with its messages queued and its close awaited. */
interface Link {
  ws: WebSocket;
  next(): Promise<unknown>;
  closed: Promise<{ code: number; reason: string }>;
}

function dial(f: RunningFleet = fleet, h: Record<string, string> = LINK_HEADERS): Promise<Link> {
  const ws = new WebSocket(wsUrl(f, NODE_LINK_PATH), { headers: h });
  const queue: unknown[] = [];
  const waiting: ((m: unknown) => void)[] = [];
  ws.on('message', (data) => {
    const m: unknown = JSON.parse((data as Buffer).toString('utf8'));
    const w = waiting.shift();
    if (w !== undefined) w(m);
    else queue.push(m);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on('close', (code, reason) => { resolve({ code, reason: String(reason) }); }));
  const link: Link = { ws, closed, next: () => (queue.length > 0 ? Promise.resolve(queue.shift()) : new Promise((resolve) => waiting.push(resolve))) };
  return new Promise((resolve, reject) => {
    ws.once('open', () => { resolve(link); });
    ws.once('error', reject);
  });
}

const hello = (key: SigningKey, slots = 2) => ({ type: 'hello', publicKey: key.publicKeyPem, slots, harnesses: [{ id: 'claude', installed: true, signedIn: 'signed-in' }], nonce: newNonce() });

/** Dials and completes the handshake as `key`. */
async function linked(key: SigningKey, f: RunningFleet = fleet, slots = 2): Promise<Link> {
  const l = await dial(f);
  l.ws.send(JSON.stringify(hello(key, slots)));
  const c = (await l.next()) as { type: string; challenge: string };
  expect(c.type).toBe('challenge');
  l.ws.send(JSON.stringify({ type: 'challenge-reply', signature: key.sign(signedText({ role: 'node', challenge: c.challenge })) }));
  expect(await l.next()).toEqual({ type: 'welcome', machine: key.id });
  return l;
}

const machines = async (f: RunningFleet = fleet): Promise<FleetMachineList['machines']> => ((await (await fetch(`${f.url}/v1/machines`, { headers: headers(GATEWAY_TOKEN) })).json()) as FleetMachineList).machines;

/** Waits until Fleet has kept a heartbeat from `machine`. */
const heartbeatKept = (machine: string, from = kept.all.length): Promise<LinkRecord> => kept.next((r) => r.kind === 'heartbeat' && r.machine === machine, from);

interface Refused { status: number; statusMessage: string; contract: string | undefined; body: { code: string; message: string } }

/** An upgrade Fleet refuses: the raw status line, the contract header and the body. */
function refusedUpgrade(path: string, h: Record<string, string>): Promise<Refused> {
  const ws = new WebSocket(wsUrl(fleet, path), { headers: h });
  return new Promise((resolve, reject) => {
    ws.on('open', () => { reject(new Error('the upgrade was taken')); });
    ws.on('error', () => undefined);
    ws.on('unexpected-response', (req, res) => {
      let text = '';
      res.on('data', (c: Buffer) => { text += c.toString('utf8'); });
      res.on('end', () => {
        const c = res.headers[CONTRACT_HEADER];
        resolve({ status: res.statusCode ?? 0, statusMessage: res.statusMessage ?? '', contract: typeof c === 'string' ? c : undefined, body: JSON.parse(text) as Refused['body'] });
        req.destroy();
      });
    });
  });
}

describe('the link', () => {
  it('takes no token: an enrolled node links, and its heartbeat shows on GET /v1/machines', async () => {
    const key = await enrolled(fleet.url);
    const before = await machines();
    expect(before).toMatchObject([{ id: key.id, status: 'offline', slots: 0, busy: 0, graceSeconds: 120, harnesses: [] }]);
    expect(before[0]?.lastSeen).toBeUndefined();
    const l = await linked(key, fleet, 3);
    now = T0 + 5000;
    const beat = heartbeatKept(key.id);
    l.ws.send(JSON.stringify({ type: 'heartbeat', slotsUsed: 1, cpuFree: 0.5, memoryFreeMb: 1000, diskFreeMb: 2000 }));
    await beat;
    expect(await machines()).toEqual([{
      id: key.id, name: 'build-01', enrolledAt: '2026-12-09T14:00:00.000Z', status: 'online', lastSeen: '2026-12-09T14:00:05.000Z',
      slots: 3, busy: 1, slotsOffered: 3, graceSeconds: 120, cpuFree: 0.5, memoryFreeMb: 1000, diskFreeMb: 2000,
      harnesses: [{ id: 'claude', installed: true, signedIn: 'signed-in' }],
    }]);
    l.ws.close();
  });

  it('refuses a hello from a key that is not enrolled, and closes', async () => {
    const l = await dial();
    l.ws.send(JSON.stringify(hello(keyFromPem(newKeyPem()))));
    expect(await l.next()).toMatchObject({ type: 'refused', reason: expect.stringMatching(/not enrolled/u) as unknown });
    expect(await l.closed).toEqual({ code: CLOSE.refused, reason: 'refused' });
  });

  it('refuses a frame that is not JSON, or binary, and closes; an oversize frame is closed by its bound', async () => {
    for (const send of [(ws: WebSocket) => { ws.send('not json'); }, (ws: WebSocket) => { ws.send(Buffer.from('{}'), { binary: true }); }]) {
      const l = await dial();
      send(l.ws);
      expect(await l.next()).toMatchObject({ type: 'refused', reason: expect.stringMatching(/not node-link\/2/u) as unknown });
      expect((await l.closed).code).toBe(CLOSE.refused);
    }
    const big = await dial();
    big.ws.send('x'.repeat(NODE_LINK_FRAME_BYTES + 1));
    expect((await big.closed).code).toBe(1009);
  });

  it('closes a link not welcomed within the handshake time', async () => {
    const f = await start({ handshakeMs: 50 });
    try {
      const l = await dial(f);
      expect(await l.closed).toEqual({ code: CLOSE.late, reason: 'The handshake did not finish in time.' });
      // a welcomed link is not closed by the timer
      const key = await enrolled(f.url);
      const ok = await linked(key, f);
      // a link opened later is closed late; by then the welcomed one's time has long passed
      expect((await (await dial(f)).closed).code).toBe(CLOSE.late);
      expect(ok.ws.readyState).toBe(WebSocket.OPEN);
      ok.ws.close();
    } finally {
      await f.close();
    }
  });

  it('keeps one link per machine: a newer one closes the older with 4000, and stays registered after the older closes', async () => {
    const key = await enrolled(fleet.url);
    const first = await linked(key);
    const second = await linked(key);
    expect(await first.closed).toEqual({ code: CLOSE.replaced, reason: 'A newer link for this machine opened.' });
    // the first's close did not clear the second: its heartbeat still lands
    now = T0 + 20_000;
    const beat = heartbeatKept(key.id);
    second.ws.send(JSON.stringify({ type: 'heartbeat', slotsUsed: 0 }));
    await beat;
    expect((await machines())[0]?.lastSeen).toBe('2026-12-09T14:00:20.000Z');
    second.ws.close();
    await second.closed;
    // and a third link for it, after the second closed, replaces nothing
    const third = await linked(key);
    third.ws.close();
    expect((await third.closed).code).toBe(1005);
  });

  it('reports and closes a link whose record cannot be kept', async () => {
    const key = await enrolled(fleet.url);
    const l = await linked(key);
    // a heartbeat the store refuses to keep (R4): an impossible clock
    now = -1;
    l.ws.send(JSON.stringify({ type: 'heartbeat', slotsUsed: 0 }));
    expect(await l.closed).toEqual({ code: CLOSE.fault, reason: 'Fleet could not keep what this link said.' });
    expect(reports).toEqual(['node link: keeping what the node said']);
  });

  it('ends open links when Fleet closes', async () => {
    const f = await start();
    const key = await enrolled(f.url);
    const l = await linked(key, f);
    const pending = await dial(f);
    await f.close();
    expect((await l.closed).code).toBe(1006);
    expect((await pending.closed).code).toBe(1006);
  });
});

describe('upgrades, in the door\'s order (FL5, ADR-0059)', () => {
  const plain = async (path: string): Promise<Refused> => {
    const r = await fetch(`${fleet.url}${path}`);
    return { status: r.status, statusMessage: r.statusText, contract: r.headers.get(CONTRACT_HEADER) ?? undefined, body: (await r.json()) as Refused['body'] };
  };

  it('answers a tokenless upgrade to another path with exactly 401 (not 422), as a plain tokenless GET is answered', async () => {
    const up = await refusedUpgrade('/v1/nope', {});
    expect(up.status).toBe(401);
    expect(up.statusMessage).toBe('Unauthorized');
    expect(up.body).toEqual({ code: 'refused', message: 'Sign in: Fleet answers only the Gateway and the engine.', retryable: false });
    const get = await plain('/v1/nope');
    expect({ status: up.status, code: up.body.code, message: up.body.message, contract: up.contract }).toEqual({ status: get.status, code: get.body.code, message: get.body.message, contract: get.contract });
  });

  it('answers a tokenless upgrade to a known route or to a probe with 401 too, never 404', async () => {
    for (const path of ['/v1/machines', '/livez', '/readyz']) {
      const up = await refusedUpgrade(path, { [CONTRACT_HEADER]: FLEET_API_CONTRACT });
      expect(up.status, path).toBe(401);
      expect(up.body.code, path).toBe('refused');
      expect(up.contract, path).toBe(FLEET_API_CONTRACT);
    }
  });

  it('answers an upgrade with a known token: the contract first (400), then 404, since no route takes one', async () => {
    const nf = await refusedUpgrade('/v1/nope', { authorization: `Bearer ${GATEWAY_TOKEN}`, [CONTRACT_HEADER]: FLEET_API_CONTRACT });
    expect(nf).toMatchObject({ status: 404, statusMessage: 'Not Found', contract: FLEET_API_CONTRACT, body: { code: 'not_found', message: 'There is nothing at GET /v1/nope.' } });
    const missing = await refusedUpgrade('/v1/nope', { authorization: `Bearer ${ENGINE_TOKEN}` });
    expect(missing).toMatchObject({ status: 400, statusMessage: 'Bad Request', contract: FLEET_API_CONTRACT, body: { code: 'incompatible', message: `Name your contract in the ${CONTRACT_HEADER} header; Fleet speaks ${FLEET_API_CONTRACT}.` } });
  });

  it('refuses a link upgrade with no contract, another major, or another contract with 400 incompatible, naming node-link', async () => {
    const missing = await refusedUpgrade(NODE_LINK_PATH, {});
    expect(missing).toMatchObject({ status: 400, statusMessage: 'Bad Request', contract: NODE_LINK_CONTRACT, body: { code: 'incompatible', message: `Name your contract in the ${CONTRACT_HEADER} header; Fleet speaks ${NODE_LINK_CONTRACT}.` } });
    const major = await refusedUpgrade(NODE_LINK_PATH, { [CONTRACT_HEADER]: 'node-link/3.0' });
    expect(major).toMatchObject({ status: 400, contract: NODE_LINK_CONTRACT, body: { code: 'incompatible', message: 'The node agent speaks node-link 3, Fleet speaks 2: restart Fleet so both run the same FlowBench version.' } });
    const other = await refusedUpgrade(NODE_LINK_PATH, { [CONTRACT_HEADER]: FLEET_API_CONTRACT });
    expect(other).toMatchObject({ status: 400, contract: NODE_LINK_CONTRACT, body: { code: 'incompatible' } });
  });

  it('keeps serving when a peer resets during a refused upgrade: tokenless to another path, or a link upgrade with no contract', async () => {
    const resetDuring = (path: string): Promise<void> => new Promise((resolve, reject) => {
      const { port } = new URL(fleet.url);
      const s = connect(Number(port), '127.0.0.1', () => {
        s.write(`GET ${path} HTTP/1.1\r\nHost: fleet\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`, () => { s.resetAndDestroy(); });
      });
      s.on('error', reject);
      s.on('close', () => { resolve(); });
    });
    for (let i = 0; i < 25; i += 1) {
      await resetDuring('/v1/nope');
      await resetDuring(NODE_LINK_PATH);
    }
    expect((await fetch(`${fleet.url}/livez`)).status).toBe(200);
    expect(reports).toEqual([]);
  });

  it('answers a plain request to the link path at the door: 401 without a token, 404 with one', async () => {
    expect((await fetch(`${fleet.url}${NODE_LINK_PATH}`)).status).toBe(401);
    expect((await fetch(`${fleet.url}${NODE_LINK_PATH}`, { headers: headers(GATEWAY_TOKEN) })).status).toBe(404);
  });
});
