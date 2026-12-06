import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issueCode, redeemCode, newChallenge, verifyChallenge, CODE_TTL_MINUTES } from '../src/index.js';

const t0 = Date.parse('2026-12-06T12:00:00.000Z');

describe('enrolment code', () => {
  it('lasts 15 minutes', () => expect(CODE_TTL_MINUTES).toBe(15));

  it('is stored hashed, never as given', () => {
    const { code, record } = issueCode(t0);
    expect(JSON.stringify(record)).not.toContain(code);
  });

  it('is redeemed once', () => {
    const { code, record } = issueCode(t0);
    const first = redeemCode(record, code, t0 + 1000);
    expect(first.ok).toBe(true);
    expect(redeemCode(first.ok ? first.record : record, code, t0 + 2000).ok).toBe(false);
  });

  it('expires after 15 minutes', () => {
    const { code, record } = issueCode(t0);
    expect(redeemCode(record, code, t0 + 14 * 60_000).ok).toBe(true);
    expect(redeemCode(record, code, t0 + 15 * 60_000 + 1).ok).toBe(false);
  });

  it('refuses a wrong code', () => {
    const { record } = issueCode(t0);
    expect(redeemCode(record, 'nope', t0).ok).toBe(false);
  });
});

describe('challenge', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const pem = (k: typeof publicKey) => k.export({ type: 'spki', format: 'pem' }).toString();

  it('accepts a challenge signed by the enrolled key', () => {
    const c = newChallenge();
    expect(verifyChallenge(pem(publicKey), c, sign(null, Buffer.from(c), privateKey).toString('base64'))).toBe(true);
  });

  it("refuses another key's signature and a signature over another challenge", () => {
    const c = newChallenge();
    expect(verifyChallenge(pem(publicKey), c, sign(null, Buffer.from(c), other.privateKey).toString('base64'))).toBe(false);
    expect(verifyChallenge(pem(publicKey), c, sign(null, Buffer.from('else'), privateKey).toString('base64'))).toBe(false);
  });

  it('never repeats a challenge', () => expect(newChallenge()).not.toBe(newChallenge()));
});
