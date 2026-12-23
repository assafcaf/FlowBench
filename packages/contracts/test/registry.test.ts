/** The Registry contract, registry/1.1 (docs/registry-spec.md §2): what it accepts and what it answers. */
import { describe, expect, it } from 'vitest';
import {
  CreateProject,
  DocHash,
  ImportProject,
  ProjectId,
  RegistryAnswers,
  RegistryCommands,
  RegistryEvent,
  RegistryQueries,
  RecordResult,
  RequestEnvelope,
  WorkflowDocument,
  isRegistryCommand,
  isRegistryQuery,
  readAnswer,
  readEvent,
  republishReason,
  runPlanReadable,
  successInterval,
  RUN_PLAN_FORMAT,
  VersionSummary,
} from '../src/index.js';

const doc = { format: 'flowbench.workflow/v1', harness: { name: 'x', version: '0.1.0' }, library: {}, workflows: [], root: 'main', extra: { kept: true } };
const hash = `sha256:${'a'.repeat(64)}`;

describe('registry/1.1', () => {
  it('every request type is a command or a query, never both, and each has an answer (REG52)', () => {
    const commands = Object.keys(RegistryCommands);
    const queries = Object.keys(RegistryQueries);
    expect(commands.filter((c) => queries.includes(c))).toEqual([]);
    expect(Object.keys(RegistryAnswers).sort()).toEqual([...commands, ...queries].sort());
    for (const c of commands) expect([isRegistryCommand(c), isRegistryQuery(c)]).toEqual([true, false]);
    for (const q of queries) expect([isRegistryCommand(q), isRegistryQuery(q)]).toEqual([false, true]);
    expect(isRegistryCommand('toString')).toBe(false);
    expect(isRegistryQuery('constructor')).toBe(false);
  });

  it('a document keeps every field it is sent; only its outer shape is proven (REG53)', () => {
    expect(WorkflowDocument.parse(doc)).toEqual(doc);
    expect(WorkflowDocument.safeParse({ ...doc, format: 'flowbench.workflow/v2' }).success).toBe(false);
    expect(WorkflowDocument.safeParse({ ...doc, root: '' }).success).toBe(false);
    expect(WorkflowDocument.safeParse({ ...doc, workflows: {} }).success).toBe(false);
  });

  it('ids, hashes and names are held to their forms (REG54)', () => {
    for (const ok of ['a', 'pad-2', '0x', 'a'.repeat(64)]) expect(ProjectId.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['', '-a', 'A', 'a_b', 'a b', 'a'.repeat(65)]) expect(ProjectId.safeParse(bad).success, bad).toBe(false);
    expect(DocHash.safeParse(hash).success).toBe(true);
    expect(DocHash.safeParse(`sha256:${'A'.repeat(64)}`).success).toBe(false);
    expect(CreateProject.parse({ project: 'x', name: '  Trimmed  ', doc, note: '' }).name).toBe('Trimmed');
    expect(CreateProject.safeParse({ project: 'x', name: 'X', doc, note: '', more: 1 }).success).toBe(false);
  });

  it('an import brings at least one version and at most its bound (REG55)', () => {
    const v = { version: 1, at: '2026-11-20T10:00:00.000Z', note: '', doc };
    expect(ImportProject.safeParse({ project: 'x', name: 'X', versions: [], draft: doc }).success).toBe(false);
    expect(ImportProject.safeParse({ project: 'x', name: 'X', versions: [v], draft: doc }).success).toBe(true);
    expect(ImportProject.safeParse({ project: 'x', name: 'X', versions: [{ ...v, at: '2026-11-20T10:00:00Z' }], draft: doc }).success).toBe(false);
  });

  it('events are past tense facts of one stream (REG56)', () => {
    const e = { id: 'e1', v: 1, at: '2026-12-02T09:00:00.000Z', stream: 'registry', seq: 1, type: 'VersionPublished', body: { project: 'x', revision: 3, version: 2, hash, runnable: false } };
    expect(RegistryEvent.parse(e)).toEqual(e);
    expect(RegistryEvent.safeParse({ ...e, stream: 'engine' }).success).toBe(false);
    expect(RegistryEvent.safeParse({ ...e, seq: 0 }).success).toBe(false);
    expect(RegistryEvent.safeParse({ ...e, type: 'VersionDeleted' }).success).toBe(false);
  });

  it('a request envelope is strict, and its body is left for its type (REG57)', () => {
    const r = { id: 'r1', type: 'project.list', v: 1, at: '2026-12-02T09:00:00.000Z', by: { client: 'web' }, body: { anything: true } };
    expect(RequestEnvelope.parse(r)).toEqual(r);
    expect(RequestEnvelope.safeParse({ ...r, extra: 1 }).success).toBe(false);
    expect(RequestEnvelope.safeParse({ ...r, idempotencyKey: '' }).success).toBe(false);
  });
});

describe('why a version cannot run (ADR-0058, P7-2)', () => {
  it('reads a run plan format of its own major only', () => {
    expect(runPlanReadable(RUN_PLAN_FORMAT)).toBe(true);
    expect(runPlanReadable('flowbench.runplan/v2')).toBe(false);
    expect(runPlanReadable('flowbench.runplan/v0')).toBe(false);
    expect(runPlanReadable('flowbench.runplan/v1.extra')).toBe(false);
    expect(runPlanReadable('something else')).toBe(false);
  });

  it('acts on an older Registry\'s build-missing as does-not-compile, and refuses a reason it does not know in plain words', () => {
    expect(republishReason('build-missing')).toBe('does-not-compile');
    expect(republishReason('does-not-compile')).toBe('does-not-compile');
    expect(republishReason('plan-unreadable')).toBe('plan-unreadable');
    const r = readAnswer(VersionSummary, { project: 'p', version: 1, hash: `sha256:${'a'.repeat(64)}`, note: '', publishedAt: '2026-12-07T08:00:00.000Z', by: 'x', runnable: false, compiler: 'c', republish: 'a-newer-reason' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('A version cannot run for a reason this FlowBench does not know ("a-newer-reason"): update FlowBench.');
  });
});

describe('results on a version (ADR-0064)', () => {
  it('gives the 95% Wilson interval of a success rate, inside 0 and 1 and exact at none or all (REG90)', () => {
    // reference values: Wilson (1927), as statsmodels' proportion_confint(method="wilson") gives them
    const near = (a: number, b: number): void => {
      expect(Math.abs(a - b)).toBeLessThan(5e-5);
    };
    const half = successInterval(5, 10);
    expect(half.rate).toBe(0.5);
    near(half.low, 0.2366);
    near(half.high, 0.7634);
    const none = successInterval(0, 10);
    expect(none.low).toBe(0);
    near(none.high, 0.2775);
    const all = successInterval(10, 10);
    near(all.low, 0.7225);
    expect(all.high).toBe(1);
    const one = successInterval(1, 1);
    near(one.low, 0.2065);
    for (const [s, t] of [
      [1, 0],
      [3, 2],
      [-1, 2],
      [0.5, 2],
      [1, 2.5],
    ] as const)
      expect(() => successInterval(s, t)).toThrow(RangeError);
  });

  it('records a result as a command whose body is proven, and keeps the event union open (REG91)', () => {
    expect(isRegistryCommand('result.record')).toBe(true);
    expect(isRegistryQuery('result.summary') && isRegistryQuery('result.list')).toBe(true);
    const body = { project: 'x', version: 2, task: 'fix the login bug', trials: 10, successes: 3 };
    expect(RecordResult.parse(body)).toEqual(body);
    expect(RecordResult.safeParse({ ...body, successes: 11 }).success).toBe(false);
    expect(RecordResult.safeParse({ ...body, cost: {} }).success).toBe(false);
    expect(RecordResult.safeParse({ ...body, link: 'javascript:alert(1)' }).success).toBe(false);
    // a reader skips an event type a newer Registry adds (ADR-0055)
    expect(readEvent(RegistryEvent, { type: 'ResultRecorded', seq: 4 })).toEqual({ ok: true, value: { unknownType: 'ResultRecorded' } });
  });
});
