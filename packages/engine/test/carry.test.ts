/** ADR-0059 amendment 1: the run files a continued run carries, read from the old run's own log. */
import type { EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { carriedFiles } from '../src/index.js';
import { agent, planOf } from './plans.js';

const OWN = '.work/runs/old';
const plan = planOf([agent('a'), agent('b'), { id: 'w', key: 'main.w', name: 'Block', kind: 'workflow', workflow: 'inner', copyIn: [] }], [['a'], ['b'], ['w']], {
  inner: { id: 'inner', name: 'Inner', isRoot: false, stages: [['start'], ['g'], ['end']], steps: { start: { id: 'start', key: 'inner.start', name: 'Start', kind: 'trigger' }, g: { ...agent('g'), key: 'inner.g', name: 'Grill' }, end: { id: 'end', key: 'inner.end', name: 'End', kind: 'end', result: 'success' } } },
});

/** An effect asked of `inst` and done with `result`. */
let id = 0;
const effect = (inst: string, input: Record<string, unknown>, result: Record<string, unknown>) => {
  const e = `e${String(++id)}`;
  return [
    { type: 'EffectRequested', id: e, inst, input: { inst, ...input } },
    { type: 'EffectDone', id: e, result },
  ];
};

function log(bodies: Array<Record<string, unknown>>): EngineEvent[] {
  const all = [{ type: 'RunStarted', runId: 'old', plan, workflow: 'main' }, ...bodies];
  return all.map((b, i) => ({ ...b, seq: i + 1, at: '2026-12-07T10:00:00.000Z' }) as unknown as EngineEvent);
}

describe('carriedFiles', () => {
  it("names each file a carried step wrote in the old run's folder, with what the log recorded of it; never another step's, never a file outside the folder", () => {
    const events = log([
      // the trigger wrote its inputs before the engine recorded the copies' hashes: the text it wrote
      ...effect('main:start', { kind: 'files', copy: [{ from: 'x', to: `${OWN}/seed.md` }], write: [{ to: `${OWN}/start-out.md`, text: 'Build it.\n' }] }, { kind: 'files' }),
      ...effect('main:a', { kind: 'turn', outputs: [] }, { kind: 'turn', stopReason: 'end_turn', hashes: { [`${OWN}/a.md`]: 'h1', 'src/x.ts': 'h2', [`${OWN}/gone.md`]: null } }),
      // a later attempt of the same file: the last write is the one carried
      ...effect('main:a', { kind: 'turn', outputs: [] }, { kind: 'turn', stopReason: 'end_turn', hashes: { [`${OWN}/a.md`]: 'h3' } }),
      ...effect('main:a', { kind: 'script', stdout: `${OWN}/lint.txt`, report: `./${OWN}/lint.json` }, { kind: 'script', passed: true, output: '' }),
      ...effect('main:b', { kind: 'turn', outputs: [] }, { kind: 'turn', stopReason: 'end_turn', hashes: { [`${OWN}/b.md`]: 'h4' } }),
      { type: 'ScopeOpened', scope: 'main/w', workflow: 'inner', parent: 'main:w' },
      ...effect('main/w:g', { kind: 'turn', outputs: [] }, { kind: 'turn', stopReason: 'end_turn', hashes: { [`${OWN}/plan.md`]: 'h5' } }),
      ...effect('main/w:g', { kind: 'gather', out: 'all.md' }, { kind: 'gather', ok: true }),
      ...effect('main/w:g', { kind: 'gather', out: `${OWN}/sum.md` }, { kind: 'gather', ok: true, hashes: { [`${OWN}/sum.md`]: 'h6' } }),
      ...effect('main/w:g', { kind: 'gather', out: 'bad.md' }, { kind: 'gather', ok: false, error: 'no' }),
      ...effect('main/w:g', { kind: 'script', stdout: `${OWN}/t.txt` }, { kind: 'script', passed: true, output: '', hashes: { [`${OWN}/t.txt`]: 'h7' } }),
      ...effect('main/w:g', { kind: 'files', copy: [], write: [] }, { kind: 'files', hashes: { [`${OWN}/c.md`]: 'h8' } }),
    ]);
    const files = carriedFiles(events, ['main:start', 'main:a', 'main:w']);
    expect(Object.fromEntries(files.map((f) => [f.rel, f]))).toEqual({
      'seed.md': { rel: 'seed.md', by: 'Start' },
      'start-out.md': { rel: 'start-out.md', by: 'Start', text: 'Build it.\n' },
      'a.md': { rel: 'a.md', by: 'a', hash: 'h3' },
      'lint.txt': { rel: 'lint.txt', by: 'a' },
      'lint.json': { rel: 'lint.json', by: 'a' },
      // a carried block carries everything inside it
      'plan.md': { rel: 'plan.md', by: 'Grill', hash: 'h5' },
      'all.md': { rel: 'all.md', by: 'Grill' },
      'sum.md': { rel: 'sum.md', by: 'Grill', hash: 'h6' },
      't.txt': { rel: 't.txt', by: 'Grill', hash: 'h7' },
      'c.md': { rel: 'c.md', by: 'Grill', hash: 'h8' },
    });
    expect(carriedFiles(events, ['main:b']).map((f) => f.rel)).toEqual(['b.md']);
    expect(carriedFiles(events, [])).toEqual([]);
    expect(carriedFiles([], ['main:a'])).toEqual([]);
  });
});
