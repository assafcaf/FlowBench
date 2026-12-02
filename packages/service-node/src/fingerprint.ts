/**
 * The fingerprint of a request: what it asks, not who sent it when. Keys in objects are sorted, so
 * two equal bodies written in another key order are the same request (idempotency keys: the same
 * key with another request is a conflict, ES7 and GW6).
 */
import { createHash } from 'node:crypto';

/** How deep a fingerprinted value may nest (P9): deeper is refused, never cut. */
export const FINGERPRINT_DEPTH = 64;

/** `sha256:` and the hex digest of the value's canonical JSON. Throws a RangeError past `FINGERPRINT_DEPTH`. */
export function fingerprint(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonical(value, 0)).digest('hex')}`;
}

function canonical(v: unknown, depth: number): string {
  if (depth > FINGERPRINT_DEPTH) throw new RangeError(`A request body nests deeper than ${String(FINGERPRINT_DEPTH)} levels.`);
  if (Array.isArray(v)) return `[${v.map((x: unknown) => canonical(x, depth + 1)).join(',')}]`;
  if (typeof v === 'object' && v !== null) {
    const keys = Object.keys(v).sort();
    const o = v as Record<string, unknown>;
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k], depth + 1)}`).join(',')}}`;
  }
  // a value left out is undefined, which JSON.stringify answers with undefined: it fingerprints as null
  if (v === undefined) return 'null';
  return JSON.stringify(v);
}
