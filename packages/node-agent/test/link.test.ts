/**
 * The handshake end to end in memory (ADR-0065): the node's state machine and Fleet's, wired back
 * to back, with real keys. The node checks Fleet before it signs anything.
 */
import { keyFromPem, newKeyPem, newNonce, signedText, type SigningKey } from '@flowbench/fleet';
import { LINK_START, linkStep, type LinkDeps, type LinkState } from '@flowbench/fleet-server';
import { describe, expect, it } from 'vitest';
import type { FleetPin } from '../src/identity.js';
import { answerChallenge, nodeStep, openLink, type NodeLinkState } from '../src/link.js';

const fleetKey = keyFromPem(newKeyPem());
const node = keyFromPem(newKeyPem());
const pin: FleetPin = { url: 'http://fleet.example:7433', fingerprint: fleetKey.id, fleetPublicKey: fleetKey.publicKeyPem, machine: node.id };
const info = { slots: 2, harnesses: [{ id: 'claude' as const, installed: true, signedIn: 'signed-in' as const }] };
const enrolledAs = (k: SigningKey) => ({ id: k.id, name: 'build-01', publicKey: k.publicKeyPem, enrolledAt: '2026-12-06T12:00:00.000Z' });
const fleetDeps = (key: SigningKey, enrolled: SigningKey[] = [node]): LinkDeps => ({ key, machine: (id) => enrolled.map(enrolledAs).find((m) => m.id === id) });

/** Runs a whole handshake: the node's last state, and Fleet's. */
function handshake(me: SigningKey, fleet: LinkDeps): { node: NodeLinkState; fleet: LinkState } {
  const opened = openLink(me, info);
  let n = opened.state;
  let f = linkStep(LINK_START, opened.hello, fleet);
  // bounded: a handshake is at most three exchanges
  for (let i = 0; i < 3 && f.send.length > 0; i += 1) {
    let reply: unknown;
    for (const m of f.send) {
      const s = nodeStep(n, m, me, pin);
      n = s.state;
      reply = s.send[0];
    }
    if (reply === undefined) break;
    f = linkStep(f.state, reply, fleet);
  }
  return { node: n, fleet: f.state };
}

describe('the handshake, node and Fleet back to back', () => {
  it('links an enrolled node to the Fleet it pinned', () => {
    expect(handshake(node, fleetDeps(fleetKey))).toEqual({ node: { kind: 'linked', machine: node.id }, fleet: { kind: 'linked', machine: node.id } });
  });

  it('is refused by Fleet when the node is not enrolled', () => {
    const r = handshake(keyFromPem(newKeyPem()), fleetDeps(fleetKey));
    expect(r.fleet).toEqual({ kind: 'refused' });
    expect(r.node).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/^Fleet refused this machine: This machine is not enrolled/) as unknown });
  });

  it('refuses an impostor Fleet with another key: the node never signs its challenge', () => {
    const impostor = keyFromPem(newKeyPem());
    const r = handshake(node, fleetDeps(impostor));
    expect(r.node).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/not the Fleet this machine enrolled with/) as unknown });
    expect(r.fleet.kind).toBe('awaiting-reply');
  });
});

describe("the node's checks", () => {
  const challenge = 'c'.repeat(43);
  const nonce = newNonce();
  const signed = (n: string, c: string) => fleetKey.sign(signedText({ role: 'fleet', nonce: n, challenge: c }));
  const start: NodeLinkState = { kind: 'awaiting-challenge', nonce };

  it('answers a challenge Fleet signed over this nonce and challenge, with its signature over node:<challenge>', () => {
    const s = nodeStep(start, { type: 'challenge', challenge, fleetSignature: signed(nonce, challenge) }, node, pin);
    expect(s.state).toEqual({ kind: 'awaiting-welcome' });
    expect(s.send).toEqual([{ type: 'challenge-reply', signature: node.sign(signedText({ role: 'node', challenge })) }]);
  });

  it('refuses a challenge with no fleetSignature', () => {
    expect(nodeStep(start, { type: 'challenge', challenge }, node, pin)).toMatchObject({ state: { kind: 'refused', reason: expect.stringMatching(/not node-link\/2/) as unknown }, send: [], close: true });
  });

  it('refuses a fleetSignature over another nonce (a replay from an earlier connection) or another challenge', () => {
    for (const fleetSignature of [signed(newNonce(), challenge), signed(nonce, 'd'.repeat(43)), fleetKey.sign(signedText({ role: 'fleet', nonce }))]) {
      const a = answerChallenge(node, pin, nonce, { type: 'challenge', challenge, fleetSignature });
      expect(a).toEqual({ ok: false, reason: expect.stringMatching(/not signed by the pinned key over this connection/) as unknown });
    }
  });

  it('refuses a pin whose key does not match its fingerprint', () => {
    const other = keyFromPem(newKeyPem());
    const a = answerChallenge(node, { ...pin, fleetPublicKey: other.publicKeyPem }, nonce, { type: 'challenge', challenge, fleetSignature: signed(nonce, challenge) });
    expect(a).toMatchObject({ ok: false, reason: expect.stringMatching(/does not match its fingerprint/) as unknown });
  });

  it('refuses Fleet out of order, a welcome for another machine, and anything once linked or refused', () => {
    const refused = (s: { state: NodeLinkState }, r: RegExp) => {
      expect(s.state).toMatchObject({ kind: 'refused', reason: expect.stringMatching(r) as unknown });
    };
    refused(nodeStep(start, { type: 'welcome', machine: node.id }, node, pin), /welcome before its challenge/);
    refused(nodeStep({ kind: 'awaiting-welcome' }, { type: 'challenge', challenge, fleetSignature: signed(nonce, challenge) }, node, pin), /challenge where it should welcome/);
    refused(nodeStep({ kind: 'awaiting-welcome' }, { type: 'welcome', machine: 'e'.repeat(64) }, node, pin), /welcomed machine e+, but this machine is/);
    refused(nodeStep({ kind: 'linked', machine: node.id }, { type: 'welcome', machine: node.id }, node, pin), /on a link already open/);
    const done: NodeLinkState = { kind: 'refused', reason: 'before' };
    expect(nodeStep(done, { type: 'welcome', machine: node.id }, node, pin)).toEqual({ state: done, send: [], close: true });
  });

  it('opens each link with a fresh nonce, naming its key, slots and harnesses', () => {
    const a = openLink(node, info);
    const b = openLink(node, info);
    expect(a.hello).toMatchObject({ type: 'hello', publicKey: node.publicKeyPem, slots: 2, harnesses: info.harnesses });
    expect(a.hello.nonce).not.toBe(b.hello.nonce);
    expect(a.state).toEqual({ kind: 'awaiting-challenge', nonce: a.hello.nonce });
  });
});
