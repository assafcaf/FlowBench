/**
 * The `node-link/2` handshake, the node's side (FLOW-5, ADR-0058): a state machine with no
 * transport. `openLink` gives the hello with a fresh nonce; each message from Fleet goes through
 * `nodeStep`, which says what to send back and whether to close.
 *
 *   awaiting-challenge --challenge (signed by the pinned Fleet over our nonce)--> awaiting-welcome
 *   awaiting-welcome   --welcome (this machine's id)----------------------------> linked
 *   any other message, or refused from Fleet ---------------------------------> refused (final)
 *
 * The node checks Fleet before it signs anything: the challenge must carry Fleet's signature over
 * `fleet:<nonce>:<challenge>`, by the key whose fingerprint it pinned at enrolment, and over the
 * nonce of this connection, so an answer from an earlier one cannot be replayed. Over `ws://` this
 * proves both keys at the start of the link, not the link itself: only `wss://` stops a relay (FL9).
 *
 * This file is not one `check:standard` scans as a request door (REQUEST_DOORS): `FleetToNode`, which
 * it reads strictly, is marked a command in `node-link.ts`, and the contract tests prove it.
 */
import { machineIdOf, newNonce, signedText, verifyChallenge, type SigningKey } from '@flowbench/fleet';
import { FleetToNode, check, type FleetChallenge, type NodeChallengeReply, type NodeHandshake } from '@flowbench/contracts';
import type { FleetPin } from './identity.js';

export type NodeLinkState =
  | { kind: 'awaiting-challenge'; nonce: string }
  | { kind: 'awaiting-welcome' }
  | { kind: 'linked'; machine: string }
  | { kind: 'refused'; reason: string };

export interface NodeLinkStep {
  state: NodeLinkState;
  send: NodeChallengeReply[];
  close: boolean;
}

/** What the node tells Fleet about itself in its hello. */
export type NodeInfo = Pick<NodeHandshake, 'slots' | 'harnesses'>;

/** The first message on a connection, and the state that waits for Fleet's challenge. */
export function openLink(identity: SigningKey, info: NodeInfo, nonce: string = newNonce()): { state: NodeLinkState; hello: NodeHandshake } {
  return { state: { kind: 'awaiting-challenge', nonce }, hello: { type: 'hello', publicKey: identity.publicKeyPem, slots: info.slots, harnesses: info.harnesses, nonce } };
}

const refuse = (reason: string): NodeLinkStep => ({ state: { kind: 'refused', reason }, send: [], close: true });

/**
 * The reply to Fleet's challenge, or why the node will not give one: Fleet's key is not the one
 * pinned, or its signature is not over this connection's nonce and this challenge.
 */
export function answerChallenge(identity: SigningKey, pin: FleetPin, nonce: string, msg: FleetChallenge): { ok: true; reply: NodeChallengeReply } | { ok: false; reason: string } {
  if (machineIdOf(pin.fleetPublicKey) !== pin.fingerprint) return { ok: false, reason: "The pinned Fleet key does not match its fingerprint; enrol this machine again." };
  if (!verifyChallenge(pin.fleetPublicKey, signedText({ role: 'fleet', nonce, challenge: msg.challenge }), msg.fleetSignature)) {
    return { ok: false, reason: 'This is not the Fleet this machine enrolled with: its challenge is not signed by the pinned key over this connection.' };
  }
  return { ok: true, reply: { type: 'challenge-reply', signature: identity.sign(signedText({ role: 'node', challenge: msg.challenge })) } };
}

/** Applies one message from Fleet to `state`. */
export function nodeStep(state: NodeLinkState, message: unknown, identity: SigningKey, pin: FleetPin): NodeLinkStep {
  if (state.kind === 'refused') return { state, send: [], close: true };
  const m = check(FleetToNode, message);
  if (!m.ok) return refuse(`Fleet sent a message that is not node-link/2: ${m.error.message}`);
  if (m.value.type === 'refused') return refuse(`Fleet refused this machine: ${m.value.reason}`);
  switch (state.kind) {
    case 'awaiting-challenge': {
      if (m.value.type !== 'challenge') return refuse(`Fleet sent ${m.value.type} before its challenge.`);
      const a = answerChallenge(identity, pin, state.nonce, m.value);
      return a.ok ? { state: { kind: 'awaiting-welcome' }, send: [a.reply], close: false } : refuse(a.reason);
    }
    case 'awaiting-welcome':
      if (m.value.type !== 'welcome') return refuse(`Fleet sent ${m.value.type} where it should welcome this machine.`);
      if (m.value.machine !== identity.id) return refuse(`Fleet welcomed machine ${m.value.machine}, but this machine is ${identity.id}.`);
      return { state: { kind: 'linked', machine: m.value.machine }, send: [], close: false };
    case 'linked':
      return refuse(`Fleet sent ${m.value.type} on a link already open.`);
  }
}
