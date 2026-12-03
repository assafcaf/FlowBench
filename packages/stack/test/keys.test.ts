import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureKeys, secret, secretFile, SERVICE_TOKENS } from '../src/keys.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-keys-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe('service tokens (keys)', () => {
  it('KEYS1: makes each service token once, owner-only, and a second run keeps them', async () => {
    const dir = join(TMP, 'a', 'keys');
    let n = 0;
    const made = await ensureKeys(dir, () => `t${String(++n)}`);
    expect(made).toEqual(SERVICE_TOKENS.map((f) => join(dir, f)));
    expect(SERVICE_TOKENS.map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual(['t1\n', 't2\n', 't3\n']);
    if (process.platform !== 'win32') {
      for (const f of SERVICE_TOKENS) expect(statSync(join(dir, f)).mode & 0o077).toBe(0);
      expect(statSync(dir).mode & 0o077).toBe(0);
    }
    expect(await ensureKeys(dir, () => 'other')).toEqual([]);
    expect(readFileSync(join(dir, 'engine.token'), 'utf8')).toBe('t1\n');
  });

  it('a secret is 256 random bits, URL-safe; secretFile reads what is there', async () => {
    expect(secret()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(secret()).not.toBe(secret());
    const f = join(TMP, 'one.token');
    expect(await secretFile(f, () => 'x')).toBe('x');
    expect(await secretFile(f, () => 'y')).toBe('x');
  });
});
