/**
 * How a contract is read (ADR-0055). One schema, two readers:
 *
 * - **A command is read strictly** (`readCommand`). A service refuses a field it does not know in
 *   what it is asked to do: a misspelt field must never be dropped in silence.
 * - **An answer, an event or a stream is read tolerantly** (`readAnswer`, `readEvent`). A client
 *   ignores fields it does not know, within the same major version, because a minor version only
 *   adds (ADR-0003). An older client keeps working while a newer service runs beside it: in dev
 *   mode, while an image is replaced, in any rolling deploy.
 *
 * The contracts are written once, with `z.strictObject` (the command's reading). `tolerant()`
 * derives the answer's reading from the same schema, so no contract chooses on its own and the
 * two readers can never drift apart.
 */
import { z } from 'zod';
import { check, compatibility, fail, issuesText, ok, type Result, type ServiceError } from './envelope.js';

/** Any schema, as zod's core names it (a child of a schema is one). */
type Schema = z.core.$ZodType;

/** Each schema's tolerant reading, and back: what `tolerant()` already derived. */
const derived = new WeakMap<Schema, Schema>();
const origin = new WeakMap<Schema, Schema>();
const derivedFrom = <S extends Schema>(of: S, t: Schema): t is S => origin.get(t) === of;

/**
 * The same schema, with every object (at any depth) dropping the fields it does not know instead
 * of refusing them. Everything else is kept: required fields, types, bounds, refinements, defaults,
 * transforms and closed unions. A `looseObject` stays loose. Derived once per schema.
 */
export function tolerant<S extends Schema>(schema: S): S {
  const known = derived.get(schema);
  if (known !== undefined && derivedFrom(schema, known)) return known;
  const made = derive(schema);
  derived.set(schema, made);
  origin.set(made, schema);
  return made;
}

/** One level: rebuild the node over its tolerant children. A leaf (a string, a literal…) is itself. */
function derive<S extends Schema>(s: S): S {
  if (s instanceof z.ZodObject) {
    const old = s.shape;
    const shape: Record<string, Schema> = {};
    // getters, so a schema that refers to itself through its shape is walked only as far as it is read
    for (const k of Object.keys(old)) Object.defineProperty(shape, k, { enumerable: true, get: () => tolerant(field(old, k)) });
    const catchall = s._zod.def.catchall;
    return s.clone({ ...s._zod.def, shape, catchall: catchall === undefined || catchall instanceof z.ZodNever ? undefined : tolerant(catchall) });
  }
  if (s instanceof z.ZodArray) return s.clone({ ...s._zod.def, element: tolerant(s._zod.def.element) });
  if (s instanceof z.ZodUnion) return s.clone({ ...s._zod.def, options: s._zod.def.options.map((o) => tolerant(o)) });
  if (s instanceof z.ZodIntersection) return s.clone({ ...s._zod.def, left: tolerant(s._zod.def.left), right: tolerant(s._zod.def.right) });
  if (s instanceof z.ZodOptional) return s.clone({ ...s._zod.def, innerType: tolerant(s._zod.def.innerType) });
  if (s instanceof z.ZodNullable) return s.clone({ ...s._zod.def, innerType: tolerant(s._zod.def.innerType) });
  if (s instanceof z.ZodDefault) return s.clone({ ...s._zod.def, innerType: tolerant(s._zod.def.innerType) });
  if (s instanceof z.ZodPrefault) return s.clone({ ...s._zod.def, innerType: tolerant(s._zod.def.innerType) });
  if (s instanceof z.ZodCatch) return s.clone({ ...s._zod.def, innerType: tolerant(s._zod.def.innerType) });
  if (s instanceof z.ZodReadonly) return s.clone({ ...s._zod.def, innerType: tolerant(s._zod.def.innerType) });
  if (s instanceof z.ZodNonOptional) return s.clone({ ...s._zod.def, innerType: tolerant(s._zod.def.innerType) });
  if (s instanceof z.ZodPipe) return s.clone({ ...s._zod.def, in: tolerant(s._zod.def.in), out: tolerant(s._zod.def.out) });
  if (s instanceof z.ZodRecord) return s.clone({ ...s._zod.def, valueType: tolerant(s._zod.def.valueType) });
  if (s instanceof z.ZodMap) return s.clone({ ...s._zod.def, keyType: tolerant(s._zod.def.keyType), valueType: tolerant(s._zod.def.valueType) });
  if (s instanceof z.ZodSet) return s.clone({ ...s._zod.def, valueType: tolerant(s._zod.def.valueType) });
  if (s instanceof z.ZodTuple) {
    const rest = s._zod.def.rest;
    return s.clone({ ...s._zod.def, items: s._zod.def.items.map((i) => tolerant(i)), rest: rest === null ? null : tolerant(rest) });
  }
  if (s instanceof z.ZodLazy) {
    const getter = s._zod.def.getter;
    const def = { ...s._zod.def, getter: () => tolerant(getter()) };
    // zod keeps the resolved inner schema on the def: the copy must resolve its own
    Reflect.deleteProperty(def, '_cachedInner');
    return s.clone(def);
  }
  return s;
}

function field(shape: Readonly<Record<string, Schema>>, k: string): Schema {
  const f = shape[k];
  if (f === undefined) throw new Error(`tolerant(): the shape lost its field "${k}" while it was read`);
  return f;
}

/** The marker a must-understand field carries into the contract's shape (ADR-0055 item 1). */
export const MUST_UNDERSTAND = 'mustUnderstand';

/**
 * A field whose value changes what the whole record means (ADR-0055 item 1), such as a run folder's
 * layout: a reader that meets a value it does not know refuses the record with `refusal(value)`,
 * in plain words, and never reads past it (which a tolerant reader would do with a field it does
 * not know). So a newer minor may add a value here: older readers fail loudly by design. Like a
 * critical extension of a certificate. The contract check counts a new value as additive.
 */
export function mustUnderstand<const V extends readonly [z.core.util.Literal, ...z.core.util.Literal[]]>(values: V, refusal: (value: string) => string): z.ZodLiteral<V[number]> {
  return z.literal(values, { error: (iss) => refusal(String(iss.input)) }).meta({ [MUST_UNDERSTAND]: true });
}

/** Read a command (or any request a service is asked to act on): unknown fields are refused, naming them. */
export function readCommand<S extends z.ZodType>(schema: S, body: unknown): Result<z.infer<S>> {
  return check(schema, body);
}

/** Read another service's answer: fields this reader does not know are dropped, everything else is proven (R4). */
export function readAnswer<S extends z.ZodType>(schema: S, answer: unknown): Result<z.infer<S>> {
  const r = tolerant(schema).safeParse(answer);
  if (r.success) return ok(r.data);
  return fail('invalid', `${issuesText(r.error.issues, 'the answer')}.`, { issues: r.error.issues.map((x) => ({ path: x.path.map(String), message: x.message })) });
}

/**
 * Why `client`, which speaks `wants`, could not read an answer (ADR-0055). When the answer names
 * its contract (`flowbench-contract`) and that is another major, or an older minor than the
 * client's, the reason is the mismatch, in `compatibility()`'s plain words with what to restart.
 * Otherwise the answer broke its own contract, and `broken` says so.
 */
export function unreadable(client: string, wants: string, service: string, speaks: string | null | undefined, broken: { ok: false; error: ServiceError }): { ok: false; error: ServiceError } {
  if (speaks === null || speaks === undefined) return broken;
  const c = compatibility(client, wants, service, [speaks]);
  return c.ok ? broken : c;
}

/** An event of a type this reader does not know: a newer minor added it, and this reader skips it. */
export interface SkippedEvent {
  unknownType: string;
}

/**
 * Read one event of an open union (events are added by a minor version): a known type is proven
 * like an answer; an unknown type is skipped, naming it, so a newer service never stops an older
 * reader; a line with no type at all is refused.
 */
export function readEvent<S extends z.ZodDiscriminatedUnion>(union: S, line: unknown): Result<z.infer<S> | SkippedEvent> {
  const key = union._zod.def.discriminator;
  if (typeof line !== 'object' || line === null || Array.isArray(line)) return fail('invalid', 'An event is not an object.');
  const type: unknown = Object.entries(line).find(([k]) => k === key)?.[1];
  if (typeof type !== 'string' || type.length === 0) return fail('invalid', `An event has no "${key}".`);
  const types = union._zod.propValues[key];
  if (types === undefined || !types.has(type)) return ok({ unknownType: type });
  return readAnswer(union, line);
}

export const isSkipped = (e: object): e is SkippedEvent => 'unknownType' in e;
