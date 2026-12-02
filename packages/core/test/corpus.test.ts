/**
 * The compiler's invariants over every workflow in the repository (the examples, the fixtures, the
 * scenario workflows and the author skill's example), for each target set. Each one is a property
 * that holds for any workflow, so a regression on any of them fails here:
 *
 * - Deterministic: the same file compiles to the same bytes and hash, whatever its key order.
 * - The tree proves itself: files are sorted, each `sha256` is its content's, the tree hash is
 *   over the files, and the lock's tree hash is over every file but the lock.
 * - The run plan is the engine's: it passes the contract's `checkRunPlan`.
 * - Dressing is reversible and idempotent: a dress onto an empty repository creates every
 *   payload file, a second dress writes nothing, and an undress gives the empty repository back.
 * - Validation decides: a file compiles exactly when validation reports no error.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkRunPlan } from '@flowbench/contracts';
import { parseWorkflow, type FileTree } from '@flowbench/schema';
import { RERANK_MAX, compile, digestOf, digestText, entriesOf, hasErrors, parseRerank, planDress, planIsNoop, planUndress, rerankPrompt, runPlan, searchWorkflows, sha256Hex, validateWorkflow, LOCK_PATH } from '../src/index.js';
import { treeHash } from '../src/compile/index.js';
import { must } from '../src/fault.js';
import { COMPILER_VERSION, KIT_STUB } from './kit-stub.js';
import { apply, repo } from './dress/helpers.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const json = (rel: string): unknown => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const dirFiles = (rel: string): string[] =>
  readdirSync(join(ROOT, rel))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => `${rel}/${f}`);

const CORPUS = [
  'examples/pad-like/workflow.json',
  ...dirFiles('examples/dogfood').filter((f) => f.endsWith('.workflow.json')),
  'fixtures/pad-like/workflow.json',
  'fixtures/pad-like/workflow.targets.json',
  'fixtures/pad-like/workflow.v2.json',
  ...dirFiles('tests/scenarios/workflows'),
  'skills/flowbench-author/example.workflow.json',
  // seeded workflows, three per stress profile (packages/testkit/scripts/gen-corpus.ts)
  ...dirFiles('fixtures/generated'),
];
const TARGET_SETS: Array<string[] | undefined> = [undefined, ['codex'], ['pi'], ['claude', 'codex', 'pi']];
const opts = (targets: string[] | undefined) => ({ kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(targets ? { targets } : {}) });

/** The same value with every object's keys in reverse order (arrays keep their order). */
function reversed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reversed);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)]));
  return v;
}

const lockOf = (tree: FileTree): { treeHash: string } => JSON.parse(must(tree.files.find((f) => f.path === 'harness.lock.json'), 'harness.lock.json').content) as { treeHash: string };

describe('the compiler over every workflow in the repository', () => {
  it('has a corpus to run on', () => {
    expect(CORPUS.length).toBeGreaterThan(10);
  });

  for (const rel of CORPUS) {
    const src = json(rel);
    for (const targets of TARGET_SETS) {
      const name = `${rel} (${targets ? targets.join('+') : 'its own targets'})`;
      it(`${name}: deterministic, self-proving, and reversible to dress`, () => {
        const first = compile(src, opts(targets));
        const again = compile(reversed(src), opts(targets));
        expect(again.ok).toBe(first.ok);
        expect(again.diagnostics).toEqual(first.diagnostics);
        // compiles exactly when validation finds no error
        const parsed = parseWorkflow(src);
        if (parsed.ok) expect(first.ok).toBe(!hasErrors(validateWorkflow(parsed.value, targets ? { targets } : {})));
        const plan = runPlan(src, targets ? { targets } : {});
        expect(plan.ok).toBe(first.ok);
        if (!first.ok) {
          expect(first.diagnostics.some((d) => d.level === 'error')).toBe(true);
          return;
        }
        const tree = must(first.tree, 'the tree of a file that compiles');
        expect(must(again.tree, 'the tree compiled again').hash).toBe(tree.hash);
        expect(again.tree?.files.map((f) => f.content)).toEqual(tree.files.map((f) => f.content));
        // the tree proves itself
        const paths = tree.files.map((f) => f.path);
        expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
        expect(new Set(paths).size).toBe(paths.length);
        for (const f of tree.files) {
          expect(f.sha256, f.path).toBe(sha256Hex(f.content));
          expect(f.content.endsWith('\n') || f.content === '', f.path).toBe(true);
          expect(f.content.includes('\r'), f.path).toBe(false);
        }
        expect(tree.hash).toBe(treeHash(tree.files));
        expect(lockOf(tree).treeHash).toBe(treeHash(tree.files.filter((f) => f.path !== 'harness.lock.json')));
        // the run plan is the engine's
        if (plan.ok) {
          const root = (src as { root: string }).root;
          const proven = checkRunPlan(plan.plan, root);
          expect(proven.ok, proven.ok ? '' : proven.error.message).toBe(true);
        }
        // a dress creates every payload file, a second one writes nothing, an undress takes it all back
        const empty = repo();
        const dress = planDress(tree, empty);
        expect(dress.blockers).toEqual([]);
        expect(dress.steps.filter((s) => s.action === 'conflict')).toEqual([]);
        const dressed = apply(empty, dress, tree);
        for (const f of tree.files) if (f.target !== undefined && (f.policy === 'managed' || f.policy === 'once')) expect(dressed.files[f.target], f.target).toBe(f.content);
        expect(dressed.lock?.harness.hash).toBe(tree.hash);
        const twice = planDress(tree, dressed);
        expect(twice.blockers).toEqual([]);
        expect(planIsNoop(twice, dressed, tree)).toBe(true);
        const back = apply(dressed, planUndress(dressed), undefined, true);
        expect(back.files).toEqual({});
        expect(back.base).toEqual({});
        expect(back.lock).toBeUndefined();
        expect(LOCK_PATH in back.files).toBe(false);
      });
    }
  }
});

/** A harness of `rel`, compiled for its own targets. */
const harnessOf = (rel: string): FileTree => {
  const r = compile(json(rel), opts(undefined));
  return must(r.tree, `the harness of ${rel}`);
};

describe('upgrading a dressed repository from one version of a workflow to the next', () => {
  const CHAINS: string[][] = [
    ['fixtures/pad-like/workflow.json', 'fixtures/pad-like/workflow.v2.json'],
    ['fixtures/pad-like/workflow.json', 'fixtures/pad-like/workflow.targets.json'],
    dirFiles('tests/scenarios/workflows').filter((f) => f.includes('feature-lab-v')),
  ];
  for (const chain of CHAINS)
    it(`${chain.join(' → ')}: no blockers, then nothing left to do, and the person's own files stay`, () => {
      expect(chain.length).toBeGreaterThan(1);
      // the person's own files, before any dress
      let state = repo({ 'src/app.ts': 'export {};\n', '.gitignore': 'node_modules/\n', 'CLAUDE.md': '# My project\n\nHouse rules.\n', '.claude/settings.json': '{\n  "model": "opus"\n}\n' });
      const own = { ...state.files };
      for (const rel of chain) {
        const tree = harnessOf(rel);
        const plan = planDress(tree, state);
        expect(plan.blockers, rel).toEqual([]);
        expect(plan.steps.filter((s) => s.action === 'conflict'), rel).toEqual([]);
        expect(plan.previous?.hash ?? null).toBe(state.lock?.harness.hash ?? null);
        state = apply(state, plan, tree);
        expect(planIsNoop(planDress(tree, state), state, tree), rel).toBe(true);
        expect(state.files['src/app.ts']).toBe(own['src/app.ts']);
        expect(state.files['CLAUDE.md']).toContain('House rules.');
        expect(state.files['.gitignore']).toContain('node_modules/');
        expect(JSON.parse(must(state.files['.claude/settings.json'], 'settings.json')) as unknown).toMatchObject({ model: 'opus' });
      }
      const back = apply(state, planUndress(state), undefined, true);
      expect(back.files).toEqual(own);
      expect(back.base).toEqual({});
    });
  it('refuses to dress over another harness, and names both', () => {
    const mini = harnessOf('examples/dogfood/mini.workflow.json');
    const state = apply(repo(), planDress(mini, repo()), mini);
    const plan = planDress(harnessOf('examples/dogfood/feature.workflow.json'), state);
    expect(plan.blockers).toHaveLength(1);
    expect(plan.blockers[0]).toContain('"mini", not "feature"');
  });
});

describe('finding a workflow over every workflow in the repository', () => {
  const entries = CORPUS.flatMap((rel, i) => {
    const parsed = parseWorkflow(json(rel));
    return parsed.ok ? entriesOf(parsed.value, { prefix: `${String(i)}/`, ...(i % 2 ? { project: { id: `p${String(i)}`, name: rel } } : {}) }) : [];
  });
  it('digests every workflow under its own key, and the digest names it', () => {
    expect(entries.length).toBeGreaterThan(CORPUS.length);
    for (const e of entries) {
      const d = digestOf(e);
      expect(d.key).toBe(e.key);
      expect(d.workflow).toBe(e.workflow);
      expect(digestText(d)).toContain(d.name);
    }
  });
  it('ranks: every hit names an entry, best first, within the limit', () => {
    for (const q of ['review the plan', 'tests', 'approve', 'copies in parallel', 'fruit', 'notes for a ticket', 'qqqqzzzz', 'a']) {
      for (const typing of [false, true]) {
        const hits = searchWorkflows(q, entries, { limit: 5, typing });
        expect(hits.length).toBeLessThanOrEqual(5);
        for (const [i, h] of hits.entries()) {
          expect(entries.some((e) => e.key === h.key)).toBe(true);
          if (i > 0) expect(h.score).toBeLessThanOrEqual(must(hits[i - 1], 'the hit before').score);
        }
      }
    }
    expect(searchWorkflows('qqqqzzzz', entries)).toEqual([]);
  });
  it('asks a reranker about at most RERANK_MAX candidates and keeps only keys it offered', () => {
    const ds = entries.map(digestOf);
    const prompt = rerankPrompt('review the plan', ds);
    for (const d of ds.slice(0, RERANK_MAX)) expect(prompt).toContain(d.key);
    const keys = ds.map((d) => d.key);
    const first = must(keys[0], 'a key');
    expect(parseRerank(JSON.stringify({ picks: [{ key: first, why: '  it fits  ' }, { key: first }, { key: 'not-offered' }, { why: 'no key' }] }), keys).picks).toEqual([{ key: first, why: 'it fits' }]);
    expect(parseRerank(JSON.stringify({ picks: 'no', none: ' nothing fits ' }), keys)).toEqual({ picks: [], none: 'nothing fits' });
    expect(() => parseRerank('not json', keys)).toThrow('did not answer');
    expect(() => parseRerank('{ not: json }', keys)).toThrow('did not answer');
  });
});
