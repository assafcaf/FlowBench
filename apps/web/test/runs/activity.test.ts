/** The words of what runs inside a block: which lanes are the block's, tallies, times, the badge. */
import { describe, expect, it } from 'vitest';
import {
  activityBadge,
  foldProofs,
  proofName,
  defaultVoice,
  foldDone,
  laneCounts,
  lanesOf,
  laneSays,
  laneTime,
  tallyBadge,
  tallyWords,
  stepKeyOf,
  uncovered,
  voiceGroups,
  voiceName,
  voicesOf,
  laneLabel,
} from '../../src/runs/activity';
import type { Lane, StepRow } from '../../src/runs/api';

const T = Date.parse('2026-11-30T10:00:00Z');
const at = (min: number) => new Date(T - min * 60000).toISOString();
const lane = (o: Partial<Lane> & Pick<Lane, 'key'>): Lane => ({ id: `x-${o.key}`, kind: 'agent', who: 'developer', state: 'running', ...o });

describe('activity words', () => {
  it("a block's lanes: its own key, its items and its checks, not a sibling with the same prefix", () => {
    const ls = [lane({ key: 'build.implement' }), lane({ key: 'build.implement.2' }), lane({ key: 'build.implement.lint' }), lane({ key: 'build.implementer' }), lane({ key: 'ship.implement' })];
    expect(lanesOf(ls, 'build.implement').map((l) => l.key)).toEqual(['build.implement', 'build.implement.2', 'build.implement.lint']);
    expect(lanesOf(undefined, 'x')).toEqual([]);
  });
  it('tallies read failures first, in words; a bar total only when known', () => {
    expect(tallyWords({ unit: 'tests', done: 130, total: 400, passed: 128, failed: 2 })).toBe('2 failed · 128 passed · 270 to go');
    expect(tallyWords({ unit: 'tests', done: 43, total: 43, passed: 40, failed: 1, skipped: 2 })).toBe('1 failed · 40 passed · 2 skipped');
    expect(tallyWords({ unit: 'files', done: 3 })).toBe('3 files');
    expect(tallyWords({ unit: 'tests', done: 12, total: 40 })).toBe('12 of 40 tests');
    expect(tallyBadge({ unit: 'tests', done: 130, total: 400 })).toBe('130/400');
    expect(tallyBadge({ unit: 'tests', done: 130 })).toBe('130 tests');
  });
  it('a running lane silent for over two minutes reads "quiet"; a finished one its length', () => {
    expect(laneTime(lane({ key: 'a', startedAt: at(5), seenAt: at(1) }), T)).toEqual({ text: '5 min' });
    expect(laneTime(lane({ key: 'a', startedAt: at(9), seenAt: at(4) }), T)).toEqual({ text: 'quiet 4 min', quiet: true });
    expect(laneTime(lane({ key: 'a', state: 'done', startedAt: at(9), endedAt: at(2) }), T)).toEqual({ text: '7 min' });
  });
  it('counts, the line under a lane, the items no lane covers, and the badge', () => {
    const ls = [lane({ key: 'b.i.1', state: 'done', result: 'DONE' }), lane({ key: 'b.i.2', now: 'Edit a.ts' }), lane({ key: 'b.i.3' })];
    expect(laneCounts(ls)).toBe('2 running · 1 done');
    expect(ls.map(laneSays)).toEqual(['DONE', 'Edit a.ts', undefined]);
    const rows = [{ key: 'b.i.2' }, { key: 'b.i.4' }] as StepRow[];
    expect(uncovered(rows, ls).map((r) => r.key)).toEqual(['b.i.4']);
    expect(activityBadge(ls)).toBe('2 running');
    expect(activityBadge([ls[1]!])).toBeUndefined();
    expect(activityBadge([lane({ key: 'c', kind: 'script', tally: { unit: 'tests', done: 5, total: 9 } })])).toBe('5/9');
  });
  it('no heartbeat is not silence; an agent that asked waits; only failures known still says how many ran', () => {
    expect(laneTime(lane({ key: 'a', startedAt: at(9) }), T)).toEqual({ text: '9 min' });
    expect(laneTime(lane({ key: 'a', state: 'waiting', startedAt: at(9), seenAt: at(3) }), T)).toEqual({ text: 'waiting 3 min' });
    expect(laneSays(lane({ key: 'a', state: 'waiting', result: 'ASK which db?' }))).toBe('ASK which db?');
    expect(laneCounts([lane({ key: 'a', state: 'waiting' }), lane({ key: 'b' })])).toBe('1 needs you · 1 running');
    expect(tallyWords({ unit: 'files', done: 3, total: 10, failed: 1 })).toBe('1 failed · 3 files run · 7 to go');
  });
});

describe('the transcript, one voice at a time', () => {
  const a1 = lane({ id: 'a-1', key: 'b.implement.1', state: 'done' });
  const a2 = lane({ id: 'a-2', key: 'b.implement.2' });
  const d3 = lane({ id: 'd-b.x', key: 'b.x' });
  it('the orchestrator, then each agent the orchestrator started that has lines or runs; a replaced try stays reachable', () => {
    const lines = [{}, { lane: 'a-1' }, { lane: 'a-1' }, { lane: 'a-0' }, {}];
    expect(voicesOf(lines, [a1, a2, d3]).map((v) => [v.id, v.lines])).toEqual([
      ['', 2],
      ['a-1', 2],
      ['a-2', 0],
      ['a-0', 1],
    ]);
    expect(voiceName(a2)).toBe('developer · 2');
  });
  it("an agent the app's engine runs (lane e-<key>) is a voice too, never an agent from an earlier try", () => {
    const e1 = lane({ id: 'e-main.list', key: 'main.list', state: 'done' });
    const e2 = lane({ id: 'e-one.2.write', key: 'one.2.write', copy: '2', state: 'done' });
    expect(voicesOf([{ lane: 'e-main.list' }, { lane: 'e-one.2.write' }], [e1, e2]).map((v) => [v.id, !!v.lane])).toEqual([
      ['', false],
      ['e-main.list', true],
      ['e-one.2.write', true],
    ]);
  });
  it('names a lane by its agent, or by its task when the agent name says nothing', () => {
    expect(laneLabel(lane({ id: 'a-3', key: 'b.implement', title: 'Fix the parser\nmore' }))).toEqual({ name: 'developer', detail: 'Fix the parser' });
    expect(laneLabel(lane({ id: 'a-4', key: 'b.implement', who: 'general-purpose', title: 'Fix the parser' }))).toEqual({ name: 'Fix the parser', detail: 'general-purpose' });
    expect(laneLabel(lane({ id: 'a-5', key: 'b.implement', who: 'agent' }))).toEqual({ name: 'agent' });
  });
  it('shows the one running agent first; with several running, their parent', () => {
    expect(defaultVoice(voicesOf([], [a1, a2]))).toBe('a-2');
    expect(defaultVoice(voicesOf([], [a1, a2, lane({ id: 'a-3', key: 'b.implement.3' })]))).toBe('');
    expect(defaultVoice(voicesOf([], [a1]))).toBe('');
  });
});

describe('the transcript list, by step', () => {
  const mk = (id: string, key: string, who: string, state: Lane['state']) => lane({ id, key, who, state });
  const lanes = [
    mk('a-s', 'm.spec', 'writer', 'done'),
    ...[1, 2, 3, 4, 5].map((n) => mk(`a-${n}`, `m.impl.${n}`, 'dev', n < 4 ? 'done' : 'running')),
    mk('a-r', 'm.impl.review', 'reviewer', 'running'),
  ];
  const voices = voicesOf(lanes.map((l) => ({ lane: l.id })).concat({ lane: 'a-0' }), lanes);
  it('groups agents by the step they work for, named from the run; a replaced try goes last; one agent is named once', () => {
    const gs = voiceGroups(voices, [{ key: 'm.impl', name: 'Implement' }]);
    expect(gs.map((g) => [g.name, g.who, g.voices.length])).toEqual([
      ['spec', 'writer', 1],
      ['Implement', undefined, 6],
      ['Earlier tries', undefined, 1],
    ]);
    expect(stepKeyOf('m.impl.3')).toBe('m.impl');
  });
  it('a busy group folds its finished agents, but never the one shown', () => {
    const g = voiceGroups(voices, [])[1]!;
    const f = foldDone(g, 'a-2');
    expect(f.shown.map((v) => v.id)).toEqual(['a-2', 'a-4', 'a-5', 'a-r']);
    expect(f.folded.map((v) => v.id)).toEqual(['a-1', 'a-3']);
    expect(foldDone({ ...g, voices: g.voices.slice(0, 3) }, '').folded).toEqual([]);
  });
});

describe('rule proofs', () => {
  it('a proof folds into the agent that ran it; a failing one keeps its own row; a real script stays', () => {
    const ls = [
      lane({ id: 'a-1', key: 'b.impl.1' }),
      lane({ id: 's-p1', key: 'b.impl.1.no-main-branch', kind: 'script', who: 'no-main-branch', state: 'done' }),
      lane({ id: 'a-2', key: 'b.impl.2' }),
      lane({ id: 's-p2', key: 'b.impl.2.no-main-branch', kind: 'script', who: 'no-main-branch', state: 'failed' }),
      lane({ id: 's-t', key: 'b.tests', kind: 'script', who: 'run-tests' }),
    ];
    const f = foldProofs(ls);
    expect(f.map((l) => l.id)).toEqual(['a-1', 'a-2', 's-p2', 's-t']);
    expect(f[0]!.proofs!.map(proofName)).toEqual(['no main branch']);
    expect(f[1]!.proofs!.map((p) => p.state)).toEqual(['failed']);
    expect(f[3]!.proofs).toBeUndefined();
  });
});
