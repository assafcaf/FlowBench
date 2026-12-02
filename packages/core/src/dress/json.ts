import { must } from '../fault.js';
/**
 * json-merge (settings.json): our fragment is merged into the user's file. Missing keys are
 * added, arrays are unioned (the user's order, then ours), existing scalars are never changed.
 * Every addition is recorded as `{pointer, value}` (pointer ending in "/-" = one array element)
 * so undress removes exactly what we added and nothing the user wrote.
 */

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };
export interface Addition {
  pointer: string;
  value: unknown;
}

export const isObject = (v: unknown): v is JsonObject => v !== null && typeof v === 'object' && !Array.isArray(v);

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const esc = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');
const unesc = (k: string) => k.replace(/~1/g, '/').replace(/~0/g, '~');

function split(pointer: string): string[] {
  return pointer === '' ? [] : pointer.slice(1).split('/').map(unesc);
}

function get(root: Json, parts: string[]): Json | undefined {
  let cur: Json | undefined = root;
  for (const p of parts) {
    if (!isObject(cur) || !Object.hasOwn(cur, p)) return undefined;
    cur = cur[p];
  }
  return cur;
}

/** Merge `ours` into `user` in place; returns the additions. */
export function mergeJson(user: JsonObject, ours: JsonObject, pointer = ''): Addition[] {
  const added: Addition[] = [];
  for (const k of Object.keys(ours)) {
    const p = `${pointer}/${esc(k)}`;
    const o = must(ours[k], 'ours[k]');
    if (!Object.hasOwn(user, k)) {
      user[k] = clone(o);
      added.push({ pointer: p, value: clone(o) });
      continue;
    }
    const u = must(user[k], 'user[k]');
    if (isObject(u) && isObject(o)) added.push(...mergeJson(u, o, p));
    else if (Array.isArray(u) && Array.isArray(o)) {
      for (const v of o) {
        if (u.some((x) => deepEqual(x, v))) continue;
        u.push(clone(v));
        added.push({ pointer: `${p}/-`, value: clone(v) });
      }
    }
    // a scalar (or a type mismatch) the user already has: never changed
  }
  return added;
}

function locate(root: Json, a: Addition): { parent: Json | undefined; key: string; element: boolean } {
  const element = a.pointer.endsWith('/-');
  const parts = split(element ? a.pointer.slice(0, -2) : a.pointer);
  if (element) return { parent: get(root, parts), key: '', element };
  return { parent: get(root, parts.slice(0, -1)), key: parts[parts.length - 1] ?? '', element };
}

/** True when the addition is still in `root` unchanged. */
export function hasAddition(root: Json, a: Addition): boolean {
  const { parent, key, element } = locate(root, a);
  if (element) return Array.isArray(parent) && parent.some((x) => deepEqual(x, a.value));
  return isObject(parent) && Object.hasOwn(parent, key) && deepEqual(parent[key], a.value);
}

/** Remove one addition from `root` in place if it is still there unchanged. */
export function removeAddition(root: Json, a: Addition): boolean {
  const { parent, key, element } = locate(root, a);
  if (element) {
    if (!Array.isArray(parent)) return false;
    for (let i = parent.length - 1; i >= 0; i--)
      if (deepEqual(parent[i], a.value)) {
        parent.splice(i, 1);
        return true;
      }
    return false;
  }
  if (!isObject(parent) || !Object.hasOwn(parent, key) || !deepEqual(parent[key], a.value)) return false;
  Reflect.deleteProperty(parent, key);
  return true;
}

/** Indent used by an existing JSON text (a tab or n spaces; 2 when it cannot tell). */
export function detectIndent(text: string): string | number {
  const m = /\n([ \t]+)\S/.exec(text);
  if (!m) return 2;
  return must(m[1], 'm[1]').startsWith('\t') ? '\t' : must(m[1], 'm[1]').length;
}

export function parseObject(text: string): { ok: true; value: JsonObject } | { ok: false; error: string } {
  try {
    const v = JSON.parse(text) as Json;
    if (!isObject(v)) return { ok: false, error: 'the top level is not an object' };
    return { ok: true, value: v };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Serialise like the user's file: same indent, trailing newline kept (added when we create). */
export function stringifyLike(value: Json, original: string | undefined): string {
  const indent = original === undefined ? 2 : detectIndent(original);
  const nl = original === undefined || original.endsWith('\n') ? '\n' : '';
  return JSON.stringify(value, null, indent) + nl;
}
