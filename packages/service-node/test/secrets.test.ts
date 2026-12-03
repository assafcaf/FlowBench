import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECRET_MAX_BYTES, SecretError, readSecretFile } from '../src/index.js';

const posix = process.platform !== 'win32';
const tmp = (): string => mkdtempSync(join(tmpdir(), 'fb-svc-'));

function secret(dir: string, name: string, text: string, mode = 0o600): string {
  const p = join(dir, name);
  writeFileSync(p, text);
  chmodSync(p, mode);
  return p;
}

describe('secret files (ADR-0023)', () => {
  it('reads a secret without its last line ending', async () => {
    const d = tmp();
    expect(await readSecretFile(secret(d, 't', 'abc123\r\n'), posix)).toBe('abc123');
  });

  it('refuses a missing file, an empty one, a large one, a folder and a link, naming the file and never the content', async () => {
    const d = tmp();
    await expect(readSecretFile(join(d, 'none'), posix)).rejects.toThrow(new SecretError(`The secret file ${join(d, 'none')} does not exist.`));
    await expect(readSecretFile(secret(d, 'empty', ''), posix)).rejects.toThrow(/is empty/);
    await expect(readSecretFile(secret(d, 'big', 'x'.repeat(SECRET_MAX_BYTES + 1)), posix)).rejects.toThrow(/longer than/);
    mkdirSync(join(d, 'dir'));
    await expect(readSecretFile(join(d, 'dir'), posix)).rejects.toThrow(/not a regular file/);
    if (posix) {
      symlinkSync(secret(d, 'real', 'v'), join(d, 'link'));
      await expect(readSecretFile(join(d, 'link'), posix)).rejects.toThrow(/not a regular file/);
    }
  });

  // on Windows a file's mode bits always read as open to everyone, so asking for POSIX bits refuses it there too
  it('refuses a secret others can read, saying how to fix it, never what it holds', async () => {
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
    // a path no file system can hold fails the same way everywhere
    await expect(readSecretFile(join(d, 'nul\0name'), posix)).rejects.toThrow(/cannot be read \(ERR_INVALID_ARG_VALUE\)/);
  });
});
