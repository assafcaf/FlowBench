/**
 * Secrets as files (ADR-0020, rule ES18, finding F22): one file per secret, read when a worker
 * uses it, never before and never kept. The same reader proves the service token file.
 *
 * A secret file must be a regular file (not a link, folder or device), at most `SECRET_MAX_BYTES`
 * long, and on POSIX readable by its owner only. Anything else is refused, naming the file and
 * the reason, never the content.
 */
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** P10: a secret is at most 64 KiB (a token, a key, a certificate). */
export const SECRET_MAX_BYTES = 64 * 1024;

/** A secret's name: also its file name, so nothing that could leave its folder. */
export const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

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

/** Where the engine finds secrets by name. */
export interface SecretSource {
  read(name: string): Promise<string>;
}

/** Secrets in a folder, one file each. */
export function secretsIn(dir: string, posix: boolean): SecretSource {
  return {
    read(name) {
      if (!SECRET_NAME.test(name)) return Promise.reject(new SecretError(`"${name}" is not a secret name (letters, digits, ".", "_" or "-", starting with a letter or digit).`));
      return readSecretFile(join(dir, name), posix);
    },
  };
}

/**
 * Every value in `values` replaced by `[secret <name>]` in `text` (ES18). Longer values are
 * replaced first, so a secret that holds another is never half-shown.
 */
export function redact(text: string, values: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [name, value] of [...values].sort((a, b) => b[1].length - a[1].length)) out = out.split(value).join(`[secret ${name}]`);
  return out;
}

/** The same, for any JSON value: every string in it redacted, the shape kept. */
export function redactDeep<T>(v: T, values: ReadonlyMap<string, string>): T {
  if (values.size === 0) return v;
  return walk(v, values) as T;
}

function walk(v: unknown, values: ReadonlyMap<string, string>): unknown {
  if (typeof v === 'string') return redact(v, values);
  if (Array.isArray(v)) return v.map((x: unknown) => walk(x, values));
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, values)]));
  return v;
}
