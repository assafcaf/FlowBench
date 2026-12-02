/**
 * Secret files (ADR-0020, finding F22): a token or a key a service reads when it uses it, never
 * before and never kept. A secret file must be a regular file (not a link, folder or device), at
 * most `SECRET_MAX_BYTES` long, and on POSIX readable by its owner only. Anything else is refused,
 * naming the file and the reason, never the content.
 */
import { lstat, readFile } from 'node:fs/promises';

/** P10: a secret is at most 64 KiB (a token, a key, a certificate). */
export const SECRET_MAX_BYTES = 64 * 1024;

export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretError';
  }
}

/**
 * Read one secret file, proven. `posix` says whether the permission bits mean anything (they do
 * not on Windows, where the folder's ACL is what protects it; ADR-0020).
 */
export async function readSecretFile(path: string, posix: boolean): Promise<string> {
  let st;
  try {
    st = await lstat(path);
  } catch (e) {
    const code = e instanceof Error && 'code' in e ? String(e.code) : 'unknown';
    throw new SecretError(code === 'ENOENT' ? `The secret file ${path} does not exist.` : `The secret file ${path} cannot be read (${code}).`);
  }
  if (!st.isFile()) throw new SecretError(`The secret file ${path} is not a regular file (a link, folder or device is refused).`);
  if (st.size > SECRET_MAX_BYTES) throw new SecretError(`The secret file ${path} is longer than ${String(SECRET_MAX_BYTES)} bytes.`);
  if (posix && (st.mode & 0o077) !== 0) throw new SecretError(`The secret file ${path} can be read by others than its owner. Run: chmod 600 ${path}`);
  const text = (await readFile(path, 'utf8')).replace(/\r?\n$/, '');
  if (text.length === 0) throw new SecretError(`The secret file ${path} is empty.`);
  return text;
}
