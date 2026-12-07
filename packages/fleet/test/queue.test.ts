import { describe, expect, it } from 'vitest';
import { nextPlaceable, type QueuedStep } from '../src/index.js';

const q = (id: string, at: string, needs: string): QueuedStep => ({ id, enqueuedAt: at, needs });

describe('queue', () => {
  it('takes the oldest placeable step first', () => {
    const queue = [q('b', '2026-12-06T10:01:00Z', 'any'), q('a', '2026-12-06T10:00:00Z', 'any')];
    expect(nextPlaceable(queue, () => true)?.id).toBe('a');
  });

  it('does not let a blocked head hold back a placeable step behind it', () => {
    const queue = [q('a', '2026-12-06T10:00:00Z', 'X'), q('b', '2026-12-06T10:01:00Z', 'Y')];
    expect(nextPlaceable(queue, (s) => s.needs === 'Y')?.id).toBe('b');
  });

  it('returns nothing when nothing can be placed', () => {
    expect(nextPlaceable([q('a', '2026-12-06T10:00:00Z', 'X')], () => false)).toBeUndefined();
    expect(nextPlaceable([], () => true)).toBeUndefined();
  });
});
