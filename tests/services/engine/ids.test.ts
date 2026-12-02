/**
 * Identity (spec §2, invariant "Identity"): the engine's one serializer must write exactly the
 * grammar the contract states, and take apart what it writes. Checked against the testkit's own
 * reading of the contract, over many generated ids.
 */
import { describe, expect, it } from 'vitest';
import { INST_RE, SCOPE_RE, ownerId, openerId, parseInstId, rng, seeds } from '@flowbench/testkit';
import { engine, missing, needed, type EngineModule } from '../sut.js';

describe.skipIf(!engine)(`run identity${engine ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  const E = (): EngineModule => needed(engine, '@flowbench/engine');

  it('writes the examples of the spec table', () => {
    expect(E().instId('main', 'implement')).toBe('main:implement');
    expect(E().instId('main', 'implement', 3)).toBe('main:implement#3');
    expect(E().childScope('main:build')).toBe('main/build');
    expect(E().childScope('main:build', 2)).toBe('main/build#2');
    expect(E().instId('main/build#2', 'implement')).toBe('main/build#2:implement');
    expect(E().openerOf('main/build#2')).toBe('main:build#2');
    expect(E().openerOf('main')).toBeUndefined();
  });

  it('round-trips random ids, deep copies included, and agrees with the contract grammar', () => {
    const steps = ['a', 'build', 'build-task', 'x_1', 'T9', 'implement'];
    for (const s of seeds(500)) {
      const r = rng(s);
      let scope = r.pick(['main', 'ship', 'w1']);
      for (let d = r.int(0, 4); d > 0; d--) scope = E().childScope(E().instId(scope, r.pick(steps), r.chance(0.6) ? r.int(1, 40) : undefined), undefined);
      const n = r.chance(0.5) ? r.int(1, 99) : undefined;
      const id = E().instId(scope, r.pick(steps), n);
      expect(SCOPE_RE.test(scope), scope).toBe(true);
      expect(INST_RE.test(id), id).toBe(true);
      const mine = parseInstId(id);
      if (!mine) throw new Error(`the oracle cannot read ${id}`);
      const theirs = E().parseInst(id);
      expect(theirs).toEqual({ scope: mine.scope, step: mine.step, ...(mine.n !== undefined ? { n: mine.n } : {}) });
      expect(E().instId(theirs.scope, theirs.step, theirs.n)).toBe(id);
      if (n !== undefined) expect(ownerId(id)).toBe(E().instId(theirs.scope, theirs.step));
      const op = E().openerOf(scope);
      expect(op).toBe(openerId(scope));
    }
  });

  it('refuses what is not an id, instead of guessing', () => {
    for (const bad of ['main.write', 'main', ':x', 'main:wr ite', 'main:x#y']) expect(() => E().parseInst(bad), bad).toThrow();
    for (const bad of ['has space', 'dot.ted', 'slash/ed', 'colon:ed', '']) expect(() => E().instId('main', bad), bad).toThrow();
  });

  it('keeps people’s names out of ids: wild step names never reach an id', () => {
    // ids are made from step ids (slugs) only; names with spaces, quotes or Hebrew stay labels
    expect(() => E().instId('main', 'שלב')).toThrow();
    expect(() => E().instId('main', 'step 🚀')).toThrow();
  });
});
