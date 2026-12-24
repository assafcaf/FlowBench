/** ADR-0069: an agent's or a step's token limit sits beside its turn limit; clearing one keeps the other. */
import { describe, expect, it } from 'vitest';
import { setLimit } from '../../src/store/limits';

describe('limits', () => {
  it('sets one limit and keeps the other; with none left, the field goes', () => {
    const e: { limits?: { maxTurns?: number; maxTokens?: number } } = {};
    setLimit(e, 'maxTurns', 20);
    setLimit(e, 'maxTokens', 500_000);
    expect(e.limits).toEqual({ maxTurns: 20, maxTokens: 500_000 });
    setLimit(e, 'maxTurns', undefined);
    expect(e.limits).toEqual({ maxTokens: 500_000 });
    setLimit(e, 'maxTokens', undefined);
    expect('limits' in e).toBe(false);
  });
});
