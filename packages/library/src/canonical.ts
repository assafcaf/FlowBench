/**
 * A definition's identity (assumption L10): SHA-256 over its canonical JSON, the same rule the
 * Registry keeps for documents (G10): every object's keys in sorted order and no whitespace. Two
 * definitions that hold the same values have the same hash, whatever order their keys were written in.
 *
 * A definition reaches the Library as an in-process value as well as over HTTP, so it is proven to
 * be JSON here: only null, booleans, finite numbers, strings, arrays and plain objects, within its
 * bounds (L1). Anything else is refused, naming where it is. An object key whose value is undefined
 * counts as absent, as `JSON.stringify` writes it; an undefined array item is refused, because JSON
 * would turn it into null.
 *
 * Services share no code but contracts (ADR-0003, ADR-0008), so this is the Library's own copy of
 * the rule; both copies are held to the same tests (LIB58–LIB60 here, REG47–REG50 in the Registry).
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { LIBRARY_LIMITS } from '@flowbench/contracts';

/** What a value is, once proven: its hash, and its text as sent (key order kept). */
export interface Canonical {
  hash: string;
  /** The value as JSON text in the order it was written, which is what the Library stores and gives back. */
  text: string;
}

export type CanonicalResult = { ok: true; value: Canonical } | { ok: false; where: string; problem: string };

class NotJson extends Error {
  constructor(
    readonly where: string,
    readonly problem: string,
  ) {
    super(`${where}: ${problem}`);
  }
}

const plain = (v: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** `v` as canonical JSON, or a NotJson naming the first value JSON cannot carry. */
function canonical(v: unknown, where: string, depth: number, max: number): string {
  if (depth > max) throw new NotJson(where, `nests deeper than ${String(max)} levels`);
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new NotJson(where, 'is a number JSON cannot carry (NaN or infinite)');
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map((x, i) => canonical(x, `${where}[${String(i)}]`, depth + 1, max)).join(',')}]`;
  if (typeof v === 'object' && plain(v)) {
    const record = v as Record<string, unknown>;
    const keys = Object.keys(v)
      .filter((k) => record[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(record[k], where === '' ? k : `${where}.${k}`, depth + 1, max)}`).join(',')}}`;
  }
  throw new NotJson(where, `is ${v === undefined ? 'undefined' : `a ${typeof v === 'object' ? 'non-plain object' : typeof v}`}, which JSON cannot carry`);
}

/** How far a value may reach: its JSON text in UTF-8 bytes, and how deep it nests. */
export interface Bounds {
  bytes: number;
  depth: number;
}

/** A definition's bounds (L1). */
export const DEFINITION_BOUNDS: Bounds = { bytes: LIBRARY_LIMITS.definitionBytes, depth: LIBRARY_LIMITS.definitionDepth };

/** A request body's bounds (L1): one definition and the few short fields beside it, one level down. */
export const REQUEST_BOUNDS: Bounds = { bytes: LIBRARY_LIMITS.definitionBytes + 64 * 1024, depth: LIBRARY_LIMITS.definitionDepth + 1 };

/**
 * Prove `value` is JSON within `bounds` and give its hash and text. `where` names it in a refusal
 * (`definition`, so a problem reads `definition.files[2].content`); with `''` the paths are its fields alone.
 */
export function canonicalOf(value: unknown, where = 'the definition', bounds: Bounds = DEFINITION_BOUNDS): CanonicalResult {
  let text: string;
  try {
    text = canonical(value, where, 0, bounds.depth);
  } catch (e) {
    if (e instanceof NotJson) return { ok: false, where: e.where, problem: e.problem };
    throw e;
  }
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > bounds.bytes) return { ok: false, where: where === '' ? 'the request' : where, problem: `is ${String(bytes)} bytes as JSON; the most it may be is ${String(bounds.bytes)}` };
  return { ok: true, value: { hash: hashText(text), text: JSON.stringify(value) } };
}

/** SHA-256 of a text, as `sha256:<hex>`. */
export function hashText(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}
