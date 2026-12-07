import { describe, expect, it } from 'vitest';
import { NODE_LINK_CONTRACT, NODE_LINK_SERVICE, NodeHandshake, NodeChallengeReply, NodeHeartbeat, NodeEnvelope, NODE_HEARTBEAT_SECONDS, readEvent, parseVersion, tolerant } from '../src/index.js';

describe('node-link/1', () => {
  it('names itself as a service contract, with a heartbeat every 10 s', () => {
    expect(parseVersion(NODE_LINK_CONTRACT)).toMatchObject({ service: NODE_LINK_SERVICE, major: 1 });
    expect(NODE_HEARTBEAT_SECONDS).toBe(10);
  });

  it('opens with the public key, slots and harnesses, then a signed challenge', () => {
    const hello = { type: 'hello', publicKey: 'AAAA', slots: 2, harnesses: [{ id: 'claude', installed: true, signedIn: 'unknown' }] };
    expect(NodeHandshake.safeParse(hello).success).toBe(true);
    expect(NodeHandshake.safeParse({ ...hello, slots: 0 }).success).toBe(false);
    expect(NodeHandshake.safeParse({ ...hello, publicKey: undefined }).success).toBe(false);
    expect(NodeChallengeReply.safeParse({ type: 'challenge-reply', signature: 'BBBB' }).success).toBe(true);
    expect(NodeChallengeReply.safeParse({ type: 'challenge-reply' }).success).toBe(false);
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
});
