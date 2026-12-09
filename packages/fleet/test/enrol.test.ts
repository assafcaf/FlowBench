import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issueCode, redeemCode, newChallenge, verifyChallenge, CODE_TTL_MINUTES, codeHashOf, machineIdOf, signedText, NONCE, newNonce, newKeyPem, keyFromPem, KeyFault } from '../src/index.js';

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

describe('identity (ADR-0065)', () => {
  const pemOf = (k: KeyObject): string => k.export({ type: 'spki', format: 'pem' }).toString();

  it('hashes a code in one place: codeHashOf is what the record keeps', () => {
    const { code, record } = issueCode(t0);
    expect(codeHashOf(code)).toBe(record.hash);
    expect(codeHashOf(code)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('names a machine by the hash of its DER key: the same for LF and CRLF, another for another key', () => {
    const a = generateKeyPairSync('ed25519').publicKey;
    const b = generateKeyPairSync('ed25519').publicKey;
    const id = machineIdOf(pemOf(a));
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(machineIdOf(pemOf(a).replace(/\n/g, '\r\n'))).toBe(id);
    expect(machineIdOf(pemOf(b))).not.toBe(id);
  });

  it('refuses an RSA key and text that is not a key, by name', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey;
    expect(() => machineIdOf(pemOf(rsa))).toThrow(KeyFault);
    expect(() => machineIdOf(pemOf(rsa))).toThrow(/rsa key; FlowBench identities are Ed25519/);
    expect(() => machineIdOf('not a key')).toThrow(/not a PEM key/);
  });

  it('signs exactly fleet:<nonce>, fleet:<nonce>:<challenge> and node:<challenge>', () => {
    expect(signedText({ role: 'fleet', nonce: 'n' })).toBe('fleet:n');
    expect(signedText({ role: 'fleet', nonce: 'n', challenge: 'c' })).toBe('fleet:n:c');
    expect(signedText({ role: 'node', challenge: 'c' })).toBe('node:c');
  });

  it("never takes a node's signature for Fleet's, nor the other way round", () => {
    const k = keyFromPem(newKeyPem());
    const c = newChallenge();
    const n = newNonce();
    const nodeSig = k.sign(signedText({ role: 'node', challenge: c }));
    expect(verifyChallenge(k.publicKeyPem, signedText({ role: 'node', challenge: c }), nodeSig)).toBe(true);
    expect(verifyChallenge(k.publicKeyPem, signedText({ role: 'fleet', nonce: n, challenge: c }), nodeSig)).toBe(false);
    const fleetSig = k.sign(signedText({ role: 'fleet', nonce: n, challenge: c }));
    expect(verifyChallenge(k.publicKeyPem, signedText({ role: 'node', challenge: c }), fleetSig)).toBe(false);
  });

  it('bounds a nonce: base64url, 22 to 64 characters, never : or .', () => {
    expect(NONCE.test(newNonce())).toBe(true);
    expect(newNonce()).not.toBe(newNonce());
    expect(NONCE.test('a'.repeat(22))).toBe(true);
    expect(NONCE.test('a'.repeat(64))).toBe(true);
    expect(NONCE.test('a'.repeat(21))).toBe(false);
    expect(NONCE.test('a'.repeat(65))).toBe(false);
    expect(NONCE.test(`${'a'.repeat(30)}:`)).toBe(false);
    expect(NONCE.test(`${'a'.repeat(30)}.`)).toBe(false);
  });

  it('reads a signing key from PEM: its public half, its id, and signatures that verify', () => {
    const pem = newKeyPem();
    const k = keyFromPem(pem);
    expect(k.id).toBe(machineIdOf(k.publicKeyPem));
    expect(keyFromPem(pem).id).toBe(k.id);
    expect(verifyChallenge(k.publicKeyPem, 'x', k.sign('x'))).toBe(true);
    expect(keyFromPem(newKeyPem()).id).not.toBe(k.id);
  });

  it('refuses garbage and a non-Ed25519 private key with a named fault', () => {
    expect(() => keyFromPem('garbage')).toThrow(KeyFault);
    expect(() => keyFromPem('garbage')).toThrow(/not a PEM private key/);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => keyFromPem(rsa)).toThrow(/rsa key/);
  });
});
