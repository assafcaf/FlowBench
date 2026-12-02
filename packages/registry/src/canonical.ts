/**
 * A workflow document's identity (assumption G10): SHA-256 over its canonical JSON, which is the
 * document with every object's keys in sorted order and no whitespace. Two documents that hold the
 * same values have the same hash, whatever order their keys were written in.
 *
 * A document reaches the Registry as an in-process value as well as over HTTP, so it is proven to
 * be JSON here: only null, booleans, finite numbers, strings, arrays and plain objects, at most
 * `REGISTRY_LIMITS.docDepth` deep and `REGISTRY_LIMITS.docBytes` long (G1). Anything else is
 * refused, naming where it is. An object key whose value is undefined counts as absent, as
 * `JSON.stringify` writes it; an undefined array item is refused, because JSON would turn it into null.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { REGISTRY_LIMITS } from '@flowbench/contracts';

/** What a document is, once proven: its canonical text, its hash, and its text as sent (key order kept). */
export interface Canonical {
  hash: string;
  /** The document as JSON text in the order it was written, which is what the Registry stores and gives back. */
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
    // A key whose value is undefined is absent, as JSON.stringify writes it (G10).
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

/** A workflow document's bounds (G1). */
export const DOCUMENT_BOUNDS: Bounds = { bytes: REGISTRY_LIMITS.docBytes, depth: REGISTRY_LIMITS.docDepth };

/**
 * A request body's bounds (G1): room for the most documents one request may carry (an import: its
 * versions and its draft), each at the document bound, three levels down (`versions[i].doc`).
 */
export const REQUEST_BOUNDS: Bounds = { bytes: REGISTRY_LIMITS.docBytes * (REGISTRY_LIMITS.importVersions + 1), depth: REGISTRY_LIMITS.docDepth + 3 };

/**
 * Prove `value` is JSON within `bounds` and give its hash and text. `where` names it in a refusal
 * (`doc`, so a problem reads `doc.workflows[2].name`); with `''` the paths are its fields alone.
 */
export function canonicalOf(value: unknown, where = 'the document', bounds: Bounds = DOCUMENT_BOUNDS): CanonicalResult {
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
