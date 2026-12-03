/**
 * Secrets as files (ADR-0023, rule ES18, finding F22): one file per secret in the engine's secrets
 * folder, read by name when a worker uses it (`readSecretFile`, service-node), and redacted from
 * everything that leaves the engine.
 */
import { join } from 'node:path';
import { SecretError, readSecretFile } from '@flowbench/service-node';

/** A secret's name: also its file name, so nothing that could leave its folder. */
export const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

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
