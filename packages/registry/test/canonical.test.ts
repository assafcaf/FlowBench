/** A document's identity (G10). */
import { describe, expect, it } from 'vitest';
import { canonicalOf, hashText } from '../src/index.js';

const hash = (v: unknown) => {
  const c = canonicalOf(v);
  if (!c.ok) throw new Error(c.problem);
  return c.value.hash;
};

describe('canonical JSON', () => {
  it('the same values hash the same, whatever the key order (REG47)', () => {
    expect(hash({ a: 1, b: [{ y: 2, x: 'é' }] })).toBe(hash({ b: [{ x: 'é', y: 2 }], a: 1 }));
    expect(hash({ a: 1 })).not.toBe(hash({ a: 2 }));
    expect(hash([1, 2])).not.toBe(hash([2, 1]));
    expect(hash({ a: null, b: true, c: 'x', d: -0 })).toBe(hashText('{"a":null,"b":true,"c":"x","d":0}'));
  });

  it('keeps the text in the order it was written, and an object with no prototype is plain (REG48)', () => {
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { z: 1, a: 2 });
    const c = canonicalOf(bare);
    expect(c.ok && c.value.text).toBe('{"z":1,"a":2}');
    expect(c.ok && c.value.hash).toBe(hashText('{"a":2,"z":1}'));
  });

  it('a symbol is not JSON (REG49)', () => {
    const c = canonicalOf({ s: Symbol('x') });
    expect(c.ok ? '' : `${c.where} ${c.problem}`).toBe('the document.s is a symbol, which JSON cannot carry');
  });

  it('a value that throws while read is not swallowed (REG50)', () => {
    const trap = Object.defineProperty({}, 'x', { enumerable: true, get: () => { throw new RangeError('trap'); } });
    expect(() => canonicalOf(trap)).toThrow('trap');
  });

  it('a request is named by its fields, and is refused past its own bounds (REG51)', () => {
    const c = canonicalOf({ doc: { x: 'long text' } }, '', { bytes: 10, depth: 5 });
    expect(c.ok ? '' : `${c.where} ${c.problem}`).toBe('the request is 25 bytes as JSON; the most it may be is 10');
    const d = canonicalOf({ doc: { x: Number.NaN } }, '');
    expect(d.ok ? '' : d.where).toBe('doc.x');
  });
});
