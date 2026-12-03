import { describe, expect, it } from 'vitest';
import { FINGERPRINT_DEPTH, fingerprint } from '../src/index.js';

describe('request fingerprints', () => {
  it('is what a value holds, whatever the order of its keys; a left-out value counts as null', () => {
    expect(fingerprint({ a: 1, b: [1, 'x', null], c: { d: true } })).toBe(fingerprint({ c: { d: true }, b: [1, 'x', null], a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
    expect(fingerprint(undefined)).toBe(fingerprint(null));
    expect(fingerprint([1])).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('refuses a value nested deeper than its bound, never cutting it', () => {
    let ok: unknown = 1;
    for (let i = 0; i < FINGERPRINT_DEPTH; i++) ok = [ok];
    expect(fingerprint(ok)).toMatch(/^sha256:/);
    expect(() => fingerprint([ok])).toThrow(RangeError);
  });
});
