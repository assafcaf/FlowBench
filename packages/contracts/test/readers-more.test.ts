import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CONTRACT_FILES, NOT_CONTRACT_FILES, contractShapes, partName, partTitle, readAnswer, readAssistantEvent, readAssistantEventPage, sameMajor, tolerant, unreadable } from '../src/index.js';

const at = '2026-12-06T10:00:00.000Z';
const head = { seq: 1, at, conversation: 'c-1', turn: 't-1' };
const notice = { ...head, type: 'notice', text: 'hello' };

describe('tolerant(): every kind of node keeps its rule and drops unknown fields below it', () => {
  const In = z.strictObject({ a: z.number() });
  const cases: Array<[string, z.ZodType, unknown, unknown]> = [
    ['optional', In.optional(), { a: 1, x: 0 }, { a: 1 }],
    ['nullable', In.nullable(), { a: 1, x: 0 }, { a: 1 }],
    ['default', In.default({ a: 2 }), undefined, { a: 2 }],
    ['prefault', In.prefault({ a: 3 }), undefined, { a: 3 }],
    ['catch', In.catch({ a: 4 }), 'nonsense', { a: 4 }],
    ['readonly', In.readonly(), { a: 1, x: 0 }, { a: 1 }],
    ['nonoptional', In.optional().nonoptional(), { a: 1, x: 0 }, { a: 1 }],
    ['intersection', z.intersection(z.object({ a: z.number() }), z.object({ b: z.number() })), { a: 1, b: 2, x: 0 }, { a: 1, b: 2 }],
    ['map', z.map(z.string(), In), new Map([['k', { a: 1, x: 0 }]]), new Map([['k', { a: 1 }]])],
    ['set', z.set(z.number()), new Set([1]), new Set([1])],
    ['tuple', z.tuple([In]), [{ a: 1, x: 0 }], [{ a: 1 }]],
    ['loose catchall', z.object({ a: z.number() }).catchall(In), { a: 1, k: { a: 2, x: 0 } }, { a: 1, k: { a: 2 } }],
  ];
  for (const [name, schema, input, out] of cases) {
    it(name, () => {
      expect(readAnswer(schema, input)).toEqual({ ok: true, value: out });
    });
  }
  it('a leaf, a transform and a promise are themselves', () => {
    const t = z.transform((v: unknown) => v);
    expect(tolerant(t)).toBe(t);
  });
});

describe('the Assistant\'s readers', () => {
  it('a page drops events of a type a newer Assistant added and fields it added; a broken page or event is refused', () => {
    expect(readAssistantEventPage({ conversation: 'c-1', events: [notice, { ...head, seq: 2, type: 'brand.new' }, { ...notice, seq: 3, extra: 1 }], last: 3, more: 1 })).toEqual({ ok: true, value: { conversation: 'c-1', events: [notice, { ...notice, seq: 3 }], last: 3 } });
    expect(readAssistantEventPage({ conversation: 'c-1', events: 'no', last: 1 }).ok).toBe(false);
    expect(readAssistantEventPage({ conversation: 'c-1', events: [{ ...head, type: 'notice' }], last: 1 }).ok).toBe(false);
  });
  it('a stream event: known, skipped at its place, or refused when its place is not one', () => {
    expect(readAssistantEvent(notice)).toEqual({ ok: true, value: notice });
    expect(readAssistantEvent({ ...head, seq: 7, type: 'brand.new' })).toEqual({ ok: true, value: { unknownType: 'brand.new', seq: 7 } });
    expect(readAssistantEvent({ type: 'brand.new', seq: 'x' }).ok).toBe(false);
    expect(readAssistantEvent(5).ok).toBe(false);
  });
});

describe('unreadable: why an answer could not be read', () => {
  const broken = { ok: false as const, error: { code: 'unavailable' as const, message: 'The engine broke engine-api/1.6.', retryable: true } };
  it('another major, or an older minor, is the mismatch in plain words; the same major, or no name, is the answer\'s own fault', () => {
    expect(unreadable('gateway', 'engine-api/1.6', 'engine', 'engine-api/2.0', broken).error.message).toBe('The Gateway speaks engine-api 1, the engine speaks 2: restart the Gateway so both run the same FlowBench version.');
    expect(unreadable('gateway', 'engine-api/1.6', 'engine', 'engine-api/1.2', broken).error.code).toBe('incompatible');
    expect(unreadable('gateway', 'engine-api/1.6', 'engine', 'engine-api/1.9', broken)).toBe(broken);
    expect(unreadable('gateway', 'engine-api/1.6', 'engine', null, broken)).toBe(broken);
    expect(unreadable('gateway', 'engine-api/1.6', 'engine', undefined, broken)).toBe(broken);
  });
});

describe('shapes and names', () => {
  it('every contract file has its shapes, as JSON, with its version', () => {
    const s = contractShapes();
    expect(Object.keys(s)).toEqual(CONTRACT_FILES.map((c) => c.file));
    expect(s['engine-api.ts']?.version).toMatch(/^engine-api\/1\.\d+$/);
    expect(s['envelope.ts']?.version).toBeNull();
    expect(Object.keys(s['engine.ts']?.schemas ?? {})).toContain('EngineEventBody');
    expect(JSON.stringify(s['engine.ts']?.schemas['EngineEventBody'])).toContain('"open":true');
    expect(NOT_CONTRACT_FILES).toContain('readers.ts');
  });
  it('sameMajor takes any minor of the major, and refuses a version that is not one', () => {
    expect(sameMajor('engine/1.0').safeParse('engine/1.7').success).toBe(true);
    expect(sameMajor('engine/1.0').safeParse('engine/2.0').success).toBe(false);
    expect(() => sameMajor('nonsense')).toThrow(/not <service>/);
  });
  it('names parts plainly', () => {
    expect(partTitle('gateway')).toBe('The Gateway');
    expect(partTitle('robot')).toBe('"robot"');
    expect(partName('fleet-api')).toBe('Fleet');
    expect(partTitle('fleet')).toBe('Fleet');
  });
});
