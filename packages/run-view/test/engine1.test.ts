/** What engine/1 added: abandon, cancel, carry, messages, restart and continue, and where the page's commands go (RV5, RV18, RV27–RV31). */
import { describe, expect, it } from 'vitest';
import type { EffectInput, PlanGate, PlanRoute, RunPlanContract } from '@flowbench/contracts';
import type { NeedsItem, RunView } from '@flowbench/schema/runs';
import { CheckoutOffBranch } from '@flowbench/engine';
import type { RunFold } from '../src/index.js';
import { agent, askingAgent, askOnce, drive, foldAll, logOf, planOf, present, started, type Answer, type Driven } from './support.js';

const go: PlanRoute = { go: { skip: [] } };
const gate: PlanGate = { id: 'ok', key: 'main.ok', name: 'Review', kind: 'gate', question: 'Ship it?', answers: ['approve', 'stop'], commentOn: [], show: [], routes: { approve: go, stop: { halt: true } } };
const reviewPlan: RunPlanContract = planOf([agent('design'), gate, agent('build')], [['design'], ['ok'], ['build']]);

const fold = (d: Driven, viewer?: string): RunFold => foldAll(d.log, viewer !== undefined ? { viewer } : {});
const run = (d: Driven, viewer?: string): RunView => fold(d, viewer).view().run;
const row = (v: RunView, key: string) => present(v.steps.find((s) => s.key === key), `the row ${key}`);
const open = (v: RunView, kind: NeedsItem['kind']): NeedsItem => present(v.items.find((i) => i.kind === kind && !i.answered && !i.expired), `an open ${kind}`);

/** A turn that waits on the person's leave; `reached` hears when it asks. */
function waitsForLeave(insts: string[], reached?: () => void): Answer {
  return async (i, ctx) => {
    if (i.kind !== 'turn' || !insts.includes(i.inst)) return undefined;
    ctx.onMessage(() => true);
    const asked = ctx.permission({ title: 'Bash: npm test', options: [{ id: 'allow', label: 'Allow' }] });
    reached?.();
    await asked;
    return undefined;
  };
}

describe('RV27 a run given up is abandoned', () => {
  it('RV27: the abandon command ends it abandoned, with its why as the note; what waited is answered by giving up', async () => {
    const d = await drive(reviewPlan);
    await d.run.abandon({ why: 'Not needed any more', by: 'ana' });
    const v = run(d, 'ana');
    expect(v).toMatchObject({ state: 'abandoned', note: 'Not needed any more', open: 0 });
    expect(v.endedAt).toBe(d.log.at(-1)?.at);
    expect(v.current).toBeUndefined();
    expect(v.items[0]?.answered).toMatchObject({ answer: 'abandon', label: 'Abandon', comment: 'Not needed any more', by: 'you' });
    expect(run(d, 'bo').items[0]?.answered?.by).toBe('elsewhere');
  });

  it('RV27: once given up, no step waits on the person any more (a gate asking, a halted step)', async () => {
    const asking = await drive(reviewPlan);
    expect(row(run(asking), 'main.ok').waiting).toBe(true);
    await asking.run.abandon({ why: 'Not needed any more', by: 'ana' });
    expect(run(asking).steps.filter((s) => s.waiting)).toEqual([]);

    const halted = await drive(reviewPlan);
    await halted.run.answer({ item: open(run(halted), 'gate').id, answer: 'stop' });
    await halted.settle();
    const before = run(halted);
    expect(row(before, 'main.ok')).toMatchObject({ status: 'blocked', waiting: true });
    await halted.run.abandon({ why: 'Wrong plan' });
    expect(row(run(halted), 'main.ok')).toMatchObject({ status: 'blocked' });
    expect(row(run(halted), 'main.ok').waiting).toBeUndefined();
  });
});

describe('RV28 an item join: first no longer needs is cancelled', () => {
  it('RV28: the cancelled item reads skip, with the why on its milestone', async () => {
    const p = planOf([agent('write', { items: { list: '.work/runs/{run}/topics.md', max: 2, first: true } })], [['write']]);
    const d = await drive(p, { answer: waitsForLeave(['main:write#2']) });
    const v = fold(d).view();
    expect(row(v.run, 'main.write.1').status).toBe('done');
    expect(row(v.run, 'main.write.2').status).toBe('skip');
    expect(row(v.run, 'main.write.2').endedAt).toBeDefined();
    const line = present(v.lines.find((l) => l.verb === 'step' && l.key === 'main.write.2' && l.fields?.[0] === 'skip'), 'the cancel line');
    expect(line.fields?.[1]).toBeTruthy();
  });
});

describe('RV29 a run that continues another carries its finished steps', () => {
  it('RV29: restartOf and continues are on the summary; a carried step is done, with a milestone naming the earlier run', async () => {
    const commit = 'c'.repeat(40);
    const d = await drive(planOf([agent('design'), agent('build')], [['design'], ['build']]), { start: { continues: { run: 'r0', commit, carry: ['main:design'] } } });
    const v = fold(d).view();
    expect(v.run.continues).toBe('r0');
    expect(row(v.run, 'main.design').status).toBe('done');
    expect(v.run.lanes.map((l) => l.key)).toEqual(['main.build']);
    expect(v.lines.find((l) => l.key === 'main.design')?.fields).toEqual(['done', 'carried from run r0 at ccccccc']);
    const again = await drive(planOf([agent('design')], [['design']]), { start: { restartOf: 'r0' } });
    expect(run(again).restartOf).toBe('r0');
    expect(run(again).continues).toBeUndefined();
  });

  it('RV29b: a run that is one of a set of trials names it on its summary (ADR-0069); one that is not names none', async () => {
    const trial = { set: 'set-abc', index: 2, of: 5 };
    expect(run(await drive(planOf([agent('design')], [['design']]), { start: { trial } })).trial).toEqual(trial);
    expect(run(await drive(planOf([agent('design')], [['design']]))).trial).toBeUndefined();
  });
});

describe('RV30 a message between agents is a notice in the receiver lane', () => {
  const plan = (stages: string[][]): RunPlanContract => planOf([agent('a', { sends: [{ to: 'b', file: '.work/runs/{run}/note.md' }] }), agent('b')], stages);

  it('RV30: delivered to a working receiver', async () => {
    let reached = (): void => undefined;
    const ready = new Promise<void>((r) => (reached = r));
    const inB = waitsForLeave(['main:b'], () => {
      reached();
    });
    const d = await drive(plan([['a', 'b']]), {
      answer: async (i, ctx, files) => {
        if (i.kind === 'turn' && i.inst === 'main:a') await ready;
        return inB(i, ctx, files);
      },
    });
    const v = fold(d).view();
    const b = present(v.run.lanes.find((l) => l.key === 'main.b'), 'the lane of b');
    expect(v.lines.find((l) => l.text.startsWith('A message from A arrived'))).toMatchObject({ kind: 'notice', lane: b.id });
  });

  it('RV30: dropped when the receiver is not working, saying why', async () => {
    const d = await drive(plan([['a'], ['b']]));
    const line = present(fold(d).view().lines.find((l) => l.text.startsWith('A message from A did not arrive')), 'the dropped line');
    expect(line.kind).toBe('notice');
    expect(line.lane).toBeUndefined();
  });
});

describe('RV18 a restart after a crash says so', () => {
  it('RV18: a Resumed after a crash is its own notice', () => {
    const v = foldAll(logOf([started(reviewPlan), { type: 'Resumed', crash: true }])).view();
    expect(v.lines.at(-1)?.text).toBe('The engine restarted; the run goes on.');
  });
});

describe('RV31 where the page commands go', () => {
  it('RV31: a gate answer and a permission answer are answer commands, only with an answer they offer', async () => {
    const d = await drive(reviewPlan);
    const f = fold(d);
    const g = open(f.view().run, 'gate');
    expect(f.commandFor(g.id, 'approve', 'Fine')).toEqual({ type: 'answer', body: { item: g.id, answer: 'approve', comment: 'Fine' } });
    expect(f.commandFor(g.id, 'approve')).toEqual({ type: 'answer', body: { item: g.id, answer: 'approve' } });
    expect(f.commandFor(g.id, 'maybe')).toBeUndefined();
    expect(f.commandFor('ask999', 'approve')).toBeUndefined();
    const p = await drive(planOf([agent('design')], [['design']]), { answer: waitsForLeave(['main:design']) });
    const pf = fold(p);
    const it = open(pf.view().run, 'permission');
    expect(pf.commandFor(it.id, 'allow')).toEqual({ type: 'answer', body: { item: it.id, answer: 'allow' } });
  });

  it('RV31: a question reply is an answer with the words as comment', async () => {
    const d = await drive(planOf([askingAgent('design')], [['design']]), { answer: askOnce() });
    const f = fold(d);
    const q = open(f.view().run, 'question');
    expect(f.commandFor(q.id, 'reply', 'Blue')).toEqual({ type: 'answer', body: { item: q.id, answer: 'reply', comment: 'Blue' } });
  });

  it('RV31: a halt goes on by resumeHalt with its own id, the comment as note; Abandon is abandon with the comment as why, and needs one', async () => {
    const d = await drive(reviewPlan);
    await d.run.answer({ item: open(run(d), 'gate').id, answer: 'stop' });
    await d.settle();
    const f = fold(d);
    const h = open(f.view().run, 'halt');
    expect(h.id).toMatch(/^halt\d+$/);
    expect(f.commandFor(h.id, 'retry')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'retry' } });
    expect(f.commandFor(h.id, 'retry', '  ')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'retry' } });
    // a gate halts the run by its own route: no agent works next, so its Retry takes no note and there is no Continue
    expect(h.answers.map((a) => [a.id, a.takesNote, a.needsComment])).toEqual([
      ['retry', undefined, undefined],
      ['abandon', undefined, true],
    ]);
    expect(f.commandFor(h.id, 'continue', 'x')).toBeUndefined();
    expect(f.commandFor(h.id, 'abandon', 'Wrong idea')).toEqual({ type: 'abandon', body: { why: 'Wrong idea' } });
    expect(f.commandFor(h.id, 'abandon', '  ')).toBeUndefined();
    expect(f.commandFor(h.id, 'abandon')).toBeUndefined();
    expect(f.commandFor(h.id, 'other')).toBeUndefined();
  });

  it("RV31: run files a turn committed to the run's branch halt with one way on, Remove them from the branch and continue, as the person; the milestone names the removal (ADR-0049 amendment 2)", async () => {
    const tracked = { branch: 'flowbench/r1', commit: 'a'.repeat(40), paths: ['.work/engine/fb.sh'] };
    const d = await drive(planOf([agent('a')], [['a']]), {
      answer: (i, _ctx, files) => {
        if (i.kind === 'work' && i.untrack) return { kind: 'work', dirty: 0, commit: 'd'.repeat(40) };
        if (i.kind !== 'turn') return undefined;
        for (const o of i.outputs) files.set(o, 1);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's-a', hashes: Object.fromEntries(i.outputs.map((o) => [o, '1'])), tracked };
      },
    });
    const f = fold(d);
    const h = open(f.view().run, 'halt');
    expect(h.answers.map((a) => [a.id, a.label])).toEqual([
      ['untrack', 'Remove them from the branch and continue'],
      ['abandon', 'Abandon…'],
    ]);
    expect(h.answers[0]?.consequence).toContain('flowbench/r1');
    const dana = { name: 'Dana Q', email: 'dana@example.com' };
    expect(f.commandFor(h.id, 'untrack', undefined, dana)).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'untrack', author: dana } });
    expect(f.commandFor(h.id, 'untrack')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'untrack' } });
    expect(f.commandFor(h.id, 'retry')).toBeUndefined();
    await d.run.resumeHalt({ halt: h.id, action: 'untrack', author: dana, by: 'ana' });
    await d.settle();
    const v = fold(d, 'ana').view();
    expect(v.run.items.find((i) => i.id === h.id)?.answered).toMatchObject({ answer: 'untrack', label: 'Remove them from the branch and continue', by: 'you' });
    expect(v.lines.some((l) => l.fields?.includes("Removed FlowBench's run files from the branch in ddddddd"))).toBe(true);
    // a halt with no run files offers no removal
    const g = await drive(reviewPlan);
    await g.run.answer({ item: open(run(g), 'gate').id, answer: 'stop' });
    await g.settle();
    expect(fold(g).commandFor(open(run(g), 'halt').id, 'untrack')).toBeUndefined();
  });

  it("RV31: a checkout left off the run branch halts with one way on, Put the checkout back on the run branch and run <step> again, with no note (ADR-0049 amendment 3)", async () => {
    let turns = 0;
    const d = await drive(planOf([agent('a')], [['a']]), {
      answer: (i, _ctx, files) => {
        if (i.kind === 'work' && i.rebranch) return { kind: 'work', dirty: 0 };
        if (i.kind !== 'turn') return undefined;
        turns++;
        for (const o of i.outputs) files.set(o, 1);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((o) => [o, '1'])), ...(turns === 1 ? { head: { commit: 'c'.repeat(40), branch: 'tests/x' } } : {}) };
      },
    });
    const f = fold(d);
    const h = open(f.view().run, 'halt');
    expect(h.answers.map((a) => [a.id, a.label])).toEqual([
      ['rebranch', 'Put the checkout back on the run branch and run A again'],
      ['abandon', 'Abandon…'],
    ]);
    expect(h.answers[0]?.consequence).toBe('Switches the checkout back to flowbench/r1 (never forced; tests/x is left as it is), then runs A again from the start');
    expect(h.answers[0]?.takesNote).toBeUndefined();
    expect(f.commandFor(h.id, 'rebranch')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'rebranch' } });
    expect(f.commandFor(h.id, 'rebranch', 'ignored')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'rebranch' } });
    expect(f.commandFor(h.id, 'retry')).toBeUndefined();
    // the run checkout is not a step's own worktree: no new one instead (ADR-0049 amendment 4)
    expect(f.commandFor(h.id, 'newWorktree')).toBeUndefined();
    await d.run.resumeHalt({ halt: h.id, action: 'rebranch', by: 'ana' });
    await d.settle();
    const v = fold(d, 'ana').view();
    expect(v.run.items.find((i) => i.id === h.id)?.answered).toMatchObject({ answer: 'rebranch', label: 'Put the checkout back on the run branch and run A again', by: 'you' });
    expect(turns).toBe(2);
    // a halt that is not about the checkout offers no switch back
    const g = await drive(reviewPlan);
    await g.run.answer({ item: open(run(g), 'gate').id, answer: 'stop' });
    await g.settle();
    expect(fold(g).commandFor(open(run(g), 'halt').id, 'rebranch')).toBeUndefined();
  });

  /** A run whose step a, in its own worktree, left that worktree on tests/w in its first turn. */
  const switchedWorktree = () => {
    const turns: Array<Extract<EffectInput, { kind: 'turn' }>> = [];
    return {
      turns,
      d: drive(planOf([agent('a', { worktree: true })], [['a']]), {
        answer: (i, _ctx, files) => {
          if (i.kind === 'work' && i.rebranch) return { kind: 'work', dirty: 0 };
          if (i.kind !== 'turn') return undefined;
          turns.push(i);
          for (const o of i.outputs) files.set(o, 1);
          return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((o) => [o, '1'])), ...(turns.length === 1 ? { worktree: { head: { commit: 'c'.repeat(40), branch: 'tests/w' } } } : {}) };
        },
      }),
    };
  };

  it('RV31: a step whose own worktree was left off its branch: Put the worktree back on its branch and run <step> again, Start <step> again in a new worktree, and Abandon… (FLOW-133, FLOW-136)', async () => {
    const { d: driving, turns } = switchedWorktree();
    const d = await driving;
    const f = fold(d);
    const h = open(f.view().run, 'halt');
    expect(h.answers.map((a) => [a.id, a.label])).toEqual([
      ['rebranch', 'Put the worktree back on its branch and run A again'],
      ['newWorktree', 'Start A again in a new worktree'],
      ['abandon', 'Abandon…'],
    ]);
    expect(h.answers[0]?.consequence).toMatch(/^Switches A's worktree back to \S+ \(never forced; tests\/w is left as it is\), then runs A again from the start$/u);
    await d.run.resumeHalt({ halt: h.id, action: 'rebranch', by: 'ana' });
    await d.settle();
    expect(turns).toHaveLength(2);
  });

  it('RV31: Start <step> again in a new worktree says what it leaves and takes an optional note; it is sent as resumeHalt newWorktree (ADR-0049 amendment 4, FLOW-136)', async () => {
    const { d: driving, turns } = switchedWorktree();
    const d = await driving;
    const f = fold(d);
    const h = open(f.view().run, 'halt');
    const way = present(h.answers.find((a) => a.id === 'newWorktree'), 'the new worktree way on');
    expect(way.consequence).toBe("Leaves try 1's worktree as it is (on tests/w, with any uncommitted changes, never merged into the run), then runs A again from the start in a new worktree from the run branch");
    expect(way.takesNote).toBe(true);
    expect(way.needsComment).toBeUndefined();
    expect(f.commandFor(h.id, 'newWorktree')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'newWorktree' } });
    expect(f.commandFor(h.id, 'newWorktree', '  ')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'newWorktree' } });
    expect(f.commandFor(h.id, 'newWorktree', 'Stay on your branch.')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'newWorktree', note: 'Stay on your branch.' } });
    // put back stays note-less
    expect(f.commandFor(h.id, 'rebranch', 'Stay on your branch.')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'rebranch' } });
    await d.run.resumeHalt({ halt: h.id, action: 'newWorktree', note: 'Stay on your branch.', by: 'ana' });
    await d.settle();
    const v = fold(d, 'ana').view();
    expect(v.run.items.find((i) => i.id === h.id)?.answered).toMatchObject({ answer: 'newWorktree', label: 'Start A again in a new worktree', comment: 'Stay on your branch.', by: 'you' });
    expect(v.run.state).toBe('done');
    // a fresh turn from its brief, told the note
    expect(turns).toHaveLength(2);
    expect(turns[1]).not.toHaveProperty('session');
    expect(present(turns[1], 'try 2').prompt).toMatch(/Stay on your branch\.$/u);
  });

  it("RV21: the run's own halt (its end could not read the checkout) is a halt item with no step: Retry, or Put back when off the branch, and Abandon…; answered by its way on or by giving up (ADR-0051 amendment 2)", async () => {
    const reading = (fail: () => Error) => {
      let reads = 0;
      return drive(planOf([agent('a')], [['a']]), {
        answer: (i) => {
          if (i.kind !== 'work' || i.rebranch !== undefined) return undefined;
          if (++reads === 1) throw fail();
          return { kind: 'work', branch: 'flowbench/r1', commits: 1, dirty: 0 };
        },
      });
    };
    const d = await reading(() => new Error('The worker could not read the checkout.'));
    const f = fold(d);
    const v = f.view().run;
    const h = open(v, 'halt');
    expect(h).toMatchObject({ kind: 'halt', halt: 'worker', asks: 'the run', question: expect.stringContaining('The worker could not read the checkout.') as string });
    expect(h.key).toBeUndefined();
    expect(h.at).toBeUndefined();
    expect(h.step).toBeUndefined();
    expect(v).toMatchObject({ state: 'needs-you', open: 1, note: h.question });
    expect(h.answers.map((a) => [a.id, a.label, a.takesNote])).toEqual([
      ['retry', 'Retry', undefined],
      ['abandon', 'Abandon…', undefined],
    ]);
    expect(h.answers[0]?.consequence).toBe('Reads what the run left in its checkout again, then ends the run');
    expect(f.commandFor(h.id, 'retry', 'ignored')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'retry' } });
    expect(f.commandFor(h.id, 'rebranch')).toBeUndefined();
    expect(f.commandFor(h.id, 'abandon', 'Not now')).toEqual({ type: 'abandon', body: { why: 'Not now' } });
    await d.run.resumeHalt({ halt: h.id, action: 'retry', by: 'ana' });
    await d.settle();
    const after = fold(d, 'ana').view();
    expect(after.run.items.find((i) => i.id === h.id)?.answered).toMatchObject({ answer: 'retry', label: 'Retry', by: 'you' });
    expect(after.run).toMatchObject({ state: 'done', open: 0 });
    expect(after.lines.map((l) => l.text)).toContain('The run goes on: the engine reads its checkout again.');

    // off the branch: the one way on puts the checkout back first
    const off = await reading(() => new CheckoutOffBranch({ expected: 'flowbench/r1', on: 'tests/x' }));
    const g = fold(off);
    const oh = open(g.view().run, 'halt');
    expect(oh.answers.map((a) => [a.id, a.label])).toEqual([
      ['rebranch', 'Put the checkout back on the run branch and read it again'],
      ['abandon', 'Abandon…'],
    ]);
    expect(oh.answers[0]?.consequence).toBe('Switches the checkout back to flowbench/r1 (never forced; tests/x is left as it is), then reads what the run left and ends the run');
    expect(g.commandFor(oh.id, 'rebranch')).toEqual({ type: 'resumeHalt', body: { halt: oh.id, action: 'rebranch' } });
    expect(g.commandFor(oh.id, 'retry')).toBeUndefined();
    // on no branch at all, nothing else is named
    const detached = await reading(() => new CheckoutOffBranch({ expected: 'flowbench/r1' }));
    expect(open(run(detached), 'halt').answers[0]?.consequence).toBe('Switches the checkout back to flowbench/r1 (never forced), then reads what the run left and ends the run');
    // given up: the halt is answered by the Abandon, and the run never reads as finished
    await off.run.abandon({ why: 'Gone', by: 'ana' });
    const gone = fold(off, 'ana').view();
    expect(gone.run).toMatchObject({ state: 'abandoned', note: 'Gone', open: 0 });
    expect(gone.run.items.find((i) => i.id === oh.id)?.answered).toMatchObject({ answer: 'abandon', comment: 'Gone', by: 'you' });
    expect(gone.lines.some((l) => l.text.includes('finished'))).toBe(false);
  });

  it('RV31: a lane names its instance; working() lists the instances whose turn is in flight, in order', async () => {
    const d = await drive(planOf([agent('a'), agent('b')], [['a', 'b']]), {
      answer: waitsForLeave(['main:a', 'main:b']),
    });
    const f = fold(d);
    const lanes = f.view().run.lanes;
    expect(lanes.map((l) => f.instOfLane(l.id))).toEqual(['main:a', 'main:b']);
    expect(f.instOfLane('e-nowhere#1')).toBeUndefined();
    expect(f.working()).toEqual(['main:a', 'main:b']);
    await d.run.stop();
    expect(fold(d).working()).toEqual([]);
  });
});
