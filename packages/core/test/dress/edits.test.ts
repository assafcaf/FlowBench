/**
 * Dressing after the person edits a dressed repository: seeded edits (delete a harness file, change
 * one, change the managed block in CLAUDE.md, break or trim settings.json, change config.env, drop a
 * base copy), then a dress of the next harness and an undress. Whatever the edits, the planner
 * answers without throwing, never plans two steps for one path, never touches a file the harness
 * never owned, and a dress that goes through can be undone without losing the person's own files.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DressLock, FileTree, TargetSnapshot } from '@flowbench/schema';
import { CONFIG_PATH, compile, harnessInfo, harnessTargets, normalizeLock, planDress, planIsNoop, planUndress } from '../../src/index.js';
import { must } from '../../src/fault.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { apply, repo } from './helpers.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const trees = new Map<string, FileTree>();
const harnessOf = (rel: string, targets?: string[]): FileTree => {
  const key = `${rel} ${String(targets)}`;
  const known = trees.get(key);
  if (known) return known;
  const tree = must(compile(JSON.parse(readFileSync(join(ROOT, rel), 'utf8')), { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(targets ? { targets } : {}) }).tree, rel);
  trees.set(key, tree);
  return tree;
};

const OWN = { 'src/app.ts': 'export {};\n', 'notes/todo.md': '- ship it\n' };
const START = { ...OWN, '.gitignore': 'node_modules/\n', 'CLAUDE.md': '# My project\n\nHouse rules.\n', '.claude/settings.json': '{\n  "model": "opus"\n}\n' };

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rand = () => number;
const pick = <T>(r: Rand, xs: readonly T[]): T | undefined => xs[Math.floor(r() * xs.length)];

/** An edit the person makes to a dressed repository. */
type Edit = (s: TargetSnapshot, r: Rand) => void;
const owned = (s: TargetSnapshot): string[] => (s.lock?.files ?? []).map((f) => f.path).filter((p) => p in s.files && !(p in OWN));
const EDITS: Edit[] = [
  (s, r) => {
    const p = pick(r, owned(s));
    if (p) Reflect.deleteProperty(s.files, p);
  },
  (s, r) => {
    const p = pick(r, owned(s));
    if (p) s.files[p] = `${must(s.files[p], p)}\nA line of mine.\n`;
  },
  (s, r) => {
    const p = pick(r, owned(s));
    if (p) s.files[p] = `My own first line.\n${must(s.files[p], p).split('\n').slice(1).join('\n')}`;
  },
  (s) => {
    const md = s.files['CLAUDE.md'];
    if (md !== undefined) s.files['CLAUDE.md'] = md.replace(/(<!-- flowbench[^\n]*-->\n)/, '$1My line in the block.\n');
  },
  (s) => {
    const md = s.files['CLAUDE.md'];
    if (md !== undefined) s.files['CLAUDE.md'] = md.replace(/<!-- flowbench[\s\S]*<!-- \/flowbench[^\n]*-->\n?/, '');
  },
  (s) => {
    s.files['.claude/settings.json'] = '{ "model": "opus", ';
  },
  (s) => {
    s.files['.claude/settings.json'] = '{\n  "model": "haiku"\n}\n';
  },
  (s) => {
    Reflect.deleteProperty(s.files, '.claude/settings.json');
  },
  (s) => {
    const c = s.files[CONFIG_PATH];
    if (c !== undefined) s.files[CONFIG_PATH] = `${c}MY_KEY=1\n`;
  },
  (s, r) => {
    const k = pick(r, Object.keys(s.base));
    if (k) Reflect.deleteProperty(s.base, k);
  },
  (s, r) => {
    const k = pick(r, Object.keys(s.base));
    if (k) s.base[k] = 'a base copy that is not what was dressed\n';
  },
  (s, r) => {
    const p = pick(r, owned(s).filter((x) => x in s.base));
    if (p) {
      s.files[p] = `${must(s.files[p], p)}\nMine, with no base copy to merge from.\n`;
      Reflect.deleteProperty(s.base, p);
    }
  },
  (s) => {
    s.git = { ...s.git, dirtyPaths: ['CLAUDE.md'] };
  },
];

const clone = (s: TargetSnapshot): TargetSnapshot => structuredClone(s);
const NEXT = [
  ['fixtures/pad-like/workflow.json', undefined],
  ['fixtures/pad-like/workflow.v2.json', undefined],
  ['fixtures/pad-like/workflow.targets.json', undefined],
  ['fixtures/pad-like/workflow.json', ['claude', 'codex', 'pi']],
] as const;

describe('dressing a repository the person edited', () => {
  const first = harnessOf('fixtures/pad-like/workflow.json');
  const dressed = apply(repo(START), planDress(first, repo(START)), first);
  const CASES = 120;
  it(`${String(CASES)} seeded edit sequences, then the next harness, then an undress`, () => {
    const seen = { went: 0, blocked: 0, conflicts: 0 };
    for (let seed = 1; seed <= CASES; seed += 1) {
      const r = rng(seed);
      const s = clone(dressed);
      const n = Math.floor(r() * 4);
      for (let k = 0; k < n; k += 1) must(pick(r, EDITS), 'an edit')(s, r);
      const [rel, targets] = must(pick(r, NEXT), 'a next harness');
      const tree = harnessOf(rel, targets ? [...targets] : undefined);
      const opts = { ...(r() < 0.3 ? { force: true } : {}), ...(r() < 0.3 ? { allowDirty: true } : {}), ...(r() < 0.3 ? { set: { use_tracker: 'none' } } : {}) };
      const plan = planDress(tree, s, opts);
      const paths = plan.steps.map((x) => x.path);
      expect(new Set(paths).size, `seed ${String(seed)}: one step per path`).toBe(paths.length);
      for (const [p, c] of Object.entries(OWN)) {
        const st = plan.steps.find((x) => x.path === p);
        expect(st === undefined || st.action === 'skip' || st.action === 'keep', `seed ${String(seed)}: ${p} is the person's`).toBe(true);
        expect(s.files[p]).toBe(c);
      }
      if (plan.blockers.length) {
        seen.blocked += 1;
        continue;
      }
      seen.went += 1;
      if (plan.steps.some((x) => x.action === 'conflict' || x.action === 'backup')) seen.conflicts += 1;
      const after = apply(s, plan, tree);
      for (const [p, c] of Object.entries(OWN)) expect(after.files[p]).toBe(c);
      const again = planDress(tree, after, { ...opts, allowDirty: true });
      if (!plan.steps.some((x) => x.action === 'conflict' || x.action === 'backup')) expect(planIsNoop(again, after, tree), `seed ${String(seed)}: a second dress has nothing to do`).toBe(true);
      const undress = planUndress(after, { allowDirty: true, ...(r() < 0.5 ? { force: true } : {}) });
      if (undress.blockers.length) continue;
      const back = apply(after, undress, undefined, true);
      for (const [p, c] of Object.entries(OWN)) expect(back.files[p]).toBe(c);
      expect(back.lock).toBeUndefined();
    }
    expect(seen.went).toBeGreaterThan(0);
    expect(seen.blocked).toBeGreaterThan(0);
    expect(seen.conflicts).toBeGreaterThan(0);
  }, 60_000);
});

describe('what the dresser reads from a compiled tree', () => {
  const tree = (files: Record<string, string>): FileTree => ({
    files: Object.entries(files).map(([path, content]) => ({ path, content, sha256: '', policy: 'managed' as const })),
    hash: 'h',
    sourceHash: 's',
  }) as unknown as FileTree;
  it('reads name and versions from the lock, nested or flat, else from harness.json', () => {
    expect(harnessInfo(tree({ 'harness.lock.json': JSON.stringify({ harness: { name: 'a', version: '1', compilerVersion: '2', kitVersion: '3' } }) }))).toEqual({ name: 'a', version: '1', hash: 'h', sourceHash: 's', compilerVersion: '2', kitVersion: '3' });
    expect(harnessInfo(tree({ 'harness.lock.json': JSON.stringify({ name: 'b', version: '4', compiler: { version: '5' }, kit: { version: '6' } }) }))).toMatchObject({ name: 'b', version: '4', compilerVersion: '5', kitVersion: '6' });
    expect(harnessInfo(tree({ 'harness.lock.json': '[1]', 'harness.json': JSON.stringify({ harness: { name: 'c', version: '7' } }) }))).toMatchObject({ name: 'c', version: '7', compilerVersion: '', kitVersion: '' });
    expect(harnessInfo(tree({ 'harness.lock.json': '{ not json', 'harness.json': 'null' }))).toMatchObject({ name: '', version: '' });
    expect(harnessInfo(tree({}))).toMatchObject({ name: '', version: '' });
  });
  it('reads its targets from the lock, Claude when it says none or cannot be read', () => {
    expect(harnessTargets(tree({ 'harness.lock.json': JSON.stringify({ targets: ['claude', 'pi'] }) }))).toEqual(['claude', 'pi']);
    expect(harnessTargets(tree({ 'harness.lock.json': JSON.stringify({ targets: ['claude', 1] }) }))).toEqual(['claude']);
    expect(harnessTargets(tree({ 'harness.lock.json': '{ not json' }))).toEqual(['claude']);
    expect(harnessTargets(tree({}))).toEqual(['claude']);
  });
  it('reads a v1 lock with nothing merged as one with no merges, and a v2 lock without merges as a v1 one', () => {
    const v1 = { format: 'flowbench.lock/v1', harness: { name: 'x', version: '1', hash: 'h' }, files: [{ path: '.claude/agents/a.md', sha256: 's', policy: 'managed' }], settings: { path: '.claude/settings.json', added: [], created: false }, claudeMd: { path: 'CLAUDE.md', block: '', sha256: '', created: false } } as unknown as DressLock;
    const v2 = normalizeLock(v1);
    expect(v2.merges).toEqual([]);
    expect(v2.targets).toEqual(['claude']);
    expect(must(v2.files[0], 'a file').owner).toBeDefined();
    const bare = { ...v2, merges: undefined, targets: undefined } as unknown as DressLock;
    expect(normalizeLock(bare)).toMatchObject({ merges: [], targets: ['claude'] });
  });
});
