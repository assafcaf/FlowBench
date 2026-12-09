/**
 * The Registry's Definitions port, served by the Compiler (docs/compiler-spec.md §4): what it answers
 * holds to the port's contract as `@flowbench/registry` proves it (`compileProven`: the answer's
 * shape, `checkRunPlan`, and the Registry's `Problem` bounds).
 */
import { DocHash, HarnessBuild, Problem, REGISTRY_LIMITS, checkRunPlan } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { definitionsOf, registryProblem, within } from '../src/index.js';
import { ask, compiler, doc, docAt, goldenPlan, NAMES } from './support.js';

/** The answer the Registry's port reads (packages/registry/src/definitions.ts). */
const PortAnswer = z.discriminatedUnion('runnable', [z.strictObject({ runnable: z.literal(true), plan: z.unknown(), harness: DocHash, build: HarnessBuild }), z.strictObject({ runnable: z.literal(false), problems: z.tuple([Problem], Problem) })]);

const { compiler: c } = await compiler();
const port = definitionsOf(c);

describe('definitionsOf', () => {
  it('names itself as the Compiler does (DEF1)', () => {
    expect(port.compiler).toBe(c.name);
  });

  it.each(NAMES)('gives %s its golden run plan and the hash of the harness it runs with (DEF2)', async (name) => {
    const a = PortAnswer.parse(await port.compile(doc(name)));
    if (!a.runnable) throw new Error('did not compile');
    expect(a.plan).toEqual(goldenPlan(name));
    expect(checkRunPlan(a.plan, doc(name).root).ok).toBe(true);
    const h = ask(c, 'harness.compile', { doc: doc(name) });
    expect(h.runnable && h.harness).toBe(a.harness);
    // ADR-0058: the build the Registry keeps is the harness, file for file
    if (h.runnable) expect(a.build.files).toEqual(h.files);
  });

  it('gives a document that does not compile its errors, each a sentence with its rule as a field, and leaves its warnings to the editor (DEF3)', async () => {
    const a = PortAnswer.parse(await port.compile(docAt('fixtures/invalid/c1-loop-from-agent-step.json')));
    if (a.runnable) throw new Error('compiled');
    expect(a.problems[0].rule).toBe('C1');
    expect(a.problems[0].message).not.toMatch(/^[A-Z]{1,2}\d{1,3}: /);
    const direct = ask(c, 'plan.compile', { doc: docAt('fixtures/invalid/c1-loop-from-agent-step.json') });
    if (direct.runnable) throw new Error('compiled');
    expect(a.problems).toHaveLength(direct.problems.filter((p) => p.level === 'error').length);
  });

  it('holds a finding to the Registry\'s bounds, keeping its start (DEF4, K6)', () => {
    const max = REGISTRY_LIMITS.problemChars;
    const long = registryProblem({ rule: 'F1', level: 'error', message: 'x'.repeat(max * 2), where: 'w'.repeat(max * 2) });
    expect(Problem.safeParse(long).success).toBe(true);
    expect(long.message).toHaveLength(max);
    expect(long.message.endsWith('…')).toBe(true);
    expect(long.where?.startsWith('www')).toBe(true);
    expect(registryProblem({ rule: 'F1', level: 'error', message: 'short' })).toEqual({ message: 'short', rule: 'F1' });
    expect(within('abc', 3)).toBe('abc');
    expect(within('abcd', 3)).toBe('ab…');
  });
});
