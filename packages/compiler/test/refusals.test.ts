/** What the Compiler refuses, and how it fails (docs/compiler-spec.md §2, docs/failure-modes/compiler.md). */
import { COMPILER_CONTRACT, COMPILER_LIMITS, CompilerAnswers, CompilerQueries, isCompilerQuery } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { Compiler, KitFiles, depthWithin, docBeyondBounds, problemsOf } from '../src/index.js';
import { compiler, doc, kit, refused, req } from './support.js';

const { compiler: c, errors } = await compiler();
const repo = { locks: [], files: {}, base: [], git: { isRepo: true, dirtyPaths: [] } };

describe('the boundary', () => {
  it('proves the envelope before anything reads it (CMP10)', () => {
    expect(refused(c.handle(undefined), 'invalid')).toMatch(/not a FlowBench request/);
    expect(refused(c.handle({ type: 'plan.compile' }), 'invalid')).toMatch(/not a FlowBench request/);
    const extra = req('plan.compile', { doc: doc('mini') }, { more: 1 });
    refused(c.handle(extra), 'invalid');
  });

  it('names an unknown request type and what it knows; a type that is a property of an object is unknown too (CMP11)', () => {
    expect(refused(c.handle(req('version.publish', {})), 'invalid')).toMatch(/plan\.compile, harness\.compile, dress\.reads, dress\.plan, install\.reads, install\.plan, undress\.plan/);
    refused(c.handle(req('toString', {})), 'invalid');
    expect(isCompilerQuery('constructor')).toBe(false);
  });

  it('refuses another body version as incompatible (CMP12)', () => {
    expect(refused(c.handle(req('plan.compile', { doc: doc('mini') }, { v: 2 })), 'incompatible')).toMatch(new RegExp(COMPILER_CONTRACT.replace('.', '\\.')));
  });

  it('proves every body by the schema of its type, naming the field (CMP13)', () => {
    expect(refused(c.handle(req('plan.compile', {})), 'invalid')).toMatch(/doc/);
    expect(refused(c.handle(req('plan.compile', { doc: doc('mini'), more: true })), 'invalid')).toMatch(/more/);
    expect(refused(c.handle(req('harness.compile', { doc: doc('mini'), targets: [] })), 'invalid')).toMatch(/targets/);
    expect(refused(c.handle(req('harness.compile', { doc: doc('mini'), targets: Array(9).fill('claude') })), 'invalid')).toMatch(/targets/);
    expect(refused(c.handle(req('dress.plan', { doc: doc('mini'), harness: 'x', repo, options: {} })), 'invalid')).toMatch(/harness/);
    expect(refused(c.handle(req('undress.plan', { repo, options: { force: 'yes' } })), 'invalid')).toMatch(/force/);
  });

  it('every request type is a query and has an answer schema; a command key is ignored, not needed (CMP14)', () => {
    expect(Object.keys(CompilerAnswers).sort()).toEqual(Object.keys(CompilerQueries).sort());
    const withKey = c.handle(req('plan.compile', { doc: doc('mini') }, { idempotencyKey: 'k1' }));
    expect(withKey).toEqual(c.handle(req('plan.compile', { doc: doc('mini') })));
  });

  it('refuses a document past its bounds, naming the bound (CMP15, K1)', () => {
    const big = { ...doc('mini'), padding: 'x'.repeat(COMPILER_LIMITS.docBytes) };
    expect(refused(c.handle(req('plan.compile', { doc: big })), 'invalid')).toMatch(/bytes as JSON; the most is 4194304/);
    let deep: unknown = 'leaf';
    for (let i = 0; i < COMPILER_LIMITS.docDepth; i++) deep = [deep];
    expect(refused(c.handle(req('harness.compile', { doc: { ...doc('mini'), deep } })), 'invalid')).toMatch(/deeper than 64/);
    expect(depthWithin({ a: [1, { b: 2 }] }, 10)).toBe(3);
    expect(depthWithin('flat', 0)).toBe(0);
    expect(docBeyondBounds(doc('mini'))).toBeUndefined();
  });

  it('refuses a snapshot past its bounds (CMP16, K4)', () => {
    const files = Object.fromEntries(Array.from({ length: COMPILER_LIMITS.snapshotFiles + 1 }, (_, i) => [`f${String(i)}`, '']));
    expect(refused(c.handle(req('undress.plan', { repo: { ...repo, files }, options: {} })), 'invalid')).toMatch(/files and paths; the most is 20000/);
    const huge = { a: 'x'.repeat(COMPILER_LIMITS.snapshotBytes / 2), b: 'y'.repeat(COMPILER_LIMITS.snapshotBytes / 2 + 1) };
    expect(refused(c.handle(req('undress.plan', { repo: { ...repo, files: huge }, options: {} })), 'invalid')).toMatch(/bytes of text; the most is/);
  });

  it('refuses a repository path that could leave the repository (CMP17, SE4)', () => {
    for (const bad of ['../x', '/etc/passwd', 'a/../b', 'a//b', './a', 'a\\b', 'C:/x', 'a\u0000b', 'a\nb', '']) {
      refused(c.handle(req('undress.plan', { repo: { ...repo, files: { [bad]: 'x' } }, options: {} })), 'invalid');
    }
    for (const good of ['a', '.claude/settings.json', 'a b/c.d', 'x/.y']) expect(c.handle(req('undress.plan', { repo: { ...repo, files: { [good]: 'x' } }, options: {} })).ok, good).toBe(true);
  });

  it('reports no fault for anything the caller got wrong', () => {
    expect(errors).toEqual([]);
  });
});

describe('faults', () => {
  it('an answer its own contract refuses is a fault: reported, and answered as unavailable (CMP18)', async () => {
    const seen: Error[] = [];
    const proven = await compiler();
    const k = KitFiles.parse(await kit());
    const broken = new Compiler({ kit: { version: k.version, files: { ...k.files, 'bad//path': { content: 'x', executable: false } } }, onError: (e) => seen.push(e), version: '0.1.0' });
    expect(refused(broken.handle(req('harness.compile', { doc: doc('mini') })), 'unavailable')).toMatch(/fault in the compiler/);
    expect(seen.map((e) => e.name)).toEqual(['CompilerFault']);
    expect(seen[0]?.message).toMatch(/breaks compiler\/1\.\d+:/);
    expect(proven.errors).toEqual([]);
  });

  it('a throw inside the compiler is reported and answered as unavailable, never thrown at the caller (CMP18)', () => {
    const seen: Error[] = [];
    const k = { version: '0.7.0', files: {} };
    const thrower = new Compiler({ kit: k, onError: (e) => seen.push(e), version: '0.1.0' });
    Object.defineProperty(k, 'files', { get: () => { throw new Error('kit gone'); } });
    expect(refused(thrower.handle(req('harness.compile', { doc: doc('mini') })), 'unavailable')).toMatch(/kit gone/);
    expect(seen).toHaveLength(1);
    const notAnError: unknown = 'a string';
    Object.defineProperty(k, 'files', { get: () => { throw notAnError; } });
    expect(refused(thrower.handle(req('harness.compile', { doc: doc('mini') })), 'unavailable')).toMatch(/a string/);
  });

  it('keeps the first problems and counts the rest when there are more than an answer carries (CMP19, K3)', () => {
    const d = (i: number, level: 'error' | 'warning') => ({ rule: 'C1', level, message: `m${String(i)}`, at: {} });
    const many = [...Array.from({ length: 150 }, (_, i) => d(i, 'warning')), ...Array.from({ length: 150 }, (_, i) => d(i, 'error'))];
    const out = problemsOf(many);
    expect(out).toHaveLength(COMPILER_LIMITS.problems);
    expect(out[0]?.level).toBe('error');
    expect(out.at(-1)).toEqual({ rule: 'K3', level: 'warning', message: 'And 101 more problems, left out of this answer.' });
    const errorsOnly = problemsOf(Array.from({ length: 250 }, (_, i) => d(i, 'error')));
    expect(errorsOnly.at(-1)?.level).toBe('error');
    expect(problemsOf([{ rule: 'F1', level: 'error', message: 'x', at: { entity: { kind: 'agent', name: 'a' }, pointer: '/library' } }])).toEqual([{ rule: 'F1', level: 'error', message: 'x', where: 'agent a', pointer: '/library' }]);
    expect(problemsOf([{ rule: 'F1', level: 'error', message: 'x', at: { workflow: 'main', connection: 'c1', port: 'out' } }])[0]?.where).toBe('main.c1.out');
  });
});

describe('hello and readiness', () => {
  it('accepts the same major at a lower or equal minor, and refuses another (CMP20)', () => {
    expect(c.hello({ service: 'compiler', contract: 'compiler/1.0', client: 'gateway', capabilities: [] }).ok).toBe(true);
    expect(c.hello({ service: 'compiler', contract: 'compiler/2.0', client: 'gateway', capabilities: [] }).ok).toBe(false);
    expect(c.hello({ service: 'registry', contract: 'registry/1.0', client: 'gateway', capabilities: [] }).ok).toBe(false);
  });

  it('is ready once started, and says so with its version (CMP21)', () => {
    const r = c.ready();
    expect(r).toEqual({ ok: true, value: { service: 'compiler', version: '0.1.0', ready: true, checks: [{ name: 'kit', ok: true }], contracts: [COMPILER_CONTRACT] } });
  });
});

describe('a core that breaks what the service relies on', () => {
  const real = async () => {
    const m = await import('@flowbench/core');
    return { compile: m.compile, runPlan: m.runPlan, planDress: m.planDress, planUndress: m.planUndress };
  };

  it('a harness that compiles while its run plan does not is a fault, never a plan (CMP22)', async () => {
    const seen: Error[] = [];
    const core = { ...(await real()), runPlan: () => ({ ok: false as const, diagnostics: [] }) };
    const broken = new Compiler({ kit: KitFiles.parse(await kit()), onError: (e) => seen.push(e), version: '0.1.0', core });
    expect(refused(broken.handle(req('plan.compile', { doc: doc('mini') })), 'unavailable')).toMatch(/the run plan did not/);
    expect(seen.map((e) => e.name)).toEqual(['CompilerFault']);
  });

  it('a run plan the engine\'s contract refuses is a fault (CMP22)', async () => {
    const seen: Error[] = [];
    const r = await real();
    const core = { ...r, runPlan: (d: unknown) => { const p = r.runPlan(d); return p.ok ? { ok: true as const, plan: { ...p.plan, workflows: {} } } : p; } };
    const broken = new Compiler({ kit: KitFiles.parse(await kit()), onError: (e) => seen.push(e), version: '0.1.0', core });
    expect(refused(broken.handle(req('plan.compile', { doc: doc('mini') })), 'unavailable')).toMatch(/does not hold/);
  });

  it('a refusal with no finding to say why is a fault (CMP22)', async () => {
    const core = { ...(await real()), compile: () => ({ ok: false, diagnostics: [] }) };
    const broken = new Compiler({ kit: KitFiles.parse(await kit()), onError: () => undefined, version: '0.1.0', core });
    expect(refused(broken.handle(req('harness.compile', { doc: doc('mini') })), 'unavailable')).toMatch(/no finding/);
  });
});
