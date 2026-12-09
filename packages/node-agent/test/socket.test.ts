/**
 * `flowbench-node run` against a real Fleet (FLOW-6, ADR-0059, US-4): enrol, then run links; the
 * machine shows online with its slots, heartbeats move its last seen, it goes offline 30 s after
 * the node stops, it links again after Fleet restarts, and a refusal ends the run with no retry.
 */
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { loadIdentity, readPin, savePin, type FleetPin } from '../src/identity.js';
import { backoffMs, linkUrlOf, machineStats, runNode, type NodeRunDeps } from '../src/socket.js';
import { Seen, aFleet, codeFrom, machinesOf, tmp } from './support.js';

const T0 = Date.parse('2026-12-09T14:00:00.000Z');
let now = T0;
let fleet: Awaited<ReturnType<typeof aFleet>>;
beforeEach(async () => {
  now = T0;
  fleet = await aFleet(() => now);
});
afterEach(async () => {
  await fleet.close();
});

const FAST = { heartbeatMs: 20, backoff: { firstMs: 10, maxMs: 40 }, random: () => 0.5 };

/** An enrolled data folder for `f`. */
async function enrolledDir(f = fleet): Promise<string> {
  const dir = tmp();
  const code = await runCli(['enrol', f.url, await codeFrom(f), '--data-dir', dir], { env: {}, home: tmp, fetch, out: () => undefined, err: () => undefined });
  expect(code).toBe(0);
  return dir;
}

/** `flowbench-node run` in-process: its exit code to come, its lines, and how to stop it. */
function run(argv: string[]) {
  const stop = new AbortController();
  const out = new Seen<string>();
  const err: string[] = [];
  const code = runCli(['run', ...argv], { env: {}, home: tmp, fetch, out: out.push, err: (l) => err.push(l), signal: stop.signal, link: FAST });
  return { code, out, err, stop: () => { stop.abort(); } };
}

async function direct(dir: string, over: Partial<NodeRunDeps> = {}) {
  const pin = await readPin(dir);
  if (pin === undefined) throw new Error('no pin');
  const stop = new AbortController();
  const log = new Seen<string>();
  const end = runNode({ identity: await loadIdentity(dir), pin, info: { slots: 1, harnesses: [] }, stats: () => Promise.resolve({}), log: log.push, signal: stop.signal, ...FAST, ...over });
  return { end, log, stop: () => { stop.abort(); }, pin };
}

describe('flowbench-node run', () => {
  it('links after enrol: online with 2 slots by default, heartbeats move last seen, offline 30 s after it stops', async () => {
    const dir = await enrolledDir();
    const me = await loadIdentity(dir);
    const r = run(['--data-dir', dir]);
    await fleet.kept.next((k) => k.kind === 'linked');
    expect((await machinesOf(fleet))[0]).toMatchObject({ id: me.id, status: 'online', slots: 2, lastSeen: '2026-12-09T14:00:00.000Z' });
    // the machine's own figures travel in each heartbeat
    await fleet.kept.next((k) => k.kind === 'heartbeat' && k.heartbeat.memoryFreeMb !== undefined);
    now = T0 + 7000;
    await fleet.kept.next((k) => k.kind === 'heartbeat', fleet.kept.all.length);
    expect((await machinesOf(fleet))[0]?.lastSeen).toBe('2026-12-09T14:00:07.000Z');
    r.stop();
    expect(await r.code).toBe(0);
    expect(r.out.all[0]).toBe(`Linking machine ${me.id} to Fleet at ${fleet.url}, offering 2 slots.`);
    expect(r.out.all).toContain(`Linked to Fleet at ${fleet.url} as machine ${me.id}.`);
    expect(r.out.all.at(-1)).toBe('Stopped.');
    now = T0 + 7000 + 30_000;
    expect((await machinesOf(fleet))[0]?.status).toBe('online');
    now = T0 + 7000 + 31_000;
    expect((await machinesOf(fleet))[0]).toMatchObject({ status: 'offline', offlineSince: '2026-12-09T14:00:37.000Z' });
  });

  it('offers the slots --slots names', async () => {
    const dir = await enrolledDir();
    const r = run(['--data-dir', dir, '--slots', '3']);
    await fleet.kept.next((k) => k.kind === 'linked');
    expect((await machinesOf(fleet))[0]?.slots).toBe(3);
    r.stop();
    expect(await r.code).toBe(0);
  });

  it('links again after Fleet restarts on the same folder and port', async () => {
    const dir = await enrolledDir();
    const n = await direct(dir);
    await n.log.next((l) => l.startsWith('Linked'));
    const port = Number(new URL(fleet.url).port);
    await fleet.close();
    await n.log.next((l) => l.startsWith('The link to Fleet is down'));
    now = T0 + 60_000;
    fleet = await aFleet(() => now, { dir: fleet.dir, port });
    // the restarted Fleet keeps the new link, seen at its clock
    await fleet.kept.next((k) => k.kind === 'linked');
    expect((await machinesOf(fleet))[0]?.lastSeen).toBe('2026-12-09T14:01:00.000Z');
    expect(n.log.all.filter((l) => l.startsWith('Linked'))).toHaveLength(2);
    n.stop();
    expect(await n.end).toEqual({ kind: 'stopped' });
  });

  it('stops without retrying when Fleet refuses it: exit 1 with the reason', async () => {
    const dir = await enrolledDir();
    const other = await aFleet();
    try {
      const pin = await readPin(dir);
      if (pin === undefined) throw new Error('no pin');
      // the same Fleet key would be pinned, but this Fleet has never seen the machine
      const moved: FleetPin = { ...pin, url: other.url };
      await savePin(dir, moved);
      const r = run(['--data-dir', dir]);
      expect(await r.code).toBe(1);
      expect(r.err).toEqual([expect.stringMatching(/^Fleet refused this machine: This machine is not enrolled with this Fleet\..* The node stopped; it will not try again\.$/u)]);
      expect(r.out.all.some((l) => l.startsWith('The link to Fleet is down'))).toBe(false);
    } finally {
      await other.close();
    }
  });

  it('says what a refused upgrade said, and keeps trying until stopped', async () => {
    const answers = ['{"message":"Fleet is busy upgrading."}', 'not json'];
    const server = createServer((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(answers.shift() ?? '{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const dir = await enrolledDir();
      const pin = await readPin(dir);
      if (pin === undefined) throw new Error('no pin');
      await savePin(dir, { ...pin, url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}` });
      const m = await direct(dir);
      await m.log.next(() => true, 1);
      m.stop();
      expect(await m.end).toEqual({ kind: 'stopped' });
      expect(m.log.all[0]).toBe('The link to Fleet is down (Fleet answered 400: Fleet is busy upgrading.); trying again in 0.0 s.');
      expect(m.log.all[1]).toMatch(/^The link to Fleet is down \(Fleet answered 400: no reason given\)/u);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('retries a Fleet it cannot reach, and stops at once while waiting', async () => {
    const dir = await enrolledDir();
    const pin = await readPin(dir);
    if (pin === undefined) throw new Error('no pin');
    await savePin(dir, { ...pin, url: 'http://127.0.0.1:1' });
    const n = await direct(dir, { backoff: { firstMs: 60_000, maxMs: 60_000 } });
    await n.log.next();
    expect(n.log.all[0]).toMatch(/^The link to Fleet is down \(.*ECONNREFUSED.*\); trying again in 45\.0 s\.$/u);
    n.stop();
    expect(await n.end).toEqual({ kind: 'stopped' });
  });

  it('still beats when the machine\'s figures cannot be read', async () => {
    const dir = await enrolledDir();
    const n = await direct(dir, { stats: () => Promise.reject(new Error('no figures')) });
    await fleet.kept.next((k) => k.kind === 'linked');
    now = T0 + 3000;
    const beat = await fleet.kept.next((k) => k.kind === 'heartbeat', fleet.kept.all.length);
    expect(beat).toMatchObject({ heartbeat: { type: 'heartbeat', slotsUsed: 0 } });
    expect((await machinesOf(fleet))[0]?.lastSeen).toBe('2026-12-09T14:00:03.000Z');
    expect((await machinesOf(fleet))[0]?.memoryFreeMb).toBeUndefined();
    n.stop();
    await n.end;
  });

  it('is told when a newer link for its machine replaced it, and dials again with the default backoff', async () => {
    const dir = await enrolledDir();
    const pin = await readPin(dir);
    if (pin === undefined) throw new Error('no pin');
    const identity = await loadIdentity(dir);
    const stop = new AbortController();
    const log = new Seen<string>();
    // the defaults: a heartbeat every 10 s, 1 s to 30 s backoff, Math.random's jitter
    const older = runNode({ identity, pin, info: { slots: 1, harnesses: [] }, stats: () => Promise.resolve({}), log: log.push, signal: stop.signal });
    await log.next((l) => l.startsWith('Linked'));
    const newer = await direct(dir);
    expect(await log.next((l) => l.startsWith('The link to Fleet is down'))).toMatch(/^The link to Fleet is down \(closed 4000: A newer link for this machine opened\.\); trying again in (0\.[5-9]|1\.0) s\.$/u);
    stop.abort();
    newer.stop();
    expect(await older).toEqual({ kind: 'stopped' });
    expect(await newer.end).toEqual({ kind: 'stopped' });
  });

  it('ends a run with no signal on a refusal', async () => {
    const dir = await enrolledDir();
    const pin = await readPin(dir);
    if (pin === undefined) throw new Error('no pin');
    const other = await aFleet();
    try {
      const end = await runNode({ identity: await loadIdentity(dir), pin: { ...pin, url: other.url }, info: { slots: 1, harnesses: [] }, stats: () => Promise.resolve({}), log: () => undefined });
      expect(end).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/not enrolled with this Fleet/u) as unknown });
    } finally {
      await other.close();
    }
  });

  it('does not dial when stopped before it starts', async () => {
    const dir = await enrolledDir();
    const pin = await readPin(dir);
    if (pin === undefined) throw new Error('no pin');
    const stop = new AbortController();
    stop.abort();
    expect(await runNode({ identity: await loadIdentity(dir), pin, info: { slots: 1, harnesses: [] }, stats: () => Promise.resolve({}), log: () => undefined, signal: stop.signal })).toEqual({ kind: 'stopped' });
  });
});

describe('the link\'s parts', () => {
  it('maps http to ws and https to wss, at the link path', () => {
    expect(linkUrlOf('http://fleet.example:7433')).toBe('ws://fleet.example:7433/v1/node-link');
    expect(linkUrlOf('https://fleet.example/')).toBe('wss://fleet.example/v1/node-link');
    expect(linkUrlOf('https://fleet.example/fleet/')).toBe('wss://fleet.example/fleet/v1/node-link');
  });

  it('backs off from 1 s doubling to 30 s, with jitter between half and all of it', () => {
    const b = { firstMs: 1000, maxMs: 30_000 };
    expect([0, 1, 2, 5, 9].map((a) => backoffMs(a, b, () => 0))).toEqual([500, 1000, 2000, 15_000, 15_000]);
    expect(backoffMs(9, b, () => 0.999_999)).toBe(30_000);
  });

  it('reads the machine\'s free memory, free disk of the data folder, and idle CPU share in [0, 1]', async () => {
    const stats = machineStats(tmp());
    const s = await stats();
    expect(s.memoryFreeMb).toBeGreaterThan(0);
    expect(s.diskFreeMb).toBeGreaterThan(0);
    if (s.cpuFree !== undefined) {
      expect(s.cpuFree).toBeGreaterThanOrEqual(0);
      expect(s.cpuFree).toBeLessThanOrEqual(1);
    }
    expect((await machineStats(join(tmp(), 'gone'))()).diskFreeMb).toBeUndefined();
  });
});
