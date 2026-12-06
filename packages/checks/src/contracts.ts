/**
 * Contracts evolve by the version rule (ADR-0055, rule A8): a change older readers accept bumps the
 * minor, any other change bumps the major. Older readers read answers tolerantly (they drop fields
 * they do not know, and skip event types of an open union), and services read commands strictly.
 *
 * What an older reader accepts, so what counts as **additive**:
 * - a new optional field;
 * - a new option of an open union (one marked `open`: the event unions, whose readers skip a type they do not know);
 * - a new exported shape (a new endpoint, a new event body).
 *
 * Everything else is **breaking**: a field removed, made required or made optional; a new required
 * field; a new option of a closed union or a new enum value (an older reader refuses it); a type, a
 * bound or a pattern changed; a shape removed.
 *
 * Pure: the shapes come in as JSON (`contractShapes()` now, `shapes.json` on main), findings go out.
 */
import type { ContractShape, Json } from '@flowbench/contracts';
import type { Finding } from './findings.js';

/** What a change does to an older reader. */
export interface Change {
  kind: 'additive' | 'breaking';
  /** Where, as `<Schema>.<field>…`, and what, in plain words. */
  what: string;
}

type Obj = { [k: string]: Json };
const isObj = (v: Json | undefined): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function same(a: Json | undefined, b: Json | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const names = (o: Json | undefined): Set<string> => new Set(Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string') : []);

/** The keywords compared one by one; any other keyword that differs is a breaking change of its node. */
const WALKED = new Set(['properties', 'required', 'anyOf', 'oneOf', '$defs', 'items', 'additionalProperties', 'open', 'description']);

/** Compare one node of an old and a new JSON Schema, adding each change found under `at`. */
export function compareSchema(old: Json, now: Json, at: string, out: Change[]): void {
  if (same(old, now)) return;
  if (!isObj(old) || !isObj(now)) {
    out.push({ kind: 'breaking', what: `${at} changed` });
    return;
  }
  const keys = new Set([...Object.keys(old), ...Object.keys(now)]);
  const other = [...keys].filter((k) => !WALKED.has(k) && !same(old[k], now[k]));
  if (other.length > 0) out.push({ kind: 'breaking', what: `${at} changed its ${other.sort().join(', ')}` });
  compareObject(old, now, at, out);
  compareOptions(old, now, at, out);
  compareDefs(old, now, at, out);
  for (const k of ['items', 'additionalProperties'] as const) {
    const a = old[k];
    const b = now[k];
    if (a === undefined && b === undefined) continue;
    if (a === undefined || b === undefined) out.push({ kind: 'breaking', what: `${at} changed its ${k}` });
    else compareSchema(a, b, k === 'items' ? `${at}[]` : `${at}.*`, out);
  }
}

function compareObject(old: Obj, now: Obj, at: string, out: Change[]): void {
  const was = isObj(old['properties']) ? old['properties'] : {};
  const is = isObj(now['properties']) ? now['properties'] : {};
  const wasReq = names(old['required']);
  const isReq = names(now['required']);
  for (const [k, v] of Object.entries(was)) {
    const n = is[k];
    if (n === undefined) {
      out.push({ kind: 'breaking', what: `${at}.${k} was removed` });
      continue;
    }
    if (wasReq.has(k) && !isReq.has(k)) out.push({ kind: 'breaking', what: `${at}.${k} is no longer required` });
    if (!wasReq.has(k) && isReq.has(k)) out.push({ kind: 'breaking', what: `${at}.${k} became required` });
    compareSchema(v, n, `${at}.${k}`, out);
  }
  for (const k of Object.keys(is)) {
    if (k in was) continue;
    out.push(isReq.has(k) ? { kind: 'breaking', what: `${at}.${k} is a new required field` } : { kind: 'additive', what: `${at}.${k} is a new optional field` });
  }
}

/** What names an option of a union: its discriminating constants (`type=RunStarted`), else its place. */
function optionKey(o: Json, i: number): string {
  if (isObj(o) && isObj(o['properties'])) {
    const consts = Object.entries(o['properties'])
      .filter(([, p]) => isObj(p) && p['const'] !== undefined)
      .map(([k, p]) => `${k}=${isObj(p) ? JSON.stringify(p['const']) : ''}`);
    if (consts.length > 0) return consts.sort().join(',');
  }
  return `#${String(i)}`;
}

function compareOptions(old: Obj, now: Obj, at: string, out: Change[]): void {
  for (const k of ['anyOf', 'oneOf'] as const) {
    const was = old[k];
    const is = now[k];
    if (was === undefined && is === undefined) continue;
    if (!Array.isArray(was) || !Array.isArray(is)) {
      out.push({ kind: 'breaking', what: `${at} changed what it may be` });
      continue;
    }
    const before = new Map(was.map((o, i) => [optionKey(o, i), o]));
    const after = new Map(is.map((o, i) => [optionKey(o, i), o]));
    const open = now['open'] === true && old['open'] === true;
    for (const [key, o] of before) {
      const n = after.get(key);
      if (n === undefined) out.push({ kind: 'breaking', what: `${at} lost its option ${key}` });
      else compareSchema(o, n, `${at}(${key})`, out);
    }
    for (const key of after.keys()) {
      if (before.has(key)) continue;
      out.push(open ? { kind: 'additive', what: `${at} has a new option ${key}, which older readers skip` } : { kind: 'breaking', what: `${at} has a new option ${key}, which older readers refuse` });
    }
  }
}

function compareDefs(old: Obj, now: Obj, at: string, out: Change[]): void {
  const was = isObj(old['$defs']) ? old['$defs'] : {};
  const is = isObj(now['$defs']) ? now['$defs'] : {};
  for (const [k, v] of Object.entries(was)) {
    const n = is[k];
    if (n === undefined) out.push({ kind: 'breaking', what: `${at}'s shared part ${k} was removed` });
    else compareSchema(v, n, `${at}<${k}>`, out);
  }
}

/** Compare one contract's shapes, schema by schema. */
export function compareContract(old: ContractShape, now: ContractShape): Change[] {
  const out: Change[] = [];
  for (const [name, s] of Object.entries(old.schemas)) {
    const n = now.schemas[name];
    if (n === undefined) out.push({ kind: 'breaking', what: `${name} was removed` });
    else compareSchema(s, n, name, out);
  }
  for (const name of Object.keys(now.schemas)) if (!(name in old.schemas)) out.push({ kind: 'additive', what: `${name} is new` });
  return out;
}

/** `<service>/<major>.<minor>`, as numbers; a version with no minor is at minor 0. */
export function versionOf(v: string): { service: string; major: number; minor: number } | undefined {
  const g = /^(?<service>[a-z][a-z0-9-]*)\/(?<major>\d+)(?:\.(?<minor>\d+))?$/.exec(v)?.groups;
  const service = g?.['service'];
  const major = g?.['major'];
  if (service === undefined || major === undefined) return undefined;
  return { service, major: Number(major), minor: Number(g?.['minor'] ?? 0) };
}

const SHOWN = 3;
const listed = (cs: readonly Change[]): string => `${cs.slice(0, SHOWN).map((c) => c.what).join('; ')}${cs.length > SHOWN ? `; and ${String(cs.length - SHOWN)} more` : ''}`;

/**
 * The version rule for one contract file: `base` is main's shapes (undefined for a new file),
 * `now` this tree's. A file with no version (shared shapes) is checked where it is carried.
 */
export function checkVersionRule(where: string, base: ContractShape | undefined, now: ContractShape): Finding[] {
  if (base === undefined || now.version === null) return [];
  const changes = compareContract(base, now);
  if (changes.length === 0) return [];
  const was = base.version === null ? undefined : versionOf(base.version);
  const is = versionOf(now.version);
  if (is === undefined) return [{ rule: 'A8', where, message: `speaks "${now.version}", which is not <service>/<major>.<minor>.` }];
  if (was === undefined || was.service !== is.service) return [];
  const breaking = changes.filter((c) => c.kind === 'breaking');
  if (breaking.length > 0) {
    if (is.major > was.major) return [];
    return [{ rule: 'A8', where, message: `changes ${now.version} in a way older readers refuse (${listed(breaking)}). Keep the old shape and add beside it, or bump the major to ${is.service}/${String(was.major + 1)}.0.` }];
  }
  if (is.major > was.major || (is.major === was.major && is.minor > was.minor)) return [];
  return [{ rule: 'A8', where, message: `adds to ${now.version} (${listed(changes)}) but keeps its version. Bump the minor to ${is.service}/${String(was.major)}.${String(was.minor + 1)}.` }];
}

/** Where the shapes of every contract are kept, as main had them when this tree was branched. */
export const SHAPES_FILE = 'packages/contracts/shapes.json';

/** `shapes.json` as written: one schema per line, so a change shows as the lines of the schemas it touched. */
export function writeShapes(shapes: Readonly<Record<string, ContractShape>>): string {
  const files = Object.entries(shapes).map(([file, c]) => {
    const schemas = Object.entries(c.schemas).map(([name, s]) => `      ${JSON.stringify(name)}: ${JSON.stringify(s)}`);
    return `  ${JSON.stringify(file)}: {\n    "version": ${JSON.stringify(c.version)},\n    "schemas": {${schemas.length > 0 ? `\n${schemas.join(',\n')}\n    ` : ''}}\n  }`;
  });
  return `{\n${files.join(',\n')}\n}\n`;
}

export function isJson(v: unknown): v is Json {
  if (v === null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return true;
  if (Array.isArray(v)) return v.every(isJson);
  return typeof v === 'object' && Object.values(v).every(isJson);
}

/** Read `shapes.json` text back; undefined when it is not one (the caller names the file). */
export function readShapes(text: string): Record<string, ContractShape> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const out: Record<string, ContractShape> = {};
  for (const [file, c] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isJson(c) || typeof c !== 'object' || c === null || Array.isArray(c)) return undefined;
    const version = c['version'];
    const schemas = c['schemas'];
    if (!(version === null || typeof version === 'string') || typeof schemas !== 'object' || schemas === null || Array.isArray(schemas)) return undefined;
    const proven: Record<string, Json> = {};
    for (const [name, s] of Object.entries(schemas)) {
      if (!isJson(s)) return undefined;
      proven[name] = s;
    }
    out[file] = { version, schemas: proven };
  }
  return out;
}

/** What the contracts check reads: this tree's shapes and files, the kept file, and main's. */
export interface ContractsInput {
  now: Readonly<Record<string, ContractShape>>;
  /** The `.ts` files of packages/contracts/src. */
  sources: readonly string[];
  listed: readonly string[];
  notContracts: readonly string[];
  kept: string | undefined;
  /** Main's `shapes.json`: its text, `absent` when main has none yet, or why it could not be read. */
  base: { text: string } | { absent: true } | { unreadable: string };
}

export function checkContracts(i: ContractsInput): Finding[] {
  const out: Finding[] = [];
  for (const f of i.sources) {
    if (!i.listed.includes(f) && !i.notContracts.includes(f)) out.push({ rule: 'A8', where: `packages/contracts/src/${f}`, message: 'is not in CONTRACT_FILES (packages/contracts/src/shapes.ts). List it with the version it speaks, so its shapes are kept and compared.' });
  }
  const fresh = writeShapes(i.now);
  if (i.kept !== fresh) out.push({ rule: 'A8', where: SHAPES_FILE, message: `${i.kept === undefined ? 'is missing' : 'differs from the contracts in this tree'}. Run npm run contracts:shapes and commit it.` });
  if ('absent' in i.base) return out;
  if ('unreadable' in i.base) return [...out, { rule: 'A8', where: SHAPES_FILE, message: `could not be compared with main's: ${i.base.unreadable}` }];
  const base = readShapes(i.base.text);
  if (base === undefined) return [...out, { rule: 'A8', where: SHAPES_FILE, message: 'on main is not a shapes file, so this tree cannot be compared with it.' }];
  for (const [file, c] of Object.entries(i.now)) out.push(...checkVersionRule(`packages/contracts/src/${file}`, base[file], c));
  return out;
}
