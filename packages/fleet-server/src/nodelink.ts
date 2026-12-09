/**
 * The `node-link/1` handshake, Fleet's side (FLOW-5, ADR-0058): a state machine with no transport.
 * Each message from the node goes through `linkStep`, which says what to send back and whether to
 * close. A node proves its enrolled key on every connection; there is no stored token.
 *
 *   awaiting-hello --hello (enrolled key)--> awaiting-reply --challenge-reply (signed)--> linked
 *         |                                        |                                       |
 *         +-- anything else ----------------------+-- anything else -----------------------+--> refused
 *
 * In `linked` only a heartbeat is taken; a second hello or reply is refused. `refused` is final.
 * Fleet signs `fleet:<nonce>:<challenge>` with its own key, so the node knows it reached the Fleet
 * it pinned; the node signs `node:<challenge>`. Over `ws://` this proves both keys at the start of
 * the link, not the link itself: only `wss://` stops a relay and keeps traffic secret (FL9).
 *
 * FLOW-6 hands off: the `ws` transport and the handshake's timeout; a heartbeat's liveness and
 * slots; and `NodeEnvelope`, which FLOW-6 reads strictly and must then mark a command (ADR-0055).
 * This file is not one `check:standard` scans as a request door (REQUEST_DOORS): the shapes it
 * reads strictly are marked commands in `node-link.ts`, and the contract tests prove it.
 */
import { KeyFault, machineIdOf, newChallenge, signedText, verifyChallenge, type SigningKey } from '@flowbench/fleet';
import { NodeChallengeReply, NodeHandshake, NodeHeartbeat, check, type FleetToNode } from '@flowbench/contracts';
import { z } from 'zod';
import type { MachineRow } from './store.js';

export type LinkState =
  | { kind: 'awaiting-hello' }
  | { kind: 'awaiting-reply'; machine: MachineRow; challenge: string }
  | { kind: 'linked'; machine: string }
  | { kind: 'refused' };

export interface LinkStep {
  state: LinkState;
  send: FleetToNode[];
  close: boolean;
}

export interface LinkDeps {
  /** The enrolled machine with this id, or undefined. */
  machine(id: string): MachineRow | undefined;
  /** Fleet's own key. */
  key: SigningKey;
  /** A fresh challenge (default: 32 random bytes). */
  challenge?: () => string;
}

/** Where every link starts. */
export const LINK_START: LinkState = { kind: 'awaiting-hello' };

const NodeToFleet = z.discriminatedUnion('type', [NodeHandshake, NodeChallengeReply, NodeHeartbeat]);
type NodeToFleet = z.infer<typeof NodeToFleet>;

const REASON_CHARS = 500;
const refuse = (reason: string): LinkStep => ({ state: { kind: 'refused' }, send: [{ type: 'refused', reason: reason.slice(0, REASON_CHARS) }], close: true });
const stay = (state: LinkState): LinkStep => ({ state, send: [], close: false });

/** Applies one message from the node to `state`. */
export function linkStep(state: LinkState, message: unknown, d: LinkDeps): LinkStep {
  if (state.kind === 'refused') return { state, send: [], close: true };
  const m = check(NodeToFleet, message);
  if (!m.ok) return refuse(`This message is not node-link/1: ${m.error.message}`);
  return apply(state, m.value, d);
}

function apply(state: Exclude<LinkState, { kind: 'refused' }>, m: NodeToFleet, d: LinkDeps): LinkStep {
  switch (state.kind) {
    case 'awaiting-hello':
      return m.type === 'hello' ? hello(m, d) : refuse(`Say hello first; this was ${m.type}.`);
    case 'awaiting-reply': {
      if (m.type !== 'challenge-reply') return refuse(`Answer the challenge first; this was ${m.type}.`);
      const signed = verifyChallenge(state.machine.publicKey, signedText({ role: 'node', challenge: state.challenge }), m.signature);
      if (!signed) return refuse("The challenge was not signed by this machine's enrolled key.");
      return { state: { kind: 'linked', machine: state.machine.id }, send: [{ type: 'welcome', machine: state.machine.id }], close: false };
    }
    case 'linked':
      // FLOW-6 takes the heartbeat's liveness and slots
      return m.type === 'heartbeat' ? stay(state) : refuse(`This link is already open; ${m.type} comes only once.`);
  }
}

function hello(m: NodeHandshake, d: LinkDeps): LinkStep {
  let id: string;
  try {
    id = machineIdOf(m.publicKey);
  } catch (e) {
    if (!(e instanceof KeyFault)) throw e;
    return refuse(`This key cannot be a machine's: ${e.message}`);
  }
  const machine = d.machine(id);
  if (machine === undefined) return refuse('This machine is not enrolled with this Fleet. Enrol it with flowbench-node enrol <fleet-url> <code>.');
  const challenge = (d.challenge ?? newChallenge)();
  const fleetSignature = d.key.sign(signedText({ role: 'fleet', nonce: m.nonce, challenge }));
  return { state: { kind: 'awaiting-reply', machine, challenge }, send: [{ type: 'challenge', challenge, fleetSignature }], close: false };
}
