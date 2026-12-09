/**
 * Enrolment over real HTTP (FLOW-5, ADR-0065): the Gateway gets a one-time code; a node redeems it
 * on the open route with its public key and a nonce, and gets its id, Fleet's key and Fleet's
 * signature over its nonce. The clock is injected; the keys are real.
 */
import { generateKeyPairSync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyFromPem, machineIdOf, newKeyPem, newNonce, signedText, verifyChallenge } from '@flowbench/fleet';
import { CONTRACT_HEADER, FLEET_API_CONTRACT, readAnswer, readCommand, FleetEnrolAnswer, FleetEnrolCode } from '@flowbench/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CODE_REFUSED, ENROL_BODY_BYTES, splitCode, startFleet, tokens, type RunningFleet } from '../src/index.js';
import { openStore } from '../src/store.js';
import { ENGINE_TOKEN, GATEWAY_TOKEN, headers, tmp } from './support.js';

const t = tokens(GATEWAY_TOKEN, ENGINE_TOKEN);
if (!t.ok) throw new Error(t.error.message);

const T0 = Date.parse('2026-12-06T12:00:00.000Z');
const MINUTE = 60_000;
let now = T0;
let dir: string;
let fleet: RunningFleet;
const reports: { what: string; error: unknown }[] = [];

beforeEach(async () => {
  now = T0;
  reports.length = 0;
  dir = tmp();
  fleet = await startFleet({ dataDir: dir, host: '127.0.0.1', port: 0 }, { tokens: t.value, now: () => now, report: (what, error) => reports.push({ what, error }) });
});
afterEach(async () => {
  await fleet.close();
});

async function newCode(name = 'build-01'): Promise<FleetEnrolCode> {
  const r = await fetch(`${fleet.url}/v1/enrol/code`, { method: 'POST', headers: headers(GATEWAY_TOKEN), body: JSON.stringify({ name }) });
  expect(r.status).toBe(200);
  const a = readAnswer(FleetEnrolCode, await r.json());
  if (!a.ok) throw new Error(a.error.message);
  return a.value;
}

/** POST /v1/enrol with no token, as a node does. */
const enrol = (body: unknown, raw?: string) => fetch(`${fleet.url}/v1/enrol`, { method: 'POST', headers: headers(undefined), body: raw ?? JSON.stringify(body) });
const node = () => keyFromPem(newKeyPem());

describe('POST /v1/enrol/code (the Gateway)', () => {
  it("gives a single-use code carrying Fleet's fingerprint, for 15 minutes, with the command to run", async () => {
    const c = await newCode();
    const parts = splitCode(c.code);
    expect(parts?.fingerprint).toBe(fleet.fingerprint);
    expect(c.fingerprint).toBe(fleet.fingerprint);
    expect(c.fingerprint).toBe(machineIdOf(keyFromPem(readFileSync(join(dir, 'fleet.key'), 'utf8')).publicKeyPem));
    expect(c.expiresAt).toBe(new Date(T0 + 15 * MINUTE).toISOString());
    expect(c.command).toBe(`flowbench-node enrol ${fleet.url} ${c.code}`);
  });

  it('refuses a request that is not { name }', async () => {
    for (const body of ['{}', '{"name":""}', '{"name":"x","extra":1}', 'not json']) {
      const r = await fetch(`${fleet.url}/v1/enrol/code`, { method: 'POST', headers: headers(GATEWAY_TOKEN), body });
      expect(r.status, body).toBe(400);
    }
    const big = await fetch(`${fleet.url}/v1/enrol/code`, { method: 'POST', headers: headers(GATEWAY_TOKEN), body: JSON.stringify({ name: 'x'.repeat(ENROL_BODY_BYTES) }) });
    expect(big.status).toBe(413);
  });
});

describe('POST /v1/enrol (open: the code is the credential)', () => {
  it("enrols a node with no token: its id is its key's hash, and Fleet signs its nonce", async () => {
    const c = await newCode();
    const k = node();
    const nonce = newNonce();
    const r = await enrol({ code: c.code, publicKey: k.publicKeyPem, nonce });
    expect(r.status).toBe(200);
    const a = readCommand(FleetEnrolAnswer, await r.json());
    if (!a.ok) throw new Error(a.error.message);
    expect(a.value.machine).toBe(machineIdOf(k.publicKeyPem));
    expect(machineIdOf(a.value.fleetPublicKey)).toBe(fleet.fingerprint);
    expect(verifyChallenge(a.value.fleetPublicKey, signedText({ role: 'fleet', nonce }), a.value.fleetSignature)).toBe(true);
    expect(verifyChallenge(a.value.fleetPublicKey, signedText({ role: 'fleet', nonce: newNonce() }), a.value.fleetSignature)).toBe(false);
  });

  it('takes a code once: a second redeem is refused', async () => {
    const c = await newCode();
    expect((await enrol({ code: c.code, publicKey: node().publicKeyPem, nonce: newNonce() })).status).toBe(200);
    const again = await enrol({ code: c.code, publicKey: node().publicKeyPem, nonce: newNonce() });
    expect(again.status).toBe(403);
    expect(await again.json()).toMatchObject({ code: 'refused', message: CODE_REFUSED });
  });

  it('takes a code at exactly 15 minutes, and refuses it 1 ms later', async () => {
    const a = await newCode();
    const b = await newCode();
    now = T0 + 15 * MINUTE;
    expect((await enrol({ code: a.code, publicKey: node().publicKeyPem, nonce: newNonce() })).status).toBe(200);
    now = T0 + 15 * MINUTE + 1;
    const late = await enrol({ code: b.code, publicKey: node().publicKeyPem, nonce: newNonce() });
    expect(late.status).toBe(403);
    expect(reports.at(-1)).toEqual({ what: 'POST /v1/enrol refused', error: 'the code is expired' });
  });

  it('answers wrong, used, expired and malformed codes with the same bytes, and logs the reason, never the code', async () => {
    const used = await newCode();
    expect((await enrol({ code: used.code, publicKey: node().publicKeyPem, nonce: newNonce() })).status).toBe(200);
    const expired = await newCode();
    const wrong = `${'A'.repeat(16)}.${fleet.fingerprint}`;
    const texts: string[] = [];
    for (const code of [wrong, used.code, 'no-dot-here', `.${fleet.fingerprint}`, `bad!secret.${fleet.fingerprint}`]) {
      const r = await enrol({ code, publicKey: node().publicKeyPem, nonce: newNonce() });
      expect(r.status, code).toBe(403);
      texts.push(await r.text());
    }
    now = T0 + 16 * MINUTE;
    const r = await enrol({ code: expired.code, publicKey: node().publicKeyPem, nonce: newNonce() });
    texts.push(await r.text());
    expect(new Set(texts).size).toBe(1);
    expect(reports.map((x) => x.error)).toEqual(['the code is wrong', 'the code is used', 'the code is not <secret>.<fingerprint>', 'the code is not <secret>.<fingerprint>', 'the code is not <secret>.<fingerprint>', 'the code is expired']);
    expect(JSON.stringify(reports)).not.toContain(used.code.split('.')[0]);
  });

  it("refuses a code for another Fleet's fingerprint, and does not spend it", async () => {
    const c = await newCode();
    const parts = splitCode(c.code);
    if (parts === undefined) throw new Error('no code');
    const r = await enrol({ code: `${parts.secret}.${'0'.repeat(64)}`, publicKey: node().publicKeyPem, nonce: newNonce() });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ code: 'refused', message: expect.stringContaining('for another Fleet') as unknown });
    expect((await enrol({ code: c.code, publicKey: node().publicKeyPem, nonce: newNonce() })).status).toBe(200);
  });

  it('keeps no code in any file of its data folder, only its hash', async () => {
    const c = await newCode();
    const secret = splitCode(c.code)?.secret ?? '';
    expect(secret.length).toBeGreaterThan(10);
    await fleet.close();
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).includes(secret), f).toBe(false);
    fleet = await startFleet({ dataDir: dir, host: '127.0.0.1', port: 0 }, { tokens: t.value, now: () => now, report: () => undefined });
  });

  it('refuses a key that is not Ed25519, malformed JSON, a missing or bad nonce, an unknown field and a body over 8 KiB', async () => {
    const c = await newCode();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const pem = node().publicKeyPem;
    const cases: [string, unknown, string | undefined][] = [
      ['rsa', { code: c.code, publicKey: rsa, nonce: newNonce() }, undefined],
      ['not a key', { code: c.code, publicKey: 'hello', nonce: newNonce() }, undefined],
      ['json', undefined, '{"code":'],
      ['no nonce', { code: c.code, publicKey: pem }, undefined],
      ['short nonce', { code: c.code, publicKey: pem, nonce: 'abc' }, undefined],
      ['nonce with :', { code: c.code, publicKey: pem, nonce: `${'a'.repeat(30)}:` }, undefined],
      ['unknown field', { code: c.code, publicKey: pem, nonce: newNonce(), token: 'x' }, undefined],
    ];
    for (const [name, body, raw] of cases) {
      const r = await enrol(body, raw);
      expect(r.status, name).toBe(400);
      expect(await r.json(), name).toMatchObject({ code: 'invalid' });
    }
    const big = await enrol(undefined, JSON.stringify({ code: c.code, publicKey: 'x'.repeat(ENROL_BODY_BYTES), nonce: newNonce() }));
    expect(big.status).toBe(413);
    // none of those spent the code
    expect((await enrol({ code: c.code, publicKey: pem, nonce: newNonce() })).status).toBe(200);
  });

  it('lets exactly one of two concurrent redeems of one code through', async () => {
    const c = await newCode();
    const rs = await Promise.all([enrol({ code: c.code, publicKey: node().publicKeyPem, nonce: newNonce() }), enrol({ code: c.code, publicKey: node().publicKeyPem, nonce: newNonce() })]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 403]);
  });

  it('keeps the id when the same key enrols again with a fresh code, and takes the new name', async () => {
    const k = node();
    const first = await enrol({ code: (await newCode('old-name')).code, publicKey: k.publicKeyPem, nonce: newNonce() });
    now = T0 + MINUTE;
    const second = await enrol({ code: (await newCode('new-name')).code, publicKey: k.publicKeyPem.replace(/\n/g, '\r\n'), nonce: newNonce() });
    const a = (await first.json()) as { machine: string };
    const b = (await second.json()) as { machine: string };
    expect(b.machine).toBe(a.machine);
    await fleet.close();
    const store = openStore(dir);
    expect(store.machine(a.machine)).toMatchObject({ id: a.machine, name: 'new-name', enrolledAt: new Date(T0).toISOString() });
    store.close();
    fleet = await startFleet({ dataDir: dir, host: '127.0.0.1', port: 0 }, { tokens: t.value, now: () => now, report: () => undefined });
  });

  it('names its contract on the answer', async () => {
    const r = await enrol({ code: (await newCode()).code, publicKey: node().publicKeyPem, nonce: newNonce() });
    expect(r.headers.get(CONTRACT_HEADER)).toBe(FLEET_API_CONTRACT);
  });
});

describe('splitCode', () => {
  it('splits at the last dot, and refuses anything not <base64url>.<64 hex>', () => {
    const fp = 'ab'.repeat(32);
    expect(splitCode(`abc_-D.${fp}`)).toEqual({ secret: 'abc_-D', fingerprint: fp });
    for (const bad of ['', fp, `.${fp}`, `a.b.${fp}`, `abc.${fp.toUpperCase()}`, `abc.${fp}0`, 'abc.']) expect(splitCode(bad), bad).toBeUndefined();
  });
});
