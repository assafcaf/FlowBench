import { describe, expect, it } from 'vitest';
import { checkTrace } from '../src/trace.js';

const files: Record<string, string> = { 'tests/a.test.ts': "it('S01 holds', …); it('a crash keeps the log', …)" };
const read = (p: string): string | undefined => files[p];
const table = (rows: string[]): string => ['# Trace', '', '| Id | Review | Tests | Not tested yet, and why |', '|---|---|---|---|', ...rows].join('\n');
const msgs = (t: string): string[] => checkTrace('TRACE.md', t, read).map((f) => f.message);

describe('the trace table (R9)', () => {
  it('passes tests that exist, by path and exact title', () => {
    expect(msgs(table(['| S01 | Covered | `tests/a.test.ts` › S01; `tests/a.test.ts` › "a crash keeps the log" | — |', '| S02 | Gap | — | No contract yet. |', '| S03 | Partly | `tests/a.test.ts` | — |']))).toEqual([]);
  });

  it('names a missing file, a missing title, a bad entry, and a row with neither test nor reason', () => {
    const out = msgs(table(['| S01 | x | `tests/b.test.ts` › S01 | — |', '| S02 | x | `tests/a.test.ts` › "a crash loses the log" | — |', '| S03 | x | engine/scenarios › S03 | — |', '| S04 | x | — | — |']));
    expect(out).toEqual([
      'S01 names tests/b.test.ts, which does not exist.',
      'S02 names the test "a crash loses the log", which tests/a.test.ts does not have.',
      'S03: "engine/scenarios › S03" is not `<path>.test.ts` › <title>.',
      'S04 names no test and gives no reason.',
    ]);
  });

  it('wants a Tests column', () => {
    expect(msgs('| Id | Status |\n|---|---|\n| S01 | x |')).toEqual(['has no table with a "Tests" column.']);
  });
});
