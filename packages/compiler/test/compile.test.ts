/** plan.compile and harness.compile (docs/compiler-spec.md §3): real documents, their run plans and harnesses. */
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkRunPlan } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { ROOT, ask, compiler, doc, docAt, goldenPlan, NAMES, rawAt, req, reversed } from './support.js';

const { compiler: c, errors } = await compiler();

describe('plan.compile', () => {
  it.each(NAMES)('compiles %s to the golden run plan the engine is proven with, and names the harness it runs with (CMP1)', (name) => {
    const a = ask(c, 'plan.compile', { doc: doc(name) });
    if (!a.runnable) throw new Error(JSON.stringify(a.problems));
    expect(a.plan).toEqual(goldenPlan(name));
    expect(checkRunPlan(a.plan, a.root).ok).toBe(true);
    expect(a.root).toBe(doc(name).root);
    const h = ask(c, 'harness.compile', { doc: doc(name) });
    if (!h.runnable) throw new Error('harness did not compile');
    expect(a.harness).toBe(h.harness);
    expect(a.source).toBe(h.source);
    expect(a.compiler).toBe(c.name);
    expect(errors).toEqual([]);
  });

  it('answers the same request the same way, whatever order its keys were written in (CMP2)', () => {
    for (const name of NAMES) {
      const first = c.handle(req('plan.compile', { doc: doc(name) }));
      expect(c.handle(req('plan.compile', { doc: doc(name) }))).toEqual(first);
      expect(c.handle(req('plan.compile', { doc: reversed(doc(name)) }))).toEqual(first);
      const h = c.handle(req('harness.compile', { doc: doc(name) }));
      expect(c.handle(req('harness.compile', { doc: reversed(doc(name)) }))).toEqual(h);
    }
  });

  it('leaves the layout out of what a document is: moving a block changes no hash (CMP2)', () => {
    const d = doc('mini');
    const at = (x: number) => ({ positions: { trigger: { x, y: 10 } } });
    const laid = (x: number) => ({ ...d, workflows: d.workflows.map((w) => (typeof w === 'object' && w !== null ? { ...w, layout: at(x) } : w)) });
    const placed = laid(10);
    const moved = laid(500);
    expect(c.handle(req('harness.compile', { doc: moved }))).toEqual(c.handle(req('harness.compile', { doc: placed })));
    expect(c.handle(req('plan.compile', { doc: moved }))).toEqual(c.handle(req('plan.compile', { doc: placed })));
  });
});

describe('harness.compile', () => {
  it.each(NAMES)('gives %s as files in path order, each with its hash, and the harness hash over them (CMP3)', (name) => {
    const h = ask(c, 'harness.compile', { doc: doc(name) });
    if (!h.runnable) throw new Error('harness did not compile');
    const paths = h.files.map((f) => f.path);
    expect(paths).toEqual([...paths].sort((a, b) => (Buffer.from(a) < Buffer.from(b) ? -1 : 1)));
    expect(new Set(paths).size).toBe(paths.length);
    for (const f of h.files) expect(f.sha256).toBe(createHash('sha256').update(f.content, 'utf8').digest('hex'));
    const over = h.files.map((f) => `${f.path}\0${f.executable ? '755' : '644'}\0${f.sha256}\n`).join('');
    expect(h.harness).toBe(`sha256:${createHash('sha256').update(over, 'utf8').digest('hex')}`);
    for (const f of h.files) expect(f.policy === 'harness-only' ? f.target === undefined : typeof f.target === 'string').toBe(true);
    expect(h.targets.length).toBeGreaterThan(0);
  });

  it('compiles for the targets a request names, and refuses one it does not know (CMP6)', () => {
    const claude = ask(c, 'harness.compile', { doc: doc('pad-like'), targets: ['claude'] });
    // Codex runs no hooks in an engine run, so pad-like's hooked agent does not compile for it (T10)
    const refused = ask(c, 'harness.compile', { doc: doc('pad-like'), targets: ['codex'] });
    expect(refused.runnable).toBe(false);
    if (!refused.runnable) expect(refused.problems.filter((p) => p.level === 'error').map((p) => p.rule)).toEqual(['T10']);
    const unhooked = structuredClone(doc('pad-like'));
    for (const a of (unhooked as unknown as { library: { agents: Array<{ hooks?: unknown }> } }).library.agents) delete a.hooks;
    const codex = ask(c, 'harness.compile', { doc: unhooked, targets: ['codex'] });
    if (!claude.runnable || !codex.runnable) throw new Error('did not compile');
    expect(claude.targets).toEqual(['claude']);
    expect(codex.targets).toEqual(['codex']);
    expect(codex.harness).not.toBe(claude.harness);
    const plan = ask(c, 'plan.compile', { doc: unhooked, targets: ['codex'] });
    if (!plan.runnable) throw new Error('did not compile');
    expect(plan.harness).toBe(codex.harness);
    const unknown = ask(c, 'harness.compile', { doc: doc('pad-like'), targets: ['nosuch'] });
    expect(unknown.runnable).toBe(false);
    if (!unknown.runnable) expect(unknown.problems.map((p) => p.rule)).toContain('T1');
  });
});

const ruleOf = (file: string): string => (/^([a-z]\d+)-/.exec(file)?.[1] ?? '').toUpperCase();
const INVALID = readdirSync(join(ROOT, 'fixtures/invalid')).filter((f) => f.endsWith('.json') && !f.startsWith('s0-'));
const WARNINGS = readdirSync(join(ROOT, 'fixtures/invalid/warnings')).filter((f) => f.endsWith('.json'));

describe('a document that does not compile', () => {
  it.each(INVALID)('%s is not runnable, and its errors name the rule, errors first (CMP4)', (file) => {
    const d = docAt(`fixtures/invalid/${file}`);
    for (const a of [ask(c, 'plan.compile', { doc: d }), ask(c, 'harness.compile', { doc: d })]) {
      if (a.runnable) throw new Error(`${file} compiled`);
      expect(a.problems.map((p) => p.rule)).toContain(ruleOf(file));
      const levels = a.problems.map((p) => p.level);
      expect(levels[0]).toBe('error');
      expect(levels.indexOf('warning') === -1 || levels.lastIndexOf('error') < levels.indexOf('warning')).toBe(true);
      expect(a.compiler).toBe(c.name);
    }
  });

  it.each(WARNINGS)('%s carries its warning, by rule, in whatever it answers (CMP5)', (file) => {
    const a = ask(c, 'plan.compile', { doc: docAt(`fixtures/invalid/warnings/${file}`) });
    const found = a.runnable ? a.warnings : a.problems;
    expect(found.filter((p) => p.level === 'warning').map((p) => p.rule)).toContain(ruleOf(file));
  });

  it('a document in another format is refused at the boundary, naming the field (CMP7)', () => {
    const r = c.handle(req('plan.compile', { doc: rawAt('fixtures/invalid/s0-wrong-format.json') }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('invalid');
      expect(r.error.message).toMatch(/doc/);
    }
  });
});
