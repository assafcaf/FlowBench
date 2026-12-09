/**
 * The `node-link/2` handshake, Fleet's side (ADR-0065), message by message with real keys: an
 * enrolled key that signs the challenge is welcomed; anything else is refused and closed. The
 * node's side, wired back to back with this one, is proven in packages/node-agent/test/link.test.ts.
 */
import { generateKeyPairSync } from 'node:crypto';
import { keyFromPem, newKeyPem, newNonce, signedText, verifyChallenge, type SigningKey } from '@flowbench/fleet';
import { describe, expect, it } from 'vitest';
import { LINK_START, linkStep, type LinkDeps, type LinkState, type LinkStep } from '../src/nodelink.js';
import type { MachineRow } from '../src/store.js';

const fleetKey = keyFromPem(newKeyPem());
const node = keyFromPem(newKeyPem());
const enrolled: MachineRow = { id: node.id, name: 'build-01', publicKey: node.publicKeyPem, enrolledAt: '2026-12-06T12:00:00.000Z' };
const CHALLENGE = 'c'.repeat(43);
const deps: LinkDeps = { machine: (id) => (id === enrolled.id ? enrolled : undefined), key: fleetKey, challenge: () => CHALLENGE };

const hello = (k: SigningKey, nonce = newNonce()) => ({ type: 'hello', publicKey: k.publicKeyPem, slots: 2, harnesses: [{ id: 'claude', installed: true, signedIn: 'signed-in' }], nonce });
const reply = (k: SigningKey, text: string) => ({ type: 'challenge-reply', signature: k.sign(text) });
const heartbeat = { type: 'heartbeat', slotsUsed: 0 };

/** Runs `messages` through the machine from the start; every step taken. */
function run(...messages: unknown[]): LinkStep[] {
  const steps: LinkStep[] = [];
  let state: LinkState = LINK_START;
  for (const m of messages) {
    const s = linkStep(state, m, deps);
    steps.push(s);
    state = s.state;
  }
  return steps;
}
const last = (steps: LinkStep[]): LinkStep => {
  const s = steps.at(-1);
  if (s === undefined) throw new Error('no step');
  return s;
};
const refusedWith = (s: LinkStep, reason: RegExp) => {
  expect(s.state).toEqual({ kind: 'refused' });
  expect(s.close).toBe(true);
  expect(s.send).toHaveLength(1);
  expect(s.send[0]).toMatchObject({ type: 'refused', reason: expect.stringMatching(reason) as unknown });
};

describe("Fleet's side of the handshake", () => {
  it("challenges an enrolled key with its own signature over the node's nonce and the challenge, then welcomes a signed reply", () => {
    const nonce = newNonce();
    const [first, second] = run(hello(node, nonce), reply(node, signedText({ role: 'node', challenge: CHALLENGE })));
    expect(first?.state).toEqual({ kind: 'awaiting-reply', machine: enrolled, challenge: CHALLENGE, hello: { slots: 2, harnesses: [{ id: 'claude', installed: true, signedIn: 'signed-in' }] } });
    const challenge = first?.send[0];
    expect(challenge).toMatchObject({ type: 'challenge', challenge: CHALLENGE });
    if (challenge?.type !== 'challenge') throw new Error('no challenge');
    expect(verifyChallenge(fleetKey.publicKeyPem, signedText({ role: 'fleet', nonce, challenge: CHALLENGE }), challenge.fleetSignature)).toBe(true);
    // the welcome carries the hello's slots and harnesses for the socket layer to keep
    expect(second).toEqual({ state: { kind: 'linked', machine: node.id }, send: [{ type: 'welcome', machine: node.id }], close: false, record: { kind: 'linked', machine: node.id, hello: { slots: 2, harnesses: [{ id: 'claude', installed: true, signedIn: 'signed-in' }] } } });
  });

  it('makes a fresh challenge for each link by default', () => {
    const { challenge: _fixed, ...fresh } = deps;
    const a = linkStep(LINK_START, hello(node), fresh).send[0];
    const b = linkStep(LINK_START, hello(node), fresh).send[0];
    expect(a?.type === 'challenge' && b?.type === 'challenge' && a.challenge !== b.challenge).toBe(true);
  });

  it('refuses a key that is not enrolled, and one that is not Ed25519', () => {
    refusedWith(last(run(hello(keyFromPem(newKeyPem())))), /not enrolled with this Fleet/);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    refusedWith(last(run({ ...hello(node), publicKey: rsa })), /cannot be a machine's: .*Ed25519/);
  });

  it("refuses a reply signed by another key, over another challenge, or over Fleet's text instead of the node's", () => {
    const other = keyFromPem(newKeyPem());
    const nonce = newNonce();
    for (const r of [
      reply(other, signedText({ role: 'node', challenge: CHALLENGE })),
      reply(node, signedText({ role: 'node', challenge: 'd'.repeat(43) })),
      reply(node, signedText({ role: 'fleet', nonce, challenge: CHALLENGE })),
      { type: 'challenge-reply', signature: 'not base64 at all' },
    ]) refusedWith(last(run(hello(node, nonce), r)), /not signed by this machine's enrolled key/);
  });

  it('refuses a hello without a nonce by the schema', () => {
    const { nonce: _n, ...bare } = hello(node);
    refusedWith(last(run(bare)), /not node-link\/2.*nonce/);
    refusedWith(last(run('not an object')), /not node-link\/2/);
  });

  it('refuses messages out of order: a reply or heartbeat before hello, a second hello, a heartbeat before welcome', () => {
    const signed = reply(node, signedText({ role: 'node', challenge: CHALLENGE }));
    refusedWith(last(run(signed)), /Say hello first; this was challenge-reply/);
    refusedWith(last(run(heartbeat)), /Say hello first; this was heartbeat/);
    refusedWith(last(run(hello(node), hello(node))), /Answer the challenge first; this was hello/);
    refusedWith(last(run(hello(node), heartbeat)), /Answer the challenge first; this was heartbeat/);
    // nothing is kept for a refused step
    expect(last(run(hello(node), heartbeat)).record).toBeUndefined();
  });

  it('uses each challenge once: once linked, takes heartbeats, and refuses a second hello or a replayed reply', () => {
    const signed = reply(node, signedText({ role: 'node', challenge: CHALLENGE }));
    expect(last(run(hello(node), signed, heartbeat))).toEqual({ state: { kind: 'linked', machine: node.id }, send: [], close: false, record: { kind: 'heartbeat', machine: node.id, heartbeat } });
    const full = { type: 'heartbeat', slotsUsed: 1, cpuFree: 0.5, memoryFreeMb: 100, diskFreeMb: 200 };
    expect(last(run(hello(node), signed, heartbeat, full)).record).toEqual({ kind: 'heartbeat', machine: node.id, heartbeat: full });
    refusedWith(last(run(hello(node), signed, signed)), /already open; challenge-reply comes only once/);
    refusedWith(last(run(hello(node), signed, hello(node))), /already open; hello comes only once/);
  });

  it('stays refused, sending nothing more', () => {
    const steps = run(heartbeat, hello(node));
    expect(steps[1]).toEqual({ state: { kind: 'refused' }, send: [], close: true });
  });

  it('keeps a refusal within the contract\'s 500 characters', () => {
    const s = last(run({ type: 'hello', publicKey: 'x'.repeat(5000), slots: 'many', harnesses: 'none', nonce: '?', extra: 'y'.repeat(5000) }));
    expect(s.send[0]?.type === 'refused' && s.send[0].reason.length <= 500).toBe(true);
  });
});
