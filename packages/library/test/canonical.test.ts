/** A definition's identity (L10): the same rule as the Registry's documents (G10). */
import { describe, expect, it } from 'vitest';
import { canonicalOf, hashText } from '../src/index.js';

const hash = (v: unknown) => {
  const c = canonicalOf(v);
  if (!c.ok) throw new Error(c.problem);
  return c.value;
};

describe('canonical JSON', () => {
  it('the same values hash the same, whatever the key order; absent keys are absent (LIB58)', () => {
    expect(hash({ a: 1, b: { c: [1, 'x'], d: null } }).hash).toBe(hash({ b: { d: null, c: [1, 'x'] }, a: 1 }).hash);
    expect(hash({ a: 1, gone: undefined }).hash).toBe(hash({ a: 1 }).hash);
    expect(hash({ a: 1 }).hash).toBe(hashText('{"a":1}'));
    expect(hash({ b: 1, a: 2 }).text).toBe('{"b":1,"a":2}');
    expect(hash(Object.assign(Object.create(null) as object, { a: 1 })).hash).toBe(hash({ a: 1 }).hash);
  });

  it('refuses what JSON cannot carry, naming where (LIB59)', () => {
    for (const [v, where, words] of [
      [{ a: [1, undefined] }, 'the definition.a[1]', 'is undefined'],
      [{ s: Symbol('x') }, 'the definition.s', 'is a symbol'],
      [{ m: new Map() }, 'the definition.m', 'is a non-plain object'],
    ] as const) {
      const c = canonicalOf(v);
      expect(c).toEqual({ ok: false, where, problem: `${words}, which JSON cannot carry` });
    }
    expect(canonicalOf({ x: 1 }, '')).toMatchObject({ ok: true });
    expect(canonicalOf({ x: 'y'.repeat(10) }, '', { bytes: 5, depth: 3 })).toEqual({ ok: false, where: 'the request', problem: 'is 18 bytes as JSON; the most it may be is 5' });
  });

  it('a value that throws while read is not swallowed (LIB60)', () => {
    const v = {
      get boom(): never {
        throw new Error('read me');
      },
    };
    expect(() => canonicalOf(v)).toThrow('read me');
  });
});
