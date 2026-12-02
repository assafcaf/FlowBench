/**
 * Upgrading a repository dressed by kit 0.3 (fixtures/legacy-0.3/dressed: a v1 lock in
 * `.claude/flowbench.lock.json`, base copies in `.claude/flowbench/base/`, the config in
 * `.claude/flowbench/config.env`) to today's harness of the same workflow: the plan reads the old
 * lock, keeps what the person wrote, and leaves a v2 lock; then nothing is left to do, and an
 * undress gives back what the person had before the first dress (fixtures/legacy-0.3/before).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LOCK_FORMAT, type DressLock, type TargetSnapshot } from '@flowbench/schema';
import {
  BASE_DIR,
  CONFIG_PATH,
  LEGACY_BASE_DIR_03,
  LEGACY_CONFIG_PATH,
  LEGACY_LOCK_PATH,
  baseKeyOf,
  compile,
  extraPathsToRead,
  isLockFormat,
  mergePathsOf,
  normalizeLock,
  planDress,
  planIsNoop,
  planUndress,
} from '../../src/index.js';
import { must } from '../../src/fault.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { apply } from './helpers.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const read = (rel: string): Record<string, string> => {
  const root = join(ROOT, rel);
  return Object.fromEntries(walk(root).map((p) => [relative(root, p).split('\\').join('/'), readFileSync(p, 'utf8')]));
};

/** What the dresser reads from a kit 0.3 repository: its files, the v1 lock where 0.3 kept it, and the base copies. */
function legacySnapshot(): TargetSnapshot {
  const all = read('fixtures/legacy-0.3/dressed');
  const lock = JSON.parse(must(all[LEGACY_LOCK_PATH], 'the v1 lock')) as DressLock;
  const files: Record<string, string> = {};
  const base: Record<string, string> = {};
  for (const [p, c] of Object.entries(all)) {
    if (p.startsWith(LEGACY_BASE_DIR_03)) base[must(baseKeyOf(p.slice(LEGACY_BASE_DIR_03.length)), `the base key of ${p}`)] = c;
    else if (p !== LEGACY_LOCK_PATH) files[p] = c;
  }
  return { lock, lockPath: LEGACY_LOCK_PATH, files, base, git: { isRepo: true, dirtyPaths: [] } };
}

const harness = () => must(compile(JSON.parse(readFileSync(join(ROOT, 'fixtures/pad-like/workflow.json'), 'utf8')), { kit: KIT_STUB, compilerVersion: COMPILER_VERSION }).tree, 'the ship harness');

describe('a repository dressed by kit 0.3', () => {
  it('reads its v1 lock as v2: merges for settings and CLAUDE.md, owners for its files, Claude as its target', () => {
    const v1 = must(legacySnapshot().lock, 'the v1 lock');
    expect(isLockFormat(v1.format)).toBe(true);
    expect(isLockFormat('flowbench.lock/v0')).toBe(false);
    const v2 = normalizeLock(v1);
    expect(v2.format).toBe(LOCK_FORMAT);
    expect(v2.targets).toEqual(['claude']);
    expect(v2.files.every((f) => typeof f.owner === 'string')).toBe(true);
    expect(v2.merges.map((m) => m.path).sort()).toEqual(['.claude/settings.json', 'CLAUDE.md']);
    expect(mergePathsOf(v1)).toEqual(v2.merges.map((m) => m.path));
    expect(mergePathsOf(undefined)).toEqual([]);
    expect(extraPathsToRead(v1)).toEqual(expect.arrayContaining(['.claude/settings.json', 'CLAUDE.md', '.gitignore']) as unknown);
    // a v2 lock is read as it is
    expect(normalizeLock(v2)).toEqual(v2);
  });

  it('upgrades to today\'s harness: no blockers, the config moves, the person\'s notes stay, a v2 lock is written', () => {
    const before = legacySnapshot();
    const tree = harness();
    const plan = planDress(tree, before);
    expect(plan.blockers).toEqual([]);
    expect(plan.previous?.name).toBe('ship');
    expect(plan.lock.format).toBe(LOCK_FORMAT);
    const after = apply(before, plan, tree);
    expect(after.files[CONFIG_PATH]).toBeDefined();
    expect(after.files[LEGACY_CONFIG_PATH]).toBeUndefined();
    expect(after.files['CLAUDE.md']).toContain('My notes.');
    expect(Object.keys(after.base).every((p) => !p.startsWith(BASE_DIR))).toBe(true);
    expect(planIsNoop(planDress(tree, after), after, tree)).toBe(true);
  });

  it('undresses back to what the person had before the first dress', () => {
    const tree = harness();
    const before = legacySnapshot();
    const after = apply(before, planDress(tree, before), tree);
    const back = apply(after, planUndress(after), undefined, true);
    const mine = read('fixtures/legacy-0.3/before');
    for (const [p, c] of Object.entries(mine)) expect(back.files[p], p).toBe(c);
    expect(back.lock).toBeUndefined();
  });

  it('refuses to dress over uncommitted changes, naming them, unless told to', () => {
    const t = { ...legacySnapshot(), git: { isRepo: true, dirtyPaths: ['.claude/agents/planner.md', 'CLAUDE.md'] } };
    const plan = planDress(harness(), t);
    expect(plan.blockers.join(' ')).toContain('have uncommitted changes');
    expect(planDress(harness(), t, { allowDirty: true }).blockers).toEqual([]);
  });
});
