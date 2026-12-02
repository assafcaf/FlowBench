import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECRET_MAX_BYTES, readSecretFile, redact, redactDeep, secretsIn } from '../src/index.js';
import { tmp } from './support.js';

const posix = process.platform !== 'win32';

function secret(dir: string, name: string, text: string, mode = 0o600): string {
  const p = join(dir, name);
  writeFileSync(p, text);
  chmodSync(p, mode);
  return p;
}

describe('secrets as files (ES18)', () => {
  it('reads a secret by name, without its last line ending', async () => {
    const d = tmp();
    secret(d, 'TRACKER_TOKEN', 'abc123\n');
    expect(await secretsIn(d, posix).read('TRACKER_TOKEN')).toBe('abc123');
  });

  it('refuses a name that could leave its folder, a missing file, an empty one, a large one, a folder and a link', async () => {
    const d = tmp();
    const s = secretsIn(d, posix);
    await expect(s.read('../etc')).rejects.toThrow(/is not a secret name/);
    await expect(s.read('none')).rejects.toThrow(/does not exist/);
    secret(d, 'empty', '');
    await expect(s.read('empty')).rejects.toThrow(/is empty/);
    secret(d, 'big', 'x'.repeat(SECRET_MAX_BYTES + 1));
    await expect(s.read('big')).rejects.toThrow(/longer than/);
    mkdirSync(join(d, 'dir'));
    await expect(s.read('dir')).rejects.toThrow(/not a regular file/);
    if (posix) {
      symlinkSync(secret(d, 'real', 'v'), join(d, 'link'));
      await expect(s.read('link')).rejects.toThrow(/not a regular file/);
    }
  });

  it.runIf(posix)('refuses a secret others can read, saying how to fix it, never what it holds', async () => {
    const d = tmp();
    const p = secret(d, 'open', 'hunter2', 0o644);
    const err = readSecretFile(p, true);
    await expect(err).rejects.toThrow(`chmod 600 ${p}`);
    await expect(err).rejects.not.toThrow(/hunter2/);
    expect(await readSecretFile(p, false)).toBe('hunter2');
  });

  it('names a file it cannot read for another reason', async () => {
    const d = tmp();
    secret(d, 'f', 'v');
    await expect(readSecretFile(join(d, 'f', 'under'), posix)).rejects.toThrow(posix ? /cannot be read \(ENOTDIR\)/ : /does not exist/);
  });

  it('replaces every value read, the longest first, in text and in any JSON value', () => {
    const values = new Map([
      ['A', 'abc'],
      ['B', 'abcdef'],
    ]);
    expect(redact('x abcdef y abc', values)).toBe('x [secret B] y [secret A]');
    expect(redactDeep({ a: ['abc', 1, null, { b: 'abcdef' }], n: 2, t: true }, values)).toEqual({ a: ['[secret A]', 1, null, { b: '[secret B]' }], n: 2, t: true });
    const same = { a: 'abc' };
    expect(redactDeep(same, new Map())).toBe(same);
  });
});
