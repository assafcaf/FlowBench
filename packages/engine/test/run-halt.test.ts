/**
 * FLOW-130 (ADR-0051 amendment 2): the end's reading of the run's checkout (a run-level `work`
 * effect) that fails halts the run itself, once, with its one way on. It never reads as "finished"
 * with no sign of the failure. FLOW-126's verdict asked for this half; FLOW-132's `StoreDamaged`
 * thrown at the end's reading is the live case.
 */
import type { EffectInput, EffectResult, EngineEvent, EngineEventBody } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { CheckoutOffBranch, EngineFault, decide, fold, runHaltActions, runStatus } from '../src/index.js';
import { MemLog, PIN, plainResult, present, runWith } from './support.js';
import { agent, planOf } from './plans.js';

const RUN = PIN.place.branch;
const PLAN = planOf([agent('a')], [['a']]);
const DAMAGED = "The engine's copy of repo is damaged: the branch flowbench/run points at ccccccc, which cannot be read. FlowBench does not repair it. Retry checks it again.";

/** A run of one agent step whose end's reading answers as `read` says, one reading at a time. */
async function ending(read: (n: number, i: EffectInput) => EffectResult | Error) {
  const seen: EffectInput[] = [];
  let reads = 0;
  const log = new MemLog();
  const run = runWith('r1', {
    log,
    workers: {
      perform: (i: EffectInput): Promise<EffectResult> => {
        seen.push(i);
        // the step writes its output, so the run reaches its end
        if (i.kind === 'turn') return Promise.resolve({ kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': '1' } });
        if (i.kind !== 'work' || i.rebranch !== undefined) return Promise.resolve(i.kind === 'work' ? { kind: 'work', dirty: 0 } : plainResult(i));
        const r = read(++reads, i);
        return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
      },
    },
  });
  await run.open();
  await run.start({ plan: PLAN, ...PIN, workflow: 'main' });
  await run.settled();
  const evs = () => log.of('r1');
  return { run, log, seen, evs, reads: () => reads, of: (t: EngineEvent['type']) => evs().filter((e) => e.type === t) };
}

const failing = (n: number): EffectResult | Error => (n === 1 ? new Error(DAMAGED) : { kind: 'work', branch: RUN, commits: 1, dirty: 0 });
/** A log line: the body at `seq`. */
const line = (body: EngineEventBody, seq: number): EngineEvent => ({ ...body, seq, at: '2026-01-01T00:10:00.000Z' });
const notices = (evs: readonly EngineEvent[]) => evs.flatMap((e) => (e.type === 'RunEnded' ? [e.notice] : []));

describe('a failing end reading halts the run (FLOW-130)', () => {
  it('halts the run once, in the worker\'s words, as halted with nothing at work; a second pump adds nothing', async () => {
    const d = await ending(failing);
    const halts = d.of('RunHalted');
    expect(halts).toHaveLength(1);
    const fx = present(d.of('EffectFailed')[0], 'the failed reading');
    expect(halts[0]).toMatchObject({ effect: fx.type === 'EffectFailed' ? fx.id : '', kind: 'worker' });
    const h = present(d.run.state.runHalt, 'the run halt');
    expect(h.why).toBe(`Every step is through, but the engine could not read what the run left in its checkout, so the run has not ended: ${DAMAGED} Retry reads it again; Abandon ends the run.`);
    expect(h.id).toBe(`halt${String(halts[0]?.seq)}`);
    expect(d.run.state.ended).toBeUndefined();
    expect(d.of('RunEnded')).toHaveLength(0);
    expect(runStatus(d.run.state)).toBe('halted');
    // FLOW-128's rule: a halted run has nothing at work
    expect(d.run.working()).toBe(0);
    expect(runHaltActions(d.run.state)).toEqual([{ action: 'retry', note: 'none' }]);
    expect(decide(d.run.state)).toEqual([]);
    const seq = d.run.state.seq;
    await d.run.pump();
    await d.run.settled();
    expect(d.run.state.seq).toBe(seq);
    expect(d.reads()).toBe(1);
  });

  it('Retry reads the checkout again; read, the run ends with its branch line; the key answers once', async () => {
    const d = await ending(failing);
    const h = present(d.run.state.runHalt, 'the run halt');
    await d.run.resumeHalt({ halt: h.id, action: 'retry', by: 'dana', key: 'k1' });
    await d.run.settled();
    expect(d.reads()).toBe(2);
    expect(d.of('RunHaltResumed')).toEqual([expect.objectContaining({ halt: h.id, action: 'retry', by: 'dana', key: 'k1' })]);
    expect(d.run.state.runHalt).toBeUndefined();
    expect(d.run.state.ended).toMatchObject({ result: 'success', notice: `End: the run is finished (success). Its work is on the branch ${RUN} (1 commit).` });
    // the effect it halted on is sent on, a fold fact, never halted on again
    const fx = present(d.of('EffectFailed')[0], 'the failed reading');
    expect(d.run.state.effects.get(fx.type === 'EffectFailed' ? fx.id : '')?.retried).toBe(true);
    // a repeat of the command writes nothing (the run has ended, the key is known)
    const seq = d.run.state.seq;
    await d.run.resumeHalt({ halt: h.id, action: 'retry', key: 'k1' });
    expect(d.run.state.seq).toBe(seq);
    await expect(d.run.resumeHalt({ halt: h.id, action: 'retry', key: 'k2' })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('a reading that fails again after Retry halts the run again, once for that effect', async () => {
    const d = await ending((n) => (n < 3 ? new Error(`no read ${String(n)}`) : { kind: 'work', dirty: 0 }));
    const first = present(d.run.state.runHalt, 'the first halt');
    await d.run.resumeHalt({ halt: first.id, action: 'retry' });
    await d.run.settled();
    const second = present(d.run.state.runHalt, 'the second halt');
    expect(second.id).not.toBe(first.id);
    expect(second.why).toContain('no read 2.');
    expect(d.of('RunHalted').map((e) => (e.type === 'RunHalted' ? e.effect : ''))).toHaveLength(2);
    await d.run.resumeHalt({ halt: second.id, action: 'retry' });
    await d.run.settled();
    expect(d.run.state.ended?.result).toBe('success');
  });

  it('refuses a halt id the run does not wait on, a note, and a way the halt does not allow, writing nothing', async () => {
    const d = await ending(failing);
    const h = present(d.run.state.runHalt, 'the run halt');
    const seq = d.run.state.seq;
    await expect(d.run.resumeHalt({ halt: 'halt999', action: 'retry' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(d.run.resumeHalt({ halt: h.id, action: 'retry', note: 'try harder' })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('No agent works next') as string });
    await expect(d.run.resumeHalt({ halt: h.id, action: 'rebranch' })).rejects.toMatchObject({ code: 'invalid', message: 'This halt goes on by retry, not rebranch.' });
    await expect(d.run.resumeHalt({ halt: h.id, action: 'continue', note: 'go on' })).rejects.toMatchObject({ code: 'invalid' });
    expect(d.run.state.seq).toBe(seq);
  });

  it('a reading that found the checkout on another branch offers only to put it back, through a worker, then reads again', async () => {
    const off = { expected: RUN, on: 'tests/x', commits: 1 };
    const d = await ending((n) => (n === 1 ? new CheckoutOffBranch(off) : { kind: 'work', branch: RUN, commits: 0, dirty: 0 }));
    const h = present(d.run.state.runHalt, 'the run halt');
    expect(h).toMatchObject({ kind: 'worker', offBranch: off });
    expect(d.of('RunHalted')[0]).toMatchObject({ offBranch: off });
    expect(h.why).toContain(`The run checkout is on tests/x, not on the run branch ${RUN}.`);
    expect(runHaltActions(d.run.state)).toEqual([{ action: 'rebranch', note: 'none' }]);
    await expect(d.run.resumeHalt({ halt: h.id, action: 'retry' })).rejects.toMatchObject({ code: 'invalid', message: 'This halt goes on by rebranch, not retry.' });
    await d.run.resumeHalt({ halt: h.id, action: 'rebranch' });
    await d.run.settled();
    expect(d.seen.filter((i) => i.kind === 'work')).toEqual([{ kind: 'work' }, { kind: 'work', rebranch: { branch: RUN } }, { kind: 'work' }]);
    expect(d.run.state.ended?.notice).toContain(`Nothing was committed on the branch ${RUN}.`);
  });

  it('Abandon from a run halt ends it abandoned with the person\'s why, and never "finished"', async () => {
    const d = await ending(failing);
    await d.run.abandon({ why: 'The clone is gone for good.', by: 'dana' });
    expect(d.run.state.ended).toMatchObject({ result: 'abandoned', why: 'The clone is gone for good.', by: 'dana' });
    expect(runStatus(d.run.state)).toBe('ended');
    expect(runHaltActions(d.run.state)).toEqual([]);
    expect(notices(d.evs())).toEqual(['The run was given up: The clone is gone for good.']);
    expect(d.evs().some((e) => e.type === 'RunEnded' && e.notice.includes('The run is finished.'))).toBe(false);
    // the halt is answered by the run's end: nothing goes on from it
    const h = present(d.run.state.runHalt, 'the answered halt');
    await expect(d.run.resumeHalt({ halt: h.id, action: 'retry' })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('Stop and Resume leave the halt as it is: the failed reading is not asked again until the person answers', async () => {
    const d = await ending(failing);
    const h = present(d.run.state.runHalt, 'the run halt');
    await d.run.stop();
    expect(runStatus(d.run.state)).toBe('stopped');
    await d.run.resume();
    await d.run.settled();
    expect(d.reads()).toBe(1);
    expect(d.of('EffectRequested').filter((e) => e.type === 'EffectRequested' && e.input.kind === 'work')).toHaveLength(1);
    expect(d.run.state.runHalt).toEqual(h);
    expect(runStatus(d.run.state)).toBe('halted');
    expect(d.run.working()).toBe(0);
    // a crash and a reopen leave it as it is too
    d.run.close();
    const again = runWith('r1', { log: d.log, workers: { perform: () => Promise.reject(new Error('nothing is asked')) } });
    await again.open();
    await again.settled();
    expect(again.state.runHalt).toEqual(h);
    expect(again.state.seq).toBe(d.run.state.seq);
  });

  it('a log an older engine wrote (the failed reading, then "The run is finished.") folds as it did', async () => {
    const d = await ending(failing);
    const upTo = d.evs().findIndex((e) => e.type === 'RunHalted');
    const old: EngineEvent[] = [...d.evs().slice(0, upTo), line({ type: 'RunEnded', result: 'success', notice: 'End: the run is finished (success).' }, upTo + 1)];
    const s = fold(old);
    expect(s.ended?.notice).toBe('End: the run is finished (success).');
    expect(s.runHalt).toBeUndefined();
    expect(runStatus(s)).toBe('ended');
    expect(decide(s)).toEqual([]);
  });

  it('the fold refuses a run halt it cannot place', async () => {
    const d = await ending(failing);
    const evs = d.evs();
    const h = present(d.run.state.runHalt, 'the run halt');
    const fx = present(d.of('EffectFailed')[0], 'the failed reading');
    const fxId = fx.type === 'EffectFailed' ? fx.id : '';
    const next = (body: EngineEventBody, at = evs.length) => [...evs.slice(0, at), line(body, at + 1)];
    const before = evs.findIndex((e) => e.type === 'RunHalted');
    // a second halt on the same effect, a halt on an effect that did not fail or is a step's
    expect(() => fold(next({ type: 'RunHalted', effect: fxId, kind: 'worker', why: 'again' }))).toThrow(EngineFault);
    const turn = present(d.of('EffectRequested').find((e) => e.type === 'EffectRequested' && e.inst !== undefined), 'a step\'s effect');
    expect(() => fold(next({ type: 'RunHalted', effect: turn.type === 'EffectRequested' ? turn.id : '', kind: 'worker', why: 'x' }, before))).toThrow(EngineFault);
    expect(() => fold(next({ type: 'RunHalted', effect: 'fx999', kind: 'worker', why: 'x' }, before))).toThrow(EngineFault);
    // resumed by an id it does not wait on, or by a way it does not allow
    expect(() => fold(next({ type: 'RunHaltResumed', halt: 'halt1', action: 'retry' }))).toThrow(EngineFault);
    expect(() => fold(next({ type: 'RunHaltResumed', halt: h.id, action: 'continue' }))).toThrow(EngineFault);
    expect(() => fold(next({ type: 'RunHaltResumed', halt: h.id, action: 'retry' }, before))).toThrow(EngineFault);
    // an ended run is never halted
    const ended = [...evs, line({ type: 'RunEnded', result: 'abandoned', notice: 'x' }, evs.length + 1)];
    expect(() => fold([...ended, line({ type: 'RunHalted', effect: fxId, kind: 'worker', why: 'x' }, evs.length + 2)])).toThrow(EngineFault);
  });
});
