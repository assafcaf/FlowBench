import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AssistantEvent, CommandRequest, EngineAgent, EngineEventBody, EventPage, ResumeHalt, ServiceErrorSchema, checkEvent, isSkipped, mustUnderstand, readAnswer, readCommand, readEngineEvent, readEvent, tolerant } from '../src/index.js';

describe('readers (ADR-0055): commands strict, answers tolerant, from one schema', () => {
  const Inner = z.strictObject({ b: z.number().int(), d: z.string().default('x') });
  const Outer = z.strictObject({
    a: z.string().min(1),
    list: z.array(Inner).max(2),
    opt: Inner.optional(),
    either: z.discriminatedUnion('k', [z.strictObject({ k: z.literal('one'), x: z.number() }), z.strictObject({ k: z.literal('two') })]),
    rec: z.record(z.string(), Inner),
    tup: z.tuple([Inner], Inner),
    piped: z.strictObject({ n: z.string() }).transform((v) => v.n.length),
    loose: z.looseObject({ l: z.number() }),
    lazy: z.lazy(() => Inner).nullable(),
    refined: z.strictObject({ p: z.number() }).refine((v) => v.p > 0, 'p is positive'),
  });
  const good = { a: 'a', list: [{ b: 1 }], either: { k: 'one', x: 1 }, rec: { r: { b: 2 } }, tup: [{ b: 3 }, { b: 4 }], piped: { n: 'abc' }, loose: { l: 1 }, lazy: { b: 5 }, refined: { p: 1 } };
  const extra = { ...good, newTop: 1, list: [{ b: 1, newIn: true }], either: { k: 'one', x: 1, more: 2 }, rec: { r: { b: 2, z: 0 } }, tup: [{ b: 3, y: 1 }, { b: 4, y: 2 }], piped: { n: 'abc', m: 1 }, loose: { l: 1, kept: 'yes' }, lazy: { b: 5, w: 1 }, refined: { p: 1, q: 2 } };

  it('a command with an unknown field is refused, naming it, at any depth', () => {
    const r = readCommand(Outer, { ...good, newTop: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/newTop/);
    expect(readCommand(Outer, { ...good, list: [{ b: 1, newIn: true }] }).ok).toBe(false);
  });

  it('an answer with extra fields at any depth is read, the extras dropped and everything else kept', () => {
    const r = readAnswer(Outer, extra);
    expect(r).toEqual({ ok: true, value: { ...good, list: [{ b: 1, d: 'x' }], rec: { r: { b: 2, d: 'x' } }, tup: [{ b: 3, d: 'x' }, { b: 4, d: 'x' }], piped: 3, loose: { l: 1, kept: 'yes' }, lazy: { b: 5, d: 'x' } } });
  });

  it('an answer is still proven: a missing field, a wrong type, a bound, a refinement or an unknown closed-union option is refused', () => {
    expect(readAnswer(Outer, { ...good, a: undefined }).ok).toBe(false);
    expect(readAnswer(Outer, { ...good, a: '' }).ok).toBe(false);
    expect(readAnswer(Outer, { ...good, list: [{ b: 1 }, { b: 1 }, { b: 1 }] }).ok).toBe(false);
    expect(readAnswer(Outer, { ...good, refined: { p: -1 } }).ok).toBe(false);
    expect(readAnswer(Outer, { ...good, either: { k: 'three' } }).ok).toBe(false);
  });

  it('derives each tolerant schema once, and leaves the strict one as it was', () => {
    expect(tolerant(Outer)).toBe(tolerant(Outer));
    expect(Outer.safeParse(extra).success).toBe(false);
    const leaf = z.string();
    expect(tolerant(leaf)).toBe(leaf);
  });

  it('a schema that refers to itself is read to any depth', () => {
    type Node = { n: number; kids: Node[] };
    const N: z.ZodType<Node> = z.strictObject({ n: z.number(), get kids() { return z.array(N); } });
    expect(readAnswer(N, { n: 1, x: 0, kids: [{ n: 2, y: 0, kids: [] }] })).toEqual({ ok: true, value: { n: 1, kids: [{ n: 2, kids: [] }] } });
    expect(readCommand(N, { n: 1, kids: [{ n: 2, y: 0, kids: [] }] }).ok).toBe(false);
  });

  it('the real contracts: an engine agent answer with a field a newer engine added is read; an engine command with an unknown field is refused', () => {
    expect(readAnswer(EngineAgent, { target: 'claude-code', harnesses: ['claude-code'], signIn: [], fromTheFuture: { x: 1 } }).ok).toBe(true);
    expect(readAnswer(EventPage, { runId: 'run-1', events: [], last: 0, cursor: 'new' }).ok).toBe(true);
    expect(readAnswer(ServiceErrorSchema, { code: 'invalid', message: 'm', retryable: false, hint: 'new' }).ok).toBe(true);
    const cmd = { id: 'r-1', type: 'stop', v: 1, at: '2026-12-06T10:00:00.000Z', by: { client: 'gateway' }, idempotencyKey: 'k-1', runId: 'run-1', body: {} };
    expect(readCommand(CommandRequest, cmd).ok).toBe(true);
    const typo = readCommand(CommandRequest, { ...cmd, idempotencyKeys: 'k-1' });
    expect(typo.ok).toBe(false);
    if (!typo.ok) expect(typo.error.message).toMatch(/idempotencyKeys/);
  });
});

describe('readEvent: an open union skips a type a newer minor added', () => {
  const at = '2026-12-06T10:00:00.000Z';
  it('a known engine event with an extra field is read; an unknown type is skipped with its place; a line with no type is refused', () => {
    const known = readEngineEvent({ seq: 3, at, type: 'Stopped', extra: 1 });
    expect(known).toEqual({ ok: true, value: { type: 'Stopped', seq: 3, at } });
    const unknown = readEngineEvent({ seq: 4, at, type: 'SomethingNew', x: 1 });
    expect(unknown).toEqual({ ok: true, value: { unknownType: 'SomethingNew', seq: 4, at } });
    if (unknown.ok) expect(isSkipped(unknown.value)).toBe(true);
    expect(readEngineEvent({ seq: 5, at }).ok).toBe(false);
    expect(readEngineEvent({ seq: 5, at, type: 'Stopped', key: 7 }).ok).toBe(false);
    expect(readEngineEvent(null).ok).toBe(false);
  });

  it("the run's own halt and its way on (ADR-0051 amendment 2) are read; a reader from before them skips both", () => {
    const halted = { type: 'RunHalted', effect: 'fx9', why: 'The end could not read the checkout.', kind: 'worker', offBranch: { expected: 'flowbench/run', on: 'x' } };
    const resumed = { type: 'RunHaltResumed', halt: 'halt10', action: 'rebranch', by: 'dana', key: 'k1' };
    expect(checkEvent({ ...halted, seq: 10, at })).toEqual({ ok: true, value: { ...halted, seq: 10, at } });
    expect(checkEvent({ ...resumed, seq: 11, at })).toEqual({ ok: true, value: { ...resumed, seq: 11, at } });
    // strict in the engine's own reading: the halt names its effect and its kind
    expect(checkEvent({ type: 'RunHalted', why: 'x', kind: 'worker', seq: 10, at }).ok).toBe(false);
    expect(checkEvent({ type: 'RunHaltResumed', halt: 'halt10', action: 'abandon', seq: 11, at }).ok).toBe(false);
    // a reader from before them: the union of the types it knew, open as the engine's is
    const older = z.discriminatedUnion('type', [z.strictObject({ type: z.literal('Halted'), inst: z.string() }), z.strictObject({ type: z.literal('HaltResumed'), halt: z.string() })]).meta({ open: true });
    expect(EngineEventBody.options.some((o) => o.shape.type.value === 'RunHalted')).toBe(true);
    expect(readEvent(older, halted)).toEqual({ ok: true, value: { unknownType: 'RunHalted' } });
    expect(readEvent(older, resumed)).toEqual({ ok: true, value: { unknownType: 'RunHaltResumed' } });
  });

  it('a halt gone on in a new worktree (ADR-0049 amendment 4) is read; a reader from before it refuses the log by name', () => {
    const resumed = { type: 'HaltResumed', halt: 'halt3', inst: 'main:a', action: 'newWorktree', note: 'Stay on your branch.', by: 'dana' };
    expect(checkEvent({ ...resumed, seq: 4, at })).toEqual({ ok: true, value: { ...resumed, seq: 4, at } });
    expect(ResumeHalt.safeParse({ halt: 'halt3', action: 'newWorktree' }).success).toBe(true);
    // a reader from engine/1.10: the four ways on it knew, must-understand as the engine's are
    const before = mustUnderstand(['retry', 'continue', 'untrack', 'rebranch'], (v) => `This run went on from a halt by "${v}", which a newer engine does: update FlowBench.`);
    const older = z.discriminatedUnion('type', [z.strictObject({ type: z.literal('HaltResumed'), halt: z.string(), inst: z.string(), action: before, note: z.string().optional(), by: z.string().optional() })]).meta({ open: true });
    const r = readEvent(older, resumed);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('This run went on from a halt by "newWorktree", which a newer engine does: update FlowBench.');
    expect(readEvent(older, { ...resumed, action: 'rebranch' }).ok).toBe(true);
  });

  it('an assistant event of a new type is skipped; a known one is proven', () => {
    const head = { seq: 1, at, conversation: 'c-1', turn: 't-1' };
    expect(readEvent(AssistantEvent, { ...head, type: 'brand.new' })).toEqual({ ok: true, value: { unknownType: 'brand.new' } });
    expect(readEvent(AssistantEvent, { ...head, type: 'notice' }).ok).toBe(false);
    expect(readEvent(AssistantEvent, [1]).ok).toBe(false);
    expect(readEvent(AssistantEvent, { ...head, type: '' }).ok).toBe(false);
  });
});
