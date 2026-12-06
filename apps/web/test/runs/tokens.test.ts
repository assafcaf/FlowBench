/** Token counts as a person reads them. */
import { describe, expect, it } from 'vitest';
import { contextWord, count, liveContext, tokensTitle, tokensWord } from '../../src/runs/words';

describe('tokens', () => {
  it('short counts, and a breakdown for the tooltip', () => {
    expect([count(940), count(1000), count(12_440), count(1_340_000)]).toEqual(['940', '1k', '12k', '1.3M']);
    expect(count(1450)).toBe('1.4k');
    const t = { input: 100, output: 2400, cacheRead: 40_000, cacheWrite: 3000, total: 45_500 };
    // every token in counts, cache reads included (runs (k), ADR-0051)
    expect(tokensWord(t)).toBe('43k tokens in · 2.4k out');
    expect(tokensTitle(t, 0.0131)).toBe("This agent's turns, earlier tries included, as its harness reports them: 100 new in, 2.4k out, 40k read from cache, 3k written to cache · about $0.013");
  });
});

describe('an agent context, live', () => {
  it('says how full it is while the agent works, nothing once it is done', () => {
    expect(contextWord({ used: 38400, size: 200000 })).toBe('38k of 200k in context');
    expect(liveContext({ state: 'running', context: { used: 1, size: 2 } })).toEqual({ used: 1, size: 2 });
    expect(liveContext({ state: 'done', context: { used: 1, size: 2 } })).toBeUndefined();
    expect(liveContext({ state: 'running' })).toBeUndefined();
  });
});
