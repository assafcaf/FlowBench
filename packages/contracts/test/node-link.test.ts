import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NODE_LINK_CONTRACT, NODE_LINK_SERVICE, NodeHandshake, NodeChallengeReply, NodeHeartbeat, NodeEnvelope, FleetToNode, NODE_HEARTBEAT_SECONDS, NODE_LINK_PATH, readEvent, readCommand, parseVersion, tolerant } from '../src/index.js';

const NONCE = 'n'.repeat(43);

describe('node-link/2', () => {
  it('names itself as a service contract, with a heartbeat every 10 s', () => {
    expect(parseVersion(NODE_LINK_CONTRACT)).toMatchObject({ service: NODE_LINK_SERVICE, major: 2 });
    expect(NODE_HEARTBEAT_SECONDS).toBe(10);
    expect(NODE_LINK_PATH).toBe('/v1/node-link');
  });

  it('opens with the public key, slots and harnesses, then a signed challenge', () => {
    const hello = { type: 'hello', publicKey: 'AAAA', slots: 2, harnesses: [{ id: 'claude', installed: true, signedIn: 'unknown' }], nonce: NONCE };
    expect(NodeHandshake.safeParse(hello).success).toBe(true);
    expect(NodeHandshake.safeParse({ ...hello, nonce: undefined }).success).toBe(false);
    for (const nonce of ['n'.repeat(21), 'n'.repeat(65), `${'n'.repeat(30)}:`, `${'n'.repeat(30)}.`]) expect(NodeHandshake.safeParse({ ...hello, nonce }).success).toBe(false);
    expect(NodeHandshake.safeParse({ ...hello, slots: 0 }).success).toBe(false);
    expect(NodeHandshake.safeParse({ ...hello, publicKey: undefined }).success).toBe(false);
    expect(NodeChallengeReply.safeParse({ type: 'challenge-reply', signature: 'BBBB' }).success).toBe(true);
    expect(NodeChallengeReply.safeParse({ type: 'challenge-reply' }).success).toBe(false);
  });

  it('answers from Fleet with a signed challenge, then welcome or refused; a challenge without its signature is refused', () => {
    expect(readCommand(FleetToNode, { type: 'challenge', challenge: 'c'.repeat(43), fleetSignature: 'BBBB' }).ok).toBe(true);
    expect(readCommand(FleetToNode, { type: 'challenge', challenge: 'c'.repeat(43) }).ok).toBe(false);
    expect(readCommand(FleetToNode, { type: 'welcome', machine: 'm1' }).ok).toBe(true);
    expect(readCommand(FleetToNode, { type: 'refused', reason: 'not enrolled' }).ok).toBe(true);
    expect(readCommand(FleetToNode, { type: 'welcome', machine: 'm1', extra: 1 }).ok).toBe(false);
    expect(readCommand(FleetToNode, { type: 'later' }).ok).toBe(false);
  });

  it('carries a heartbeat with free resources', () => {
    expect(NodeHeartbeat.safeParse({ type: 'heartbeat', slotsUsed: 1, cpuFree: 0.5, memoryFreeMb: 2048, diskFreeMb: 10000 }).success).toBe(true);
    expect(NodeHeartbeat.safeParse({ type: 'heartbeat', slotsUsed: -1 }).success).toBe(false);
  });

  it('wraps worker/1 messages in a machine-and-message envelope', () => {
    expect(NodeEnvelope.safeParse({ machine: 'm1', message: { type: 'abort', call: 'e1' } }).success).toBe(true);
    expect(NodeEnvelope.safeParse({ machine: 'm1', message: { type: 'nope' } }).success).toBe(false);
    expect(NodeEnvelope.safeParse({ message: { type: 'abort', call: 'e1' } }).success).toBe(false);
  });

  it('reads a newer heartbeat tolerantly, but not strictly', () => {
    const hb = { type: 'heartbeat', slotsUsed: 0, later: true };
    expect(NodeHeartbeat.safeParse(hb).success).toBe(false);
    expect(tolerant(NodeHeartbeat).safeParse(hb).success).toBe(true);
    expect(typeof readEvent).toBe('function');
  });

  // ADR-0055: every shape a side reads strictly is a command, so the version rule holds it to what
  // a command may change. Fleet's nodelink.ts and the node's link.ts are not request doors that
  // check:standard scans (REQUEST_DOORS), so these marks are proven here.
  const commands = { NodeHandshake, NodeChallengeReply, NodeHeartbeat, FleetToNode };
  it('marks every message either side reads strictly as a command, in the schema and in shapes.json', () => {
    const shapes = JSON.parse(readFileSync(new URL('../shapes.json', import.meta.url), 'utf8')) as Record<string, { schemas: Record<string, { direction?: string }> }>;
    const kept = shapes['node-link.ts']?.schemas ?? {};
    for (const [name, schema] of Object.entries(commands)) {
      expect(schema.meta()?.['direction'], name).toBe('command');
      expect(kept[name]?.direction, name).toBe('command');
    }
  });
});
