/**
 * Contracts evolve by the version rule (ADR-0055, rule A8): a change older parties accept bumps the
 * minor, any other change bumps the major. Which changes those are depends on the direction a shape
 * travels:
 *
 * - An **answer** (a reply, an event, anything a client reads; the default) is read tolerantly:
 *   readers drop fields they do not know and skip the event types of an open union. So a new field
 *   (optional or not), a field now always sent, a union option or enum value no longer sent, and a
 *   new option of an open union are **additive**. A field removed or made optional, and a new option
 *   of a closed union or a new enum value (an older reader refuses it), are **breaking**.
 * - A **command** (what a service accepts; marked `.meta({ direction: 'command' })`) is read
 *   strictly by the service, so the service may only accept more: a new optional field, a field it
 *   no longer requires, a new union option or enum value are **additive**. A field removed (older
 *   clients still send it), a new required field, a field now required, or an option or value no
 *   longer accepted are **breaking**.
 * - Either way: a new exported shape is additive; a shape removed, or a type, bound or pattern
 *   changed, is breaking. A string constant that becomes a pattern its old value still matches (a
 *   version literal opened to its major, `sameMajor`) is additive.
 * - Either way, a new value of a **must-understand** field (`mustUnderstand()` in contracts) is
 *   additive: older readers refuse the record in plain words by design, never read it wrongly
 *   (ADR-0055 item 1).
 *
 * Pure: the shapes come in as JSON (`contractShapes()` now, `shapes.json` on main), findings go out.
 */
import type { ContractShape, Json } from '@flowbench/contracts';
import type { Finding } from './findings.js';

/** Which way a shape travels: read by clients (`answer`) or accepted by a service (`command`). */
export type Direction = 'answer' | 'command';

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
const WALKED = new Set(['properties', 'required', 'anyOf', 'oneOf', '$defs', 'items', 'additionalProperties', 'open', 'description', 'direction', 'enum', 'const', 'pattern']);

/** Compare one node of an old and a new JSON Schema, adding each change found under `at`. */
export function compareSchema(old: Json, now: Json, at: string, out: Change[], dir: Direction = 'answer'): void {
  if (same(old, now)) return;
  if (mustUnderstandGrew(old, now, at, out)) return;
  if (!isObj(old) || !isObj(now)) {
    out.push({ kind: 'breaking', what: `${at} changed` });
    return;
  }
  const keys = new Set([...Object.keys(old), ...Object.keys(now)]);
  const other = [...keys].filter((k) => !WALKED.has(k) && !same(old[k], now[k]));
  if (other.length > 0) out.push({ kind: 'breaking', what: `${at} changed its ${other.sort().join(', ')}` });
  compareValue(old, now, at, out);
  compareEnum(old, now, at, out, dir);
  compareObject(old, now, at, out, dir);
  compareOptions(old, now, at, out, dir);
  compareDefs(old, now, at, out, dir);
  for (const k of ['items', 'additionalProperties'] as const) {
    const a = old[k];
    const b = now[k];
    if (a === undefined && b === undefined) continue;
    if (a === undefined || b === undefined) out.push({ kind: 'breaking', what: `${at} changed its ${k}` });
    else compareSchema(a, b, k === 'items' ? `${at}[]` : `${at}.*`, out, dir);
  }
}

/** A constant or a pattern: the same, or a constant opened to a pattern its old value still matches. */
function compareValue(old: Obj, now: Obj, at: string, out: Change[]): void {
  if (same(old['const'], now['const']) && same(old['pattern'], now['pattern'])) return;
  const was = old['const'];
  const pattern = now['pattern'];
  if (typeof was === 'string' && now['const'] === undefined && old['pattern'] === undefined && typeof pattern === 'string' && matches(pattern, was)) {
    out.push({ kind: 'additive', what: `${at} accepts more than ${JSON.stringify(was)} (${pattern})` });
    return;
  }
  const what = !same(old['const'], now['const']) ? 'value' : 'pattern';
  out.push({ kind: 'breaking', what: `${at} changed its ${what}` });
}

function matches(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern, 'u').test(value);
  } catch {
    return false;
  }
}

/** The values of an enum: an answer may send fewer, a command may accept more. */
function compareEnum(old: Obj, now: Obj, at: string, out: Change[], dir: Direction): void {
  const a = old['enum'];
  const b = now['enum'];
  if (same(a, b)) return;
  if (!Array.isArray(a) || !Array.isArray(b)) {
    out.push({ kind: 'breaking', what: `${at} changed what it may be` });
    return;
  }
  const was = new Set(a.map((v) => JSON.stringify(v)));
  const is = new Set(b.map((v) => JSON.stringify(v)));
  const added = [...is].filter((v) => !was.has(v));
  const gone = [...was].filter((v) => !is.has(v));
  if (added.length > 0)
    out.push(dir === 'command' ? { kind: 'additive', what: `${at} accepts ${added.join(', ')} too` } : { kind: 'breaking', what: `${at} may be ${added.join(', ')}, which older readers refuse` });
  if (gone.length > 0)
    out.push(dir === 'command' ? { kind: 'breaking', what: `${at} no longer accepts ${gone.join(', ')}` } : { kind: 'additive', what: `${at} is no longer ${gone.join(', ')}` });
}

/** The keys a field of constants is drawn with: its values, its JSON type and words. */
const VALUE_KEYS = new Set(['$schema', 'const', 'enum', 'type', 'description', 'mustUnderstand']);

/** A field's values, when it is nothing but constants (`const` or `enum`); otherwise undefined. */
function valuesOf(n: Json): Set<string> | undefined {
  if (!isObj(n) || Object.keys(n).some((k) => !VALUE_KEYS.has(k))) return undefined;
  if (n['const'] !== undefined) return new Set([JSON.stringify(n['const'])]);
  const e = n['enum'];
  return Array.isArray(e) ? new Set(e.map((v) => JSON.stringify(v))) : undefined;
}

/**
 * A must-understand field (ADR-0055 item 1) that only gained values: additive, each new value named.
 * An older reader refuses a record holding one, in plain words, by design. Anything else about the
 * field (a value lost, another type) is compared as usual.
 */
function mustUnderstandGrew(old: Json, now: Json, at: string, out: Change[]): boolean {
  if (!isObj(now) || now['mustUnderstand'] !== true) return false;
  const was = valuesOf(old);
  const is = valuesOf(now);
  if (was === undefined || is === undefined || [...was].some((v) => !is.has(v))) return false;
  if (isObj(old) && old['type'] !== now['type']) return false;
  for (const v of is) if (!was.has(v)) out.push({ kind: 'additive', what: `${at} has a new value ${v}, which older readers refuse by name (must-understand)` });
  return true;
}

function compareObject(old: Obj, now: Obj, at: string, out: Change[], dir: Direction): void {
  const was = isObj(old['properties']) ? old['properties'] : {};
  const is = isObj(now['properties']) ? now['properties'] : {};
  const wasReq = names(old['required']);
  const isReq = names(now['required']);
  const command = dir === 'command';
  for (const [k, v] of Object.entries(was)) {
    const n = is[k];
    if (n === undefined) {
      out.push({ kind: 'breaking', what: `${at}.${k} was removed` });
      continue;
    }
    if (wasReq.has(k) && !isReq.has(k)) out.push(command ? { kind: 'additive', what: `${at}.${k} may be left out` } : { kind: 'breaking', what: `${at}.${k} is no longer required` });
    if (!wasReq.has(k) && isReq.has(k)) out.push(command ? { kind: 'breaking', what: `${at}.${k} became required` } : { kind: 'additive', what: `${at}.${k} is always sent` });
    compareSchema(v, n, `${at}.${k}`, out, dir);
  }
  for (const k of Object.keys(is)) {
    if (k in was) continue;
    if (!isReq.has(k)) out.push({ kind: 'additive', what: `${at}.${k} is a new optional field` });
    else out.push(command ? { kind: 'breaking', what: `${at}.${k} is a new required field` } : { kind: 'additive', what: `${at}.${k} is a new field, which older readers drop` });
  }
}

/**
 * What names an option of a union: its discriminating constants (`type=RunStarted`), else its place.
 * Only a required field discriminates: an optional constant (a field a minor adds) is part of the
 * option, compared with it, never what names it.
 */
function optionKey(o: Json, i: number): string {
  if (isObj(o) && isObj(o['properties'])) {
    const required = names(o['required']);
    const consts = Object.entries(o['properties'])
      .filter(([k, p]) => required.has(k) && isObj(p) && p['const'] !== undefined)
      .map(([k, p]) => `${k}=${isObj(p) ? JSON.stringify(p['const']) : ''}`);
    if (consts.length > 0) return consts.sort().join(',');
  }
  return `#${String(i)}`;
}

/**
 * Whether union option `now` is option `old` with some of its constants opened to patterns that
 * still match them: every other constant is the same, and at least one was opened.
 */
function opened(old: Json, now: Json): boolean {
  if (!isObj(old) || !isObj(now) || !isObj(old['properties']) || !isObj(now['properties'])) return false;
  const nowProps = now['properties'];
  let any = false;
  for (const [k, p] of Object.entries(old['properties'])) {
    if (!isObj(p) || p['const'] === undefined) continue;
    const n = nowProps[k];
    if (!isObj(n)) return false;
    if (same(n['const'], p['const'])) continue;
    const pattern = n['pattern'];
    if (n['const'] !== undefined || typeof pattern !== 'string' || typeof p['const'] !== 'string' || !matches(pattern, p['const'])) return false;
    any = true;
  }
  return any;
}

function compareOptions(old: Obj, now: Obj, at: string, out: Change[], dir: Direction): void {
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
    const paired = new Set<string>();
    for (const [key, o] of before) {
      // an option whose version constant was opened to its major (sameMajor) is the same option
      const sameKey = after.has(key) ? key : [...after.entries()].find(([k, n]) => !before.has(k) && !paired.has(k) && opened(o, n))?.[0];
      const n = sameKey === undefined ? undefined : after.get(sameKey);
      if (sameKey === undefined || n === undefined) {
        out.push(dir === 'command' ? { kind: 'breaking', what: `${at} no longer accepts ${key}` } : { kind: 'additive', what: `${at} no longer sends ${key}` });
        continue;
      }
      paired.add(sameKey);
      compareSchema(o, n, `${at}(${key})`, out, dir);
    }
    for (const key of after.keys()) {
      if (before.has(key) || paired.has(key)) continue;
      if (dir === 'command') out.push({ kind: 'additive', what: `${at} accepts a new option ${key}` });
      else out.push(open ? { kind: 'additive', what: `${at} has a new option ${key}, which older readers skip` } : { kind: 'breaking', what: `${at} has a new option ${key}, which older readers refuse` });
    }
  }
}

function compareDefs(old: Obj, now: Obj, at: string, out: Change[], dir: Direction): void {
  const was = isObj(old['$defs']) ? old['$defs'] : {};
  const is = isObj(now['$defs']) ? now['$defs'] : {};
  for (const [k, v] of Object.entries(was)) {
    const n = is[k];
    if (n === undefined) out.push({ kind: 'breaking', what: `${at}'s shared part ${k} was removed` });
    else compareSchema(v, n, `${at}<${k}>`, out, dir);
  }
}

/** The direction a schema travels: `command` when it is marked so, else `answer`. */
export function directionOf(schema: Json | undefined): Direction {
  return isObj(schema) && schema['direction'] === 'command' ? 'command' : 'answer';
}

/** Compare one contract's shapes, schema by schema. */
export function compareContract(old: ContractShape, now: ContractShape): Change[] {
  const out: Change[] = [];
  for (const [name, s] of Object.entries(old.schemas)) {
    const n = now.schemas[name];
    if (n === undefined) out.push({ kind: 'breaking', what: `${name} was removed` });
    else compareSchema(s, n, name, out, directionOf(n));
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
    const loosened = breaking.some((c) => c.what.endsWith('is no longer required'));
    const hint = loosened ? ' A shape a service accepts is a command: mark it .meta({ direction: \'command\' }), and it may loosen.' : '';
    return [{ rule: 'A8', where, message: `changes ${now.version} in a way older readers refuse (${listed(breaking)}). Keep the old shape and add beside it, or open the major ${is.service}/${String(was.major + 1)}.0: add ${CHANGES_DIR}/${is.service}/${String(was.major + 1)}/major.md saying what breaks.${hint}` }];
  }
  if (is.major > was.major || (is.major === was.major && is.minor > was.minor)) return [];
  return [{ rule: 'A8', where, message: `adds to ${now.version} (${listed(changes)}) but keeps its version. Add a change file, ${CHANGES_DIR}/${is.service}/${String(was.major)}/<what-changed>.md, with one line on what it adds: the version is worked out from those files.` }];
}

/** Where the shapes of every contract are kept, as main had them when this tree was branched. */
export const SHAPES_FILE = 'packages/contracts/shapes.json';

/** `shapes.json` as written: one schema per line, so a change shows as the lines of the schemas it touched. */
export function writeShapes(shapes: Readonly<Record<string, ContractShape>>): string {
  const files = Object.entries(shapes).map(([file, c]) => {
    const schemas = Object.entries(c.schemas).map(([name, s]) => `      ${JSON.stringify(name)}: ${JSON.stringify(s)}`);
    return `  ${JSON.stringify(file)}: {\n    "version": ${JSON.stringify(majorOnly(c.version))},\n    "schemas": {${schemas.length > 0 ? `\n${schemas.join(',\n')}\n    ` : ''}}\n  }`;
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
  /** The services' request doors (`REQUEST_DOORS`), read. */
  doors?: readonly { path: string; text: string }[];
  /**
   * The change files (`changes/<contract>/<major>/<slug>.md`, relative to CHANGES_DIR) in this tree
   * and where it branched from main (undefined: git could not say). ADR-0055 item 7.
   */
  changes?: { now: readonly string[]; base: readonly string[] | undefined };
}

/** Where the change files are: a contract's version is worked out from them (packages/contracts/versions.mjs). */
export const CHANGES_DIR = 'packages/contracts/changes';

/** A contract's version as its change files give it: its highest major, and that major's files but `major.md`. */
export function versionFromChanges(name: string, files: readonly string[]): string | undefined {
  const byMajor = new Map<number, number>();
  for (const f of files) {
    const g = /^(?<n>[a-z][a-z0-9-]*)\/(?<m>\d+)\/(?<file>[^/]+\.md)$/u.exec(f)?.groups;
    if (g?.['n'] !== name) continue;
    const m = Number(g['m']);
    byMajor.set(m, (byMajor.get(m) ?? 0) + (g['file'] === 'major.md' ? 0 : 1));
  }
  if (byMajor.size === 0) return undefined;
  const major = Math.max(...byMajor.keys());
  return `${name}/${String(major)}.${String(byMajor.get(major) ?? 0)}`;
}

/** A change file on main that this tree no longer has: a version could go down (tech-lead condition (a)). */
export function checkChangesKept(now: readonly string[], base: readonly string[]): Finding[] {
  const kept = new Set(now);
  return base.filter((f) => !kept.has(f)).map((f) => ({ rule: 'A8', where: `${CHANGES_DIR}/${f}`, message: 'is on main but not in this tree. A change file is never removed or renamed, so a version never goes down: put it back as it was.' }));
}

/** The major alone (`gateway/1`): what shapes.json keeps, so two PRs that each add a change never touch the same line. */
export const majorOnly = (v: string | null): string | null => (v === null ? null : (/^([a-z][a-z0-9-]*\/\d+)/u.exec(v)?.[1] ?? v));

export function checkContracts(i: ContractsInput): Finding[] {
  const out: Finding[] = [...checkRequestDirections(i.doors ?? [], i.now)];
  for (const f of i.sources) {
    if (!i.listed.includes(f) && !i.notContracts.includes(f)) out.push({ rule: 'A8', where: `packages/contracts/src/${f}`, message: 'is not in CONTRACT_FILES (packages/contracts/src/shapes.ts). List it with the version it speaks, so its shapes are kept and compared.' });
  }
  const fresh = writeShapes(i.now);
  if (i.kept !== fresh) out.push({ rule: 'A8', where: SHAPES_FILE, message: `${i.kept === undefined ? 'is missing' : 'differs from the contracts in this tree'}. Run npm run contracts:shapes and commit it.` });
  if ('absent' in i.base) return out;
  if ('unreadable' in i.base) return [...out, { rule: 'A8', where: SHAPES_FILE, message: `could not be compared with main's: ${i.base.unreadable}` }];
  const base = readShapes(i.base.text);
  if (base === undefined) return [...out, { rule: 'A8', where: SHAPES_FILE, message: 'on main is not a shapes file, so this tree cannot be compared with it.' }];
  if (i.changes?.base !== undefined) out.push(...checkChangesKept(i.changes.now, i.changes.base));
  for (const [file, c] of Object.entries(i.now)) {
    const was = base[file];
    // main's version from its change files; before change files began, from its shapes.json
    const name = c.version === null ? undefined : versionOf(c.version)?.service;
    const onMain = name === undefined || i.changes?.base === undefined ? undefined : versionFromChanges(name, i.changes.base);
    out.push(...checkVersionRule(`packages/contracts/src/${file}`, was === undefined || onMain === undefined ? was : { ...was, version: onMain }, c));
  }
  return out;
}

/** The files where a service reads what it is asked: its HTTP routes, its live stream, its worker channel. */
export const REQUEST_DOORS = (path: string): boolean => /^packages\/[^/]+\/src\/http\.ts$/u.test(path) || path === 'packages/gateway/src/live.ts' || path === 'packages/engine-server/src/channel.ts';

const STRICT_READ = /\b(?:check|readCommand)\(\s*([A-Z][A-Za-z0-9]*)\s*,|\b([A-Z][A-Za-z0-9]*)\.safeParse\(/gu;

/**
 * Every contract shape a service reads strictly at its door (a request body, a query, a path part,
 * a header, a worker message) is a command, and says so (`.meta({ direction: 'command' })`), so
 * the version rule holds it to what a command may change: an unmarked one could add a required
 * field without the check noticing (tech-lead ruling on ADR-0055).
 */
export function checkRequestDirections(doors: readonly { path: string; text: string }[], shapes: Readonly<Record<string, ContractShape>>): Finding[] {
  const direction = new Map<string, Direction>();
  for (const c of Object.values(shapes)) for (const [name, s] of Object.entries(c.schemas)) direction.set(name, directionOf(s));
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const d of doors) {
    const lines = d.text.split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(STRICT_READ)) {
        const name = m[1] ?? m[2];
        if (name === undefined || direction.get(name) !== 'answer' || seen.has(name)) continue;
        seen.add(name);
        out.push({ rule: 'A8', where: `${d.path}:${String(i + 1)}`, message: `reads ${name} strictly, as what the service is asked, but ${name} is not marked a command. Add .meta({ direction: 'command' }) where it is defined, so the version rule holds it to what a command may change.` });
      }
    });
  }
  return out;
}
