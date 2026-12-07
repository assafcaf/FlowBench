// SCRATCH test: drives the slice implementation locally; discarded before merge.
import { describe, expect, it } from 'vitest';
import { issueCode, redeemCode } from '../src/index.js';

describe('enrolment code (scratch)', () => {
  it('can be redeemed once, and the second try is refused', () => {
    const t0 = Date.parse('2026-12-06T12:00:00.000Z');
    const { code, record } = issueCode(t0);

    const first = redeemCode(record, code, t0 + 1000);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    expect(redeemCode(first.record, code, t0 + 2000).ok).toBe(false);
  });
});
