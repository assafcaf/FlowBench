import { describe, expect, it } from 'vitest';
import { LAUNCH_TOPIC, LIVE_LIMITS, REGISTRY_TOPIC, LiveChange, LiveFrame, LiveHello, LiveTopics, Topic, assistantTopic, parseTopic, runTopic } from '../src/index.js';

describe('the live stream (gateway/1.5, ADR-0050)', () => {
  it('names four kinds of topic and nothing else', () => {
    expect(parseTopic(LAUNCH_TOPIC)).toEqual({ kind: 'launch' });
    expect(parseTopic(REGISTRY_TOPIC)).toEqual({ kind: 'registry' });
    expect(Topic.safeParse('registry').success).toBe(true);
    expect(LiveChange.safeParse({ subscribe: [{ topic: REGISTRY_TOPIC, after: 12 }] }).success).toBe(true);
    expect(parseTopic(runTopic('run-1'))).toEqual({ kind: 'run', run: 'run-1' });
    expect(parseTopic(assistantTopic('c_1'))).toEqual({ kind: 'assistant', conversation: 'c_1' });
    for (const bad of ['', 'run:', 'assistant:', 'assistant:a b', 'runs:x', 'launch:1', 'run:../x', 'registry:p1', 'registries', 'Registry']) {
      expect(parseTopic(bad), bad).toBeUndefined();
      expect(Topic.safeParse(bad).success, bad).toBe(false);
    }
    expect(Topic.safeParse('run:run-1').success).toBe(true);
  });

  it('a change names at least one topic, each subscription from a seq, and is bounded', () => {
    expect(LiveChange.parse({ subscribe: [{ topic: 'run:r1', after: 0 }] })).toEqual({ subscribe: [{ topic: 'run:r1', after: 0 }], unsubscribe: [] });
    expect(LiveChange.parse({ unsubscribe: ['launch'] })).toEqual({ subscribe: [], unsubscribe: ['launch'] });
    expect(LiveChange.safeParse({}).success).toBe(false);
    expect(LiveChange.safeParse({ subscribe: [{ topic: 'run:r1', after: -1 }] }).success).toBe(false);
    expect(LiveChange.safeParse({ subscribe: [{ topic: 'run:r1' }] }).success).toBe(false);
    expect(LiveChange.safeParse({ subscribe: [{ topic: 'nope', after: 0 }] }).success).toBe(false);
    expect(LiveChange.safeParse({ unsubscribe: [], extra: 1 }).success).toBe(false);
    const many = Array.from({ length: LIVE_LIMITS.changeTopics + 1 }, (_, i) => `run:r${String(i)}`);
    expect(LiveChange.safeParse({ unsubscribe: many }).success).toBe(false);
  });

  it('frames are proven by kind', () => {
    expect(LiveFrame.parse({ kind: 'subscribed', topic: 'run:r1', after: 3 })).toEqual({ kind: 'subscribed', topic: 'run:r1', after: 3 });
    expect(LiveFrame.safeParse({ kind: 'event', topic: 'run:r1', seq: 0, event: {} }).success).toBe(false);
    expect(LiveFrame.safeParse({ kind: 'event', topic: 'run:r1', seq: 4, event: { any: 1 } }).success).toBe(true);
    expect(LiveFrame.safeParse({ kind: 'live', topic: 'launch', event: 'x' }).success).toBe(true);
    expect(LiveFrame.safeParse({ kind: 'ended', topic: 'run:r1', error: { code: 'not_found', message: 'gone', retryable: false } }).success).toBe(true);
    expect(LiveFrame.safeParse({ kind: 'ended', topic: 'run:r1' }).success).toBe(false);
    expect(LiveFrame.safeParse({ kind: 'other', topic: 'run:r1' }).success).toBe(false);
    expect(LiveHello.safeParse({ stream: 'short' }).success).toBe(false);
    expect(LiveHello.safeParse({ stream: 'a'.repeat(22) }).success).toBe(true);
    expect(LiveTopics.parse({ topics: ['launch'] })).toEqual({ topics: ['launch'] });
  });
});
