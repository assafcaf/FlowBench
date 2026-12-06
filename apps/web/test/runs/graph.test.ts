/**
 * The run's graph (design-2 §4.3): fb.sh keys → blocks over main, item and nested keys, the state
 * precedence, progress counts, the default selection, the one pulse, and the summary line.
 * Fixture: fixtures/pad-like (ship › build, where build dispatches Implement per task, fanOut 3).
 */
import { asShown } from '../../src/store/names';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { blockOfKey, blockStates, defaultPick, progressWord, pulseOf, settle, summaryParts, workflowOf, type BlockState } from '../../src/runs/graph';
import { BLOCK_STATE } from '../../src/runs/words';
import { askTime, blockLanes, blockTime } from '../../src/runs/graph';
import type { NeedsItem, StepRow } from '../../src/runs/api';

// as the run page draws it: named and with nested ports (ADR-0052)
const doc = asShown(JSON.parse(readFileSync(join(__dirname, '../../../../fixtures/pad-like/workflow.json'), 'utf8')) as WorkflowFile);
const ship = workflowOf(doc, 'ship')!;

const T = (m: number) => new Date(Date.UTC(2026, 10, 30, 7, m)).toISOString();
const row = (key: string, status?: StepRow['status'], o: Partial<StepRow> = {}): StepRow => ({
  key,
  name: key,
  kind: /\.\d+$/.test(key) ? 'item' : 'agent',
  depth: key.split('.').length - 2,
  ...(status ? { status } : {}),
  ...o,
});
const item = (key: string, o: Partial<NeedsItem> = {}): NeedsItem => ({ id: `r:gate:${key}:x`, rid: 'r', kind: 'gate', key, question: 'Go?', answers: [], show: [], since: T(30), ...o });
const stateOf = (steps: StepRow[], items: NeedsItem[] = [], wf = 'ship') => {
  const m = blockStates(doc, wf, { steps, items });
  return (id: string): BlockState | undefined => m.get(id)?.state;
};

describe('blockStates: keys to blocks', () => {
  it('maps main keys; the root Trigger reads done once the run has started; nothing else is idle', () => {
    const s = stateOf([row('ship.start', 'done'), row('ship.spec', 'done'), row('ship.approve-spec', 'done'), row('ship.plan', 'start')]);
    expect(s('start')).toBe('done');
    expect(s('spec')).toBe('done');
    expect(s('plan')).toBe('running');
    expect(s('build')).toBe('idle');
    expect(s('done')).toBe('idle');
    // A manual trigger is done even before any row is there: the run exists.
    expect(stateOf([])('start')).toBe('done');
  });

  it('gathers a nested workflow block from its sub-workflow keys, with steps progress (not counting its Trigger)', () => {
    const m = blockStates(doc, 'ship', { steps: [row('ship.plan', 'done'), row('build.write-tests', 'done'), row('build.implement', 'start')], items: [] });
    const b = m.get('build')!;
    expect(b.state).toBe('running');
    expect(b.rows.map((r) => r.key)).toEqual(['build.write-tests', 'build.implement']);
    expect(b.progress).toEqual({ done: 1, total: 4, of: 'steps' });
    expect(progressWord(b.progress!)).toBe('1 of 4 steps');
  });

  it('a nested block is done when its End is done', () => {
    const s = stateOf([row('build.write-tests', 'done'), row('build.implement', 'done'), row('build.run-tests', 'done'), row('build.finish', 'done')]);
    expect(s('build')).toBe('done');
  });

  it('item keys: progress is done items of the larger of items seen and the dispatch fanOut', () => {
    const steps = [row('build.implement.1', 'done'), row('build.implement.2', 'done'), row('build.implement.3', 'start'), row('build.implement.4', 'start')];
    const m = blockStates(doc, 'build', { steps, items: [] });
    const imp = m.get('implement')!;
    expect(imp.state).toBe('running');
    expect(progressWord(imp.progress!)).toBe('2 of 4');
    // Fewer items than fanOut (3): the fanOut counts.
    const few = blockStates(doc, 'build', { steps: [row('build.implement.1', 'done')], items: [] }).get('implement')!;
    expect(few.progress).toEqual({ done: 1, total: 3, of: 'items' });
    // Every item done = done.
    expect(blockStates(doc, 'build', { steps: [row('build.implement.1', 'done'), row('build.implement.2', 'done')], items: [] }).get('implement')!.state).toBe('done');
    // The nested Trigger (called) is done once its workflow has started, idle before.
    expect(m.get('start')!.state).toBe('done');
    expect(blockStates(doc, 'build', { steps: [], items: [] }).get('start')!.state).toBe('idle');
  });
});

describe('blockStates: the first state that holds wins', () => {
  const k = 'build.implement';
  const items = (st: StepRow['status'][]) => st.map((x, i) => row(`${k}.${i + 1}`, x));
  const of = (steps: StepRow[], open: NeedsItem[] = []) => blockStates(doc, 'build', { steps, items: open }).get('implement')!.state;

  it('needs-you beats failed (an open item on the block or inside it; answered and expired ones do not count)', () => {
    expect(of(items(['failed', 'start']), [item(`${k}.2`)])).toBe('needs-you');
    expect(of(items(['failed']), [item(k)])).toBe('needs-you');
    expect(of(items(['failed']), [item(k, { answered: { answer: 'approve', label: 'Approve', at: T(31), by: 'you' } })])).toBe('failed');
    expect(of(items(['failed']), [item(k, { expired: true })])).toBe('failed');
    expect(of([row(k, 'start', { waiting: true })])).toBe('needs-you');
  });
  it('failed > rejected > blocked > running > done > skipped > idle', () => {
    expect(of(items(['rejected', 'failed', 'blocked', 'start']))).toBe('failed');
    expect(of(items(['blocked', 'rejected', 'start']))).toBe('rejected');
    expect(of(items(['start', 'blocked', 'done']))).toBe('blocked');
    expect(of(items(['done', 'start']))).toBe('running');
    expect(of([row(k, 'done')])).toBe('done');
    expect(of([row(k, 'skip')])).toBe('skipped');
    expect(of([])).toBe('idle');
  });
  it('an open item inside a nested workflow makes its block need you at the root', () => {
    expect(stateOf([row('build.write-tests', 'start')], [item('build.write-tests', { kind: 'permission' })])('build')).toBe('needs-you');
  });
  it('a failed check inside a nested block that a loop went past does not fail the block', () => {
    const s = stateOf([row('build.run-tests', 'failed', { startedAt: T(10), endedAt: T(12) }), row('build.implement', 'start', { startedAt: T(13) })]);
    expect(s('build')).toBe('running');
    const t = stateOf([row('build.run-tests', 'failed', { startedAt: T(10), endedAt: T(12) }), row('build.implement', 'done', { startedAt: T(5), endedAt: T(9) })]);
    expect(t('build')).toBe('failed');
  });
});

describe('the page around the states', () => {
  const steps = [
    row('ship.start', 'done', { startedAt: T(0), endedAt: T(0) }),
    row('ship.spec', 'done', { startedAt: T(0), endedAt: T(8) }),
    row('ship.approve-spec', 'done', { startedAt: T(8), endedAt: T(9) }),
    row('ship.plan', 'done', { startedAt: T(9), endedAt: T(14) }),
    row('build.implement', 'start', { startedAt: T(15) }),
  ];
  const run = { steps, items: [] as NeedsItem[] };
  const m = blockStates(doc, 'ship', run);

  it('default pick: needs you, else running, else the last finished', () => {
    expect(defaultPick(ship, m, run)).toBe('build');
    const done = { steps: steps.slice(0, 4), items: [] };
    expect(defaultPick(ship, blockStates(doc, 'ship', done), done)).toBe('plan');
    const asking = { steps: [...steps.slice(0, 2), row('ship.approve-spec', 'start', { waiting: true })], items: [item('ship.approve-spec')] };
    expect(defaultPick(ship, blockStates(doc, 'ship', asking), asking)).toBe('approve-spec');
  });

  it('one pulse: the first running block in stage order', () => {
    expect(pulseOf(ship, m, run)).toBe('build');
    const two = { steps: [row('ship.spec', 'start'), row('ship.plan', 'start')], items: [] };
    expect(pulseOf(ship, blockStates(doc, 'ship', two), two)).toBe('spec');
  });

  it('the summary line: done counted, running named, the rest counted (the Trigger left out)', () => {
    expect(summaryParts(ship, m, run)).toEqual([
      { state: 'done', text: '3 done' },
      { state: 'running', text: 'Build running' },
      { state: 'idle', text: '3 not started' },
    ]);
  });

  it('every block state has a glyph and a word; list rows map back to their block', () => {
    for (const w of Object.values(BLOCK_STATE)) expect(w.word && w.icon).toBeTruthy();
    expect(BLOCK_STATE['needs-you'].word).toBe('Needs you');
    expect(blockOfKey(m).get('build.implement')).toBe('build');
    expect(blockOfKey(m).get('ship.plan')).toBe('plan');
  });

  it('a block time: running for how long, or from first start to last end', () => {
    const now = Date.parse(T(18));
    expect(blockTime(m.get('build')!, now)).toBe('running 3 min');
    expect(blockTime(m.get('spec')!, now)).toBe('8 min');
    expect(blockTime(m.get('done')!, now)).toBe('');
  });
});

describe('a stopped run', () => {
  const steps = [row('ship.start', 'done', { startedAt: T(0), endedAt: T(0) }), row('ship.spec', 'start', { startedAt: T(1) })];
  it('its unfinished step reads "Stopped during this step", with the time it ran, and no pulse', () => {
    const run = settle({ state: 'stopped' as const, steps, lanes: [], endedAt: T(9) });
    const spec = run.steps.find((r) => r.key === 'ship.spec')!;
    expect(spec.stopped).toBe(true);
    expect(spec.endedAt).toBe(T(9));
    const m = blockStates(doc, 'ship', { steps: run.steps, items: [] });
    expect(m.get('spec')!.state).toBe('stopped');
    expect(BLOCK_STATE.stopped.word).toBe('Stopped during this step');
    expect(blockTime(m.get('spec')!, Date.parse(T(50)))).toBe('ran 8 min');
    expect(pulseOf(ship, m, run)).toBeUndefined();
  });
  it('without an end time it stops at the last sign of life; a running or waiting run is left as it is', () => {
    const lanes = [{ id: 'a-1', key: 'ship.spec', kind: 'agent' as const, who: 'writer', state: 'running' as const, startedAt: T(1), seenAt: T(6) }];
    expect(settle({ state: 'failed' as const, steps, lanes }).steps[1]!.endedAt).toBe(T(6));
    const live = { state: 'running' as const, steps, lanes: [] };
    expect(settle(live)).toBe(live);
    const asking = settle({ state: 'stopped' as const, steps: [row('ship.approve-spec', 'start', { waiting: true, startedAt: T(2) })], lanes: [] });
    expect(asking.steps[0]!.stopped).toBeUndefined();
  });
});

describe('an abandoned run', () => {
  it('the step it waited on reads "Abandoned during this step" with the time it ran, never "Needs you · waiting"', () => {
    // a halted step (its halt answered by Abandon) and a gate still marked waiting in an older record
    const steps = [row('ship.start', 'done', { startedAt: T(0), endedAt: T(0) }), row('ship.spec', 'blocked', { waiting: true, startedAt: T(1), endedAt: T(5) }), row('ship.approve-spec', 'start', { waiting: true, startedAt: T(6) })];
    const run = settle({ state: 'abandoned' as const, steps, lanes: [], endedAt: T(20) });
    for (const r of run.steps.slice(1)) {
      expect(r.waiting).toBeUndefined();
      expect(r.abandoned).toBe(true);
    }
    expect(run.steps[1]!.endedAt).toBe(T(5));
    expect(run.steps[2]!.endedAt).toBe(T(20));
    const m = blockStates(doc, 'ship', { steps: run.steps, items: [] });
    expect(m.get('spec')!.state).toBe('abandoned');
    expect(m.get('approve-spec')!.state).toBe('abandoned');
    expect(BLOCK_STATE.abandoned.word).toBe('Abandoned during this step');
    expect(blockTime(m.get('spec')!, Date.parse(T(50)))).toBe('ran 4 min');
    expect(summaryParts(ship, m, run).map((p) => p.state)).not.toContain('needs-you');
  });
  it('a failed run waits on nobody either; a stopped one can go on, so its wait stays', () => {
    const waiting = [row('ship.spec', 'blocked', { waiting: true, startedAt: T(1), endedAt: T(5) })];
    const failed = settle({ state: 'failed' as const, steps: waiting, lanes: [] });
    expect(failed.steps[0]).toMatchObject({ status: 'blocked' });
    expect(failed.steps[0]!.waiting).toBeUndefined();
    expect(failed.steps[0]!.abandoned).toBeUndefined();
    expect(settle({ state: 'stopped' as const, steps: waiting, lanes: [] }).steps[0]!.waiting).toBe(true);
  });
});

describe('askTime: a step whose agent asked you something waits on you', () => {
  const now = Date.parse('2026-12-01T08:00:00Z');
  const q = { id: 'q', rid: 'r', kind: 'question' as const, lane: 'a-1', since: '2026-12-01T07:53:00Z', answers: [], show: [] };
  it('counts from the open question, not from when the step started', () => {
    expect(askTime({ items: [q] as never }, [{ id: 'a-1', state: 'running' }], now)).toBe('needs you · waiting 7 min');
  });
  it('an answered question, or one from another step, says nothing', () => {
    expect(askTime({ items: [{ ...q, answered: { answer: 'reply', label: 'Send', at: '', by: 'you' } }] as never }, [{ id: 'a-1', state: 'running' }], now)).toBeUndefined();
    expect(askTime({ items: [q] as never }, [{ id: 'a-2', state: 'running' }], now)).toBeUndefined();
  });
  it('an agent waiting without a card counts from when it last spoke', () => {
    expect(askTime({ items: [] }, [{ id: 'a-1', state: 'waiting', seenAt: '2026-12-01T07:58:00Z' }], now)).toBe('needs you · waiting 2 min');
  });
  it('once you answered, a lagging waiting mark says "reply sent", not "needs you"', () => {
    const done = { ...q, answered: { answer: 'go', label: 'Send', at: '', by: 'you' as const } };
    expect(askTime({ items: [done] as never }, [{ id: 'a-1', state: 'waiting', seenAt: '2026-12-01T07:53:00Z' }], now)).toBe('reply sent');
  });
  it('one agent asks while another works: both are said', () => {
    expect(askTime({ items: [q] as never }, [{ id: 'a-1', state: 'waiting' }, { id: 'a-2', state: 'running' }], now)).toBe('needs you · waiting 7 min · 1 live');
  });
  it('"reply sent" counts the agents still at work, and needs a real answer', () => {
    const done = { ...q, answered: { answer: 'go', label: 'Send', at: '', by: 'you' as const } };
    expect(askTime({ items: [done] as never }, [{ id: 'a-1', state: 'waiting' }, { id: 'a-2', state: 'running' }], now)).toBe('reply sent · 1 live');
    // An expired question was never answered: no "reply sent".
    expect(askTime({ items: [{ ...q, expired: true }] as never }, [{ id: 'a-1', state: 'waiting' }], now)).toBeUndefined();
  });
  it('a run that ended waits on nobody', () => {
    expect(askTime({ items: [q] as never, state: 'abandoned' as never }, [{ id: 'a-1', state: 'waiting' }], now)).toBeUndefined();
    expect(askTime({ items: [q] as never, state: 'needs-you' }, [{ id: 'a-1', state: 'waiting' }], now)).toBe('needs you · waiting 7 min');
  });
  it("a nested workflow's agents belong to the block that runs it", () => {
    const lane = (id: string, key: string) => ({ id, key, agent: id, state: 'waiting' as const }) as never;
    const nested = ship.steps.find((s) => s.kind === 'workflow')!;
    const sub = (nested as { workflow: string }).workflow;
    const run = { lanes: [lane('x', `${sub}.implement`), lane('y', 'ship.spec')] };
    expect(blockLanes(doc, ship, nested.id, run).map((l) => l.id)).toEqual(['x']);
    expect(askTime({ items: [] }, blockLanes(doc, ship, nested.id, run), now)).toBe('needs you');
  });
});
