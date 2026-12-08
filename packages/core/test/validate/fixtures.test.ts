import { describe, expect, it } from 'vitest';
import { RULES, hasErrors, validate } from '../../src/index.js';
import { invalidFixtures, load } from './helpers.js';

describe('fixtures', () => {
  it.each(['pad-like/workflow.json', 'pad-like/workflow.v2.json'])('%s has no errors and no warnings', (rel) => {
    expect(validate(load(rel))).toEqual([]);
  });

  it.each(invalidFixtures())('$rel yields exactly $rule', ({ rel, rule, warning }) => {
    const diags = validate(load(rel));
    expect([...new Set(diags.map((d) => d.rule))]).toEqual([rule]);
    expect(diags.every((d) => d.level === (warning ? 'warning' : 'error'))).toBe(true);
    expect(hasErrors(diags)).toBe(!warning);
  });

  // C26 has two: a called main Trigger, and two Triggers in one workflow. F13 has two: an absolute
  // path, and a path naming a variable the engine never fills ({copy}).
  const EXTRA: Record<string, number> = { C26: 2, F13: 2 };

  // M1–M6 judge a version against a machine's readiness, an input no file carries: test/validate/machine.test.ts.
  // T11 judges a harness that cannot continue a session, and every harness can today: test/validate/session.test.ts
  const FILE_RULES = Object.values(RULES).filter((r) => !r.id.startsWith('M') && r.id !== 'T11');

  it('every rule in the catalogue a file alone can break has its fixtures (one, C26 and F13 two), at its level', () => {
    const fixtures = invalidFixtures();
    for (const r of FILE_RULES) {
      const mine = fixtures.filter((f) => f.rule === r.id);
      expect(mine, r.id).toHaveLength(EXTRA[r.id] ?? 1);
      for (const m of mine) expect(m.warning, r.id).toBe(r.level === 'warning');
    }
    expect(fixtures).toHaveLength(FILE_RULES.length + Object.values(EXTRA).reduce((n, k) => n + k - 1, 0));
  });
});
