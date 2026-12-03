import { describe, expect, it } from 'vitest';
import { GatewayStore, TOKEN_USAGE, issueToken, tokenCommand } from '../src/index.js';

describe('issuing access tokens (GW2)', () => {
  it('creates a token shown once, which signs its person in, and revokes every token of a person', () => {
    const store = new GatewayStore(':memory:');
    let n = 0;
    const random = (): string => `random-${String((n += 1))}`;
    const made = tokenCommand(['token', 'create', 'assaf'], store, random, 1);
    expect(made).toEqual({ ok: true, value: expect.stringMatching(/^fbt_random-1\n\nThe access token of assaf\. It is shown only now/) as string });
    tokenCommand(['token', 'create', 'assaf'], store, random, 2);
    expect(store.tokenOwner('fbt_random-1')).toBe('assaf');
    expect(tokenCommand(['token', 'revoke', 'assaf'], store, random, 3)).toEqual({ ok: true, value: 'Revoked 2 tokens of assaf, and ended their sessions.' });
    expect(store.tokenOwner('fbt_random-2')).toBeUndefined();
    tokenCommand(['token', 'create', 'dana'], store, random, 4);
    expect(tokenCommand(['token', 'revoke', 'dana'], store, random, 5)).toEqual({ ok: true, value: 'Revoked 1 token of dana, and ended their sessions.' });
    expect(tokenCommand(['token', 'revoke', 'dana'], store, random, 6)).toEqual({ ok: true, value: 'dana had no token to revoke.' });
    store.close();
  });

  it('refuses anything else, saying how it is used', () => {
    const store = new GatewayStore(':memory:');
    const usage = { ok: false, error: { code: 'invalid', message: TOKEN_USAGE, retryable: false } };
    expect(tokenCommand([], store, () => 'r', 0)).toEqual(usage);
    expect(tokenCommand(['token', 'create'], store, () => 'r', 0)).toEqual(usage);
    expect(tokenCommand(['token', 'create', 'a', 'b'], store, () => 'r', 0)).toEqual(usage);
    expect(tokenCommand(['token', 'drop', 'a'], store, () => 'r', 0)).toEqual(usage);
    expect(tokenCommand(['token', 'create', 'Not A Person'], store, () => 'r', 0)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    store.close();
  });

  it('issues a token to a launcher or a test, answered once, for a proven person only', () => {
    const store = new GatewayStore(':memory:');
    try {
      expect(issueToken(store, 'dana', () => 'r'.repeat(43), 5)).toEqual({ ok: true, value: `fbt_${'r'.repeat(43)}` });
      expect(store.tokenOwner(`fbt_${'r'.repeat(43)}`)).toBe('dana');
      expect(issueToken(store, 'Not A Person', () => 'r', 5)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    } finally {
      store.close();
    }
  });
});
