/**
 * Dressing through the contract (docs/compiler-spec.md §5): what an applier reads, the plan, and the
 * effects. Each scenario is applied twice, by the contract's reference applier and by the kit's own
 * `applyPlan` (what `flowbench dress` runs today), and the two repositories must be the same, file
 * for file and mode for mode.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DRESS_BASE_DIRS, DRESS_LOCK_PATHS, DRESS_PENDING_PATH, DRESS_STATE_PATHS, type DressOptions, type RepoSnapshot } from '@flowbench/contracts';
import { BASE_DIR, LEGACY_BASE_DIR, LEGACY_BASE_DIR_03, LEGACY_LOCK_PATH, LOCK_PATH, COMPILER_VERSION, compile, planDress, planUndress } from '@flowbench/core';
import type { DressPlan, FileTree, KitFiles as Kit, TargetSnapshot } from '@flowbench/schema';
import { afterAll, describe, expect, it } from 'vitest';
import { KitFiles, effectsOf, lockOf, recoverLock, stateOf, targetOf } from '../src/index.js';
import { ROOT, apply, ask, compiler, doc, docAt, kit, modesOf, refused, req, snapshotOf, tempDir, treeOf, writeTree } from './support.js';
import type { WorkflowDocument } from '@flowbench/contracts';

const { compiler: c, errors } = await compiler();
const KIT: Kit = KitFiles.parse(await kit());
const NO_GIT: RepoSnapshot['git'] = { isRepo: false, dirtyPaths: [] };
const made: string[] = [];
const dir = (): string => {
  const d = tempDir();
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** The kit's applier, loaded across its boundary (it is not under the standard). */
interface KitNode {
  readTarget: (target: string, harness?: FileTree) => TargetSnapshot;
  applyPlan: (target: string, plan: DressPlan, snapshot: TargetSnapshot, harness: FileTree | undefined) => string[];
}
async function kitNode(): Promise<KitNode> {
  const name = '@flowbench/kit/node';
  const m: unknown = await import(/* @vite-ignore */ name);
  if (typeof m !== 'object' || m === null || !('readTarget' in m) || !('applyPlan' in m) || typeof m.readTarget !== 'function' || typeof m.applyPlan !== 'function') throw new Error(`${name} has no readTarget and applyPlan`);
  const { readTarget, applyPlan } = m;
  return {
    readTarget: (t, h) => Reflect.apply(readTarget, undefined, [t, h]) as TargetSnapshot,
    applyPlan: (t, p, s, h) => Reflect.apply(applyPlan, undefined, [t, p, s, h]) as string[],
  };
}
const KN = await kitNode();

function treeFor(d: WorkflowDocument): FileTree {
  const r = compile(d, { kit: KIT, compilerVersion: COMPILER_VERSION });
  if (r.tree === undefined) throw new Error('did not compile');
  return r.tree;
}

/** Dress `target` through the contract: harness, reads, snapshot, plan. */
function planVia(d: WorkflowDocument, target: string, options: DressOptions = { noGit: true }, git: RepoSnapshot['git'] = NO_GIT) {
  const h = ask(c, 'harness.compile', { doc: d });
  if (!h.runnable) throw new Error('did not compile');
  const reads = ask(c, 'dress.reads', { doc: d, harness: h.harness, locks: snapshotOf(target, []).locks });
  if (!reads.runnable) throw new Error('did not compile');
  const repo = snapshotOf(target, reads.files, git);
  const a = ask(c, 'dress.plan', { doc: d, harness: h.harness, repo, options });
  if (!a.runnable) throw new Error('did not compile');
  return { answer: a, repo, harness: h.harness, reads };
}

/** Dress through the contract and apply; dress a copy through the kit; both repositories must be equal. */
function dressBoth(d: WorkflowDocument, a: string, b: string, options: DressOptions = { noGit: true }) {
  const via = planVia(d, a, options);
  apply(a, via.answer.effects);
  const tree = treeFor(d);
  const snap = KN.readTarget(b, tree);
  const plan = planDress(tree, snap, options);
  expect(via.answer.steps).toEqual(plan.steps);
  expect(via.answer.blockers).toEqual(plan.blockers);
  if (plan.blockers.length === 0) KN.applyPlan(b, plan, snap, tree);
  expect(treeOf(a)).toEqual(treeOf(b));
  expect(modesOf(a)).toEqual(modesOf(b));
  return via;
}

function undressBoth(a: string, b: string, options: DressOptions = { noGit: true }) {
  const lockText = (p: string) => snapshotOf(p, []).locks;
  const found = lockOf(lockText(a));
  if (!found.ok) throw new Error(found.error.message);
  const paths = [...new Set([...Object.keys(treeOf(a))])];
  const answer = ask(c, 'undress.plan', { repo: snapshotOf(a, paths, NO_GIT), options });
  apply(a, answer.effects);
  const snap = KN.readTarget(b);
  const plan = planUndress(snap, options);
  expect(answer.steps).toEqual(plan.steps);
  if (plan.blockers.length === 0) KN.applyPlan(b, plan, snap, undefined);
  expect(treeOf(a)).toEqual(treeOf(b));
  expect(modesOf(a)).toEqual(modesOf(b));
  return answer;
}

const START = { 'README.md': '# A repo\n', '.gitignore': 'node_modules/\n', 'CLAUDE.md': '# Notes\n\nKeep tests green.\n', '.claude/settings.json': '{\n  "permissions": { "allow": ["Bash(npm test)"] }\n}\n' };

function twin(files: Record<string, string> = START): [string, string] {
  const a = dir();
  const b = dir();
  writeTree(a, files);
  writeTree(b, files);
  return [a, b];
}

describe('dress.plan', () => {
  it('dresses a repository: the same files and modes as the kit, the lock last, and a second dress changes nothing (DRS1)', () => {
    const [a, b] = twin();
    const first = dressBoth(doc('pad-like'), a, b);
    const effects = first.answer.effects;
    expect(effects.at(-2)).toEqual(expect.objectContaining({ op: 'write', path: LOCK_PATH }));
    expect(effects.filter((e) => e.path === LOCK_PATH)).toHaveLength(1);
    expect(first.answer.noop).toBe(false);
    expect(first.answer.harness.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.answer.harness.hash).not.toBe(first.harness.slice('sha256:'.length)); // the lock names the tree, the pin its intent
    expect(effects.some((e) => e.op === 'write' && e.mode === 'exec')).toBe(true);
    const again = dressBoth(doc('pad-like'), a, b);
    expect(again.answer.effects).toEqual([]);
    expect(again.answer.noop).toBe(true);
    expect(again.answer.previous).toEqual(again.answer.harness);
  });

  it('upgrades to a new version, merging a file the person edited, like the kit (DRS2)', () => {
    const [a, b] = twin();
    dressBoth(docAt('fixtures/pad-like/workflow.json'), a, b);
    const agent = Object.keys(treeOf(a)).find((p) => p.startsWith('.claude/agents/'));
    if (agent === undefined) throw new Error('no agent file');
    for (const d of [a, b]) writeFileSync(join(d, agent), `${readFileSync(join(d, agent), 'utf8')}\nA line the person added.\n`);
    const up = dressBoth(docAt('fixtures/pad-like/workflow.v2.json'), a, b);
    expect(up.answer.previous).toBeDefined();
    expect(up.answer.previous?.hash).not.toBe(up.answer.harness.hash);
    expect(readFileSync(join(a, agent), 'utf8')).toMatch(/A line the person added\./);
  });

  it('with force, keeps a file it overwrites as <path>.bak, like the kit (DRS3)', () => {
    const [a, b] = twin();
    dressBoth(doc('pad-like'), a, b);
    const { answer } = planVia(doc('pad-like'), a);
    expect(answer.noop).toBe(true);
    const managed = answer.lock.files.find((f) => f.policy === 'managed');
    if (managed === undefined) throw new Error('no managed file');
    for (const d of [a, b]) writeFileSync(join(d, managed.path), 'The person rewrote this file.\n');
    const v2 = docAt('fixtures/pad-like/workflow.v2.json');
    const forced = dressBoth(v2, a, b, { noGit: true, force: true });
    const actions = new Set(forced.answer.steps.map((s) => s.action));
    expect([...actions].some((x) => x === 'backup' || x === 'keep' || x === 'merge')).toBe(true);
  });

  it('moves a dress of kit 0.3 to the current places: lock, base copies, config (DRS4)', () => {
    const legacy = treeOf(join(ROOT, 'fixtures/legacy-0.3/dressed'));
    const [a, b] = twin(legacy);
    const via = dressBoth(doc('pad-like'), a, b);
    expect(via.repo.locks.map((l) => l.path)).toEqual([LEGACY_LOCK_PATH]);
    const ops = via.answer.effects.map((e) => `${e.op} ${e.path}`);
    expect(ops).toContain(`removeTree ${LEGACY_BASE_DIR_03.slice(0, -1)}`);
    expect(ops).toContain(`remove ${LEGACY_LOCK_PATH}`);
    expect(Object.keys(treeOf(a)).some((p) => p.startsWith(BASE_DIR))).toBe(true);
    expect(Object.keys(treeOf(a)).some((p) => p.startsWith(LEGACY_BASE_DIR_03))).toBe(false);
  });

  it('moves base copies kept before kit 0.2 out of their old folder (DRS4)', () => {
    const [a, b] = twin();
    dressBoth(doc('pad-like'), a, b);
    for (const d of [a, b]) {
      const t = treeOf(d);
      for (const [p, text] of Object.entries(t)) {
        if (!p.startsWith(BASE_DIR)) continue;
        const key = p.slice(BASE_DIR.length, -'.base'.length);
        writeTree(d, { [`${LEGACY_BASE_DIR}${key}`]: text });
        rmSync(join(d, p));
      }
    }
    const via = dressBoth(doc('pad-like'), a, b);
    expect(via.answer.effects.map((e) => `${e.op} ${e.path}`)).toContain(`removeTree ${LEGACY_BASE_DIR.slice(0, -1)}`);
    expect(Object.keys(treeOf(a)).some((p) => p.startsWith(LEGACY_BASE_DIR))).toBe(false);
  });

  it('a dress that stops part way is finished by planning again, to the same repository (DRS5, D6)', () => {
    const whole = dir();
    writeTree(whole, START);
    const all = planVia(doc('pad-like'), whole).answer.effects;
    apply(whole, all);
    for (const cut of [1, Math.floor(all.length / 2), all.length - 1]) {
      const part = dir();
      writeTree(part, START);
      apply(part, planVia(doc('pad-like'), part).answer.effects.slice(0, cut));
      expect(planVia(doc('pad-like'), part).answer.noop).toBe(false);
      apply(part, planVia(doc('pad-like'), part).answer.effects);
      expect(treeOf(part)).toEqual(treeOf(whole));
      expect(planVia(doc('pad-like'), part).answer.noop).toBe(true);
    }
  });

  it('writes its intent first and removes it last, around every other change (DRS5, D6)', () => {
    const a = dir();
    writeTree(a, START);
    const effects = planVia(doc('pad-like'), a).answer.effects;
    expect(effects[0]).toEqual(expect.objectContaining({ op: 'write', path: DRESS_PENDING_PATH }));
    expect(effects.at(-1)).toEqual({ op: 'remove', path: DRESS_PENDING_PATH });
    expect(effects.at(-2)).toEqual(expect.objectContaining({ op: 'write', path: LOCK_PATH }));
    const ops = effects.map((e) => e.op);
    expect(ops.lastIndexOf('write', -3)).toBeLessThan(ops.indexOf('remove') === -1 ? Infinity : ops.indexOf('remove'));
  });

  it('a dress stopped after it merged into files the person owns is undressed cleanly: the intent keeps them known (DRS5, D6)', () => {
    for (const cut of [2, 4, 8]) {
      const a = dir();
      writeTree(a, START);
      const all = planVia(doc('pad-like'), a).answer.effects;
      apply(a, all.slice(0, cut));
      apply(a, planVia(doc('pad-like'), a).answer.effects);
      const paths = Object.keys(treeOf(a));
      const off = ask(c, 'undress.plan', { repo: snapshotOf(a, paths, NO_GIT), options: { noGit: true } });
      expect(off.blockers).toEqual([]);
      apply(a, off.effects);
      expect(treeOf(a)).toEqual(START);
    }
  });

  it('an intent left after the lock was written is only removed (DRS5, D6)', () => {
    const a = dir();
    writeTree(a, START);
    const all = planVia(doc('pad-like'), a).answer.effects;
    apply(a, all.slice(0, -1));
    const again = planVia(doc('pad-like'), a).answer;
    expect(again.effects).toEqual([{ op: 'remove', path: DRESS_PENDING_PATH }]);
    expect(again.noop).toBe(false);
    apply(a, again.effects);
    expect(planVia(doc('pad-like'), a).answer.noop).toBe(true);
  });

  it('a blocker stops the whole dress: no effects, and not a no-op (DRS6)', () => {
    const [a] = twin();
    const written = planVia(doc('pad-like'), a, { noGit: true }).answer.steps.find((s) => s.action === 'update' || s.action === 'create');
    if (written === undefined) throw new Error('the dress writes nothing');
    const dirty = { isRepo: true, dirtyPaths: [written.path] };
    const unclean = planVia(doc('pad-like'), a, {}, dirty).answer;
    expect(unclean.blockers.length).toBeGreaterThan(0);
    expect(unclean.effects).toEqual([]);
    expect(unclean.noop).toBe(false);
    const notGit = planVia(doc('pad-like'), a, {}, NO_GIT).answer;
    expect(notGit.blockers.length).toBeGreaterThan(0);
    const allowed = planVia(doc('pad-like'), a, { allowDirty: true }, dirty).answer;
    expect(allowed.blockers).toEqual([]);
  });

  it('refuses to dress with a harness other than the one pinned, naming both (DRS7)', () => {
    const a = dir();
    const h = ask(c, 'harness.compile', { doc: doc('mini') });
    if (!h.runnable) throw new Error('did not compile');
    const other = `sha256:${'0'.repeat(64)}`;
    const repo = snapshotOf(a, []);
    for (const type of ['dress.plan', 'dress.reads'] as const) {
      const body = type === 'dress.plan' ? { doc: doc('mini'), harness: other, repo, options: {} } : { doc: doc('mini'), harness: other, locks: [] };
      const r = c.handle(req(type, body));
      expect(refused(r, 'refused')).toMatch(new RegExp(`${h.harness}.*${other}`));
      if (!r.ok) expect(r.error.details).toEqual({ expected: other, actual: h.harness, compiler: c.name });
    }
  });

  it('a document that does not compile is answered as not runnable, for reads and plans alike (DRS8)', () => {
    const bad = docAt('fixtures/invalid/c1-loop-from-agent-step.json');
    const harness = `sha256:${'0'.repeat(64)}`;
    expect(ask(c, 'dress.reads', { doc: bad, harness, locks: [] }).runnable).toBe(false);
    expect(ask(c, 'dress.plan', { doc: bad, harness, repo: snapshotOf(dir(), []), options: {} }).runnable).toBe(false);
  });
});

describe('dress.reads', () => {
  it('names what the harness and the lock name, the .flowbench-new companions, and the places always read (DRS9)', () => {
    const [a] = twin();
    const fresh = planVia(doc('pad-like'), a).reads;
    expect(fresh.locks).toEqual([...DRESS_STATE_PATHS]);
    expect(fresh.baseDirs).toEqual([...DRESS_BASE_DIRS]);
    expect(fresh.files).toEqual([...fresh.files].sort());
    expect(fresh.files).toContain('.claude/settings.json');
    expect(fresh.files).toContain('CLAUDE.md');
    expect(fresh.files.some((p) => p.endsWith('.flowbench-new'))).toBe(true);
    apply(a, planVia(doc('pad-like'), a).answer.effects);
    // a lock that names a file the new harness no longer has: it is read, so the dress can remove it
    const lock = JSON.parse(readFileSync(join(a, LOCK_PATH), 'utf8')) as { files: Array<{ path: string; sha256: string; policy: string }> };
    lock.files.push({ path: '.claude/agents/gone.md', sha256: '0'.repeat(64), policy: 'managed' });
    writeFileSync(join(a, LOCK_PATH), JSON.stringify(lock));
    expect(planVia(doc('pad-like'), a).reads.files).toContain('.claude/agents/gone.md');
  });

  it('keeps its places equal to the compiler\'s own (DRS10)', () => {
    expect(DRESS_LOCK_PATHS).toEqual([LOCK_PATH, LEGACY_LOCK_PATH]);
    expect(DRESS_STATE_PATHS).toEqual([LOCK_PATH, LEGACY_LOCK_PATH, DRESS_PENDING_PATH]);
    expect(DRESS_PENDING_PATH.startsWith('.flowbench/')).toBe(true);
    expect(DRESS_BASE_DIRS).toEqual([BASE_DIR, LEGACY_BASE_DIR_03, LEGACY_BASE_DIR]);
  });
});

describe('locks', () => {
  it('passes over text at a lock\'s place that is not a lock, as an applier always has (DRS11)', () => {
    const r = lockOf([
      { path: '.flowbench/lock.json', text: 'not json' },
      { path: '.claude/flowbench.lock.json', text: '{"format":"other"}' },
    ]);
    expect(r).toEqual({ ok: true, value: undefined });
    expect(lockOf([{ path: '.flowbench/lock.json', text: '[1]' }])).toEqual({ ok: true, value: undefined });
    expect(lockOf([{ path: '.flowbench/lock.json', text: 'null' }])).toEqual({ ok: true, value: undefined });
  });

  it('refuses a lock in a lock\'s format but not a lock\'s shape, naming it (DRS12)', () => {
    const repo = { locks: [{ path: '.flowbench/lock.json' as const, text: '{"format":"flowbench.lock/v2","files":"x"}' }], files: {}, base: [], git: NO_GIT };
    expect(refused(c.handle(req('undress.plan', { repo, options: {} })), 'invalid')).toMatch(/The lock at \.flowbench\/lock\.json is not one the compiler reads/);
    expect(refused(c.handle(req('dress.reads', { doc: doc('mini'), harness: (() => { const h = ask(c, 'harness.compile', { doc: doc('mini') }); return h.runnable ? h.harness : ''; })(), locks: repo.locks })), 'invalid')).toMatch(/lock/);
    const h = ask(c, 'harness.compile', { doc: doc('mini') });
    if (!h.runnable) throw new Error('did not compile');
    refused(c.handle(req('dress.plan', { doc: doc('mini'), harness: h.harness, repo, options: {} })), 'invalid');
  });

  it('reads the current lock before kit 0.3\'s, and the current base copy before an older one (DRS13)', () => {
    const v2 = { format: 'flowbench.lock/v2', harness: { name: 'a', version: '1', hash: 'h', sourceHash: 's', compilerVersion: 'c', kitVersion: 'k' }, files: [], gitignore: { added: [], created: false } };
    const found = lockOf([
      { path: '.claude/flowbench.lock.json', text: JSON.stringify({ ...v2, harness: { ...v2.harness, name: 'old' } }) },
      { path: '.flowbench/lock.json', text: JSON.stringify(v2) },
    ]);
    expect(found.ok && found.value?.path).toBe(LOCK_PATH);
    const target = targetOf({ locks: [], files: {}, git: NO_GIT, base: [
      { dir: '.flowbench/base/', path: 'x.md.base', text: 'new' },
      { dir: '.claude/flowbench.base/', path: 'x.md', text: 'oldest' },
      { dir: '.claude/flowbench/base/', path: 'x.md.base', text: 'older' },
      { dir: '.flowbench/base/', path: 'no-suffix', text: 'ignored' },
    ] }, undefined, undefined);
    expect(target.base).toEqual({ 'x.md': 'new' });
  });
});

describe('undress.plan', () => {
  it('takes the harness off, back to the repository as it was, like the kit (UND1)', () => {
    const [a, b] = twin();
    dressBoth(doc('pad-like'), a, b);
    const answer = undressBoth(a, b);
    expect(answer.effects.some((e) => e.op === 'remove' && e.path === LOCK_PATH)).toBe(true);
    expect(treeOf(a)).toEqual(START);
  });

  it('on a repository with no harness, says so and changes nothing (UND2)', () => {
    const answer = ask(c, 'undress.plan', { repo: snapshotOf(dir(), ['README.md'], NO_GIT), options: { noGit: true } });
    expect(answer.blockers.join(' ')).toMatch(/not dressed/);
    expect(answer.effects).toEqual([]);
    expect(answer.noop).toBe(false);
  });

  it('effects of a plan are none when it has a blocker, whatever its steps (UND3)', () => {
    const plan = planUndress({ files: {}, base: {}, git: NO_GIT }, {});
    expect(effectsOf(plan, { locks: [], files: {}, base: [], git: NO_GIT }, { files: {}, base: {}, git: NO_GIT }, undefined)).toEqual([]);
  });

  it('reports no fault in any of this', () => {
    expect(errors).toEqual([]);
  });
});

describe('dress with force, and undress with force', () => {
  it('backs up a file the person rewrote that the new harness also changed, like the kit (DRS14)', () => {
    const v1 = docAt('fixtures/pad-like/workflow.json');
    const v2 = docAt('fixtures/pad-like/workflow.v2.json');
    const t1 = treeFor(v1);
    const t2 = treeFor(v2);
    const changed = t1.files.find((f) => f.policy === 'managed' && f.target !== undefined && t2.files.some((g) => g.target === f.target && g.sha256 !== f.sha256));
    if (changed?.target === undefined) throw new Error('no managed file changes between the versions');
    const path = changed.target;
    const [a, b] = twin();
    dressBoth(v1, a, b);
    for (const d of [a, b]) writeFileSync(join(d, path), 'The person rewrote this file.\n');
    const plain = planVia(v2, a).answer;
    expect(plain.steps.find((s) => s.path === path)?.action).toBe('conflict');
    const forced = dressBoth(v2, a, b, { noGit: true, force: true });
    expect(forced.answer.steps.find((s) => s.path === path)?.action).toBe('backup');
    expect(readFileSync(join(a, `${path}.bak`), 'utf8')).toBe('The person rewrote this file.\n');
  });

  it('undress with force removes a file the person edited, keeping it as <path>.bak, like the kit (UND4)', () => {
    const [a, b] = twin();
    dressBoth(doc('pad-like'), a, b);
    const { answer } = planVia(doc('pad-like'), a);
    const managed = answer.lock.files.find((f) => f.policy === 'managed');
    if (managed === undefined) throw new Error('no managed file');
    for (const d of [a, b]) writeFileSync(join(d, managed.path), 'Edited.\n');
    const off = undressBoth(a, b, { noGit: true, force: true });
    expect(off.steps.find((s) => s.path === managed.path)?.action).toBe('backup');
    expect(treeOf(a)[`${managed.path}.bak`]).toBe('Edited.\n');
  });

  it('an upgrade stopped part way is finished by planning again, and undresses cleanly (DRS15, D6)', () => {
    const v1 = docAt('fixtures/pad-like/workflow.json');
    const v2 = docAt('fixtures/pad-like/workflow.v2.json');
    const whole = dir();
    writeTree(whole, START);
    apply(whole, planVia(v1, whole).answer.effects);
    apply(whole, planVia(v2, whole).answer.effects);
    for (const cut of [1, 3, 6]) {
      const a = dir();
      writeTree(a, START);
      apply(a, planVia(v1, a).answer.effects);
      apply(a, planVia(v2, a).answer.effects.slice(0, cut));
      apply(a, planVia(v2, a).answer.effects);
      expect(treeOf(a)).toEqual(treeOf(whole));
      const off = ask(c, 'undress.plan', { repo: snapshotOf(a, Object.keys(treeOf(a)), NO_GIT), options: { noGit: true } });
      apply(a, off.effects);
      expect(treeOf(a)).toEqual(START);
    }
  });

  it('an intent for another harness than the lock\'s is passed over (DRS16)', () => {
    const v2 = { format: 'flowbench.lock/v2' as const, harness: { name: 'a', version: '1', hash: 'h', sourceHash: 's', compilerVersion: 'c', kitVersion: 'k' }, files: [], merges: [], gitignore: { added: ['x'], created: false } };
    const other = { ...v2, harness: { ...v2.harness, name: 'b' }, gitignore: { added: ['y'], created: true } };
    expect(recoverLock({ found: { lock: v2, path: LOCK_PATH }, pending: other })).toBe(v2);
    const both = recoverLock({ found: { lock: v2, path: LOCK_PATH }, pending: { ...v2, gitignore: { added: ['y'], created: true }, gitattributes: { added: ['z'], created: true } } });
    expect(both?.gitignore).toEqual({ added: ['x', 'y'], created: true });
    expect(both?.gitattributes).toEqual({ added: ['z'], created: true });
    expect(recoverLock({ found: undefined, pending: undefined })).toBeUndefined();
    const refusedIntent = stateOf([{ path: DRESS_PENDING_PATH, text: '{"format":"flowbench.lock/v2"}' }]);
    expect(refusedIntent.ok).toBe(false);
  });
});
