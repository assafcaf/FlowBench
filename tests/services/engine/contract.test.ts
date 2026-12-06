/**
 * engine/1 commands, as docs/engine-spec.md §6 states them: when each is allowed, which events it
 * adds, and the code of each refusal. Black box: only commands in, events out.
 */
import { describe, expect, it } from 'vitest';
import { pinFor } from '@flowbench/testkit';
import { makeRun, missing, runOf } from '../sut.js';
import { first, hold, refusal, untilPerson } from '../support/harness.js';
import { holds, ofType, scenario } from '../support/plans.js';

const mini = scenario('mini');

describe.skipIf(!makeRun)(`engine/1 commands${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  const M = runOf;

  it('start: writes RunStarted first, with the plan, hash, version, inputs and params frozen in it', async () => {
    const h = await hold(M, mini);
    const first = ofType(h.events(), 'RunStarted')[0];
    expect(first).toMatchObject({ type: 'RunStarted', seq: 1, runId: 'r1', versionHash: 'hash-1', version: 1, workflow: mini.workflow, inputs: { request: 'Do the thing.' } });
    expect(JSON.stringify(first?.plan)).toBe(JSON.stringify(mini.plan));
  });

  it('start: the run keeps its own copy of the plan; changing the caller’s object later changes nothing', async () => {
    const plan = structuredClone(mini.plan);
    const h = await hold(M, mini, { plan });
    const wf = plan.workflows[mini.workflow];
    if (!wf) throw new Error('the plan has no root workflow');
    wf.steps['write'] = { kind: 'end', id: 'write', key: 'x', name: 'Hijacked', result: 'failure' };
    await h.work(untilPerson);
    expect(ofType(h.events(), 'EffectRequested').some((e) => e.input.kind === 'turn')).toBe(true);
  });

  it('start: refused when the run has started (conflict) or the workflow is not in the plan (invalid)', async () => {
    const h = await hold(M, mini);
    expect(await refusal(h.run.start({ plan: mini.plan, ...pinFor(mini.plan), versionHash: 'hash-1', workflow: mini.workflow }))).toBe('conflict');
    const fresh = await hold(M, mini, { start: false, runId: 'r2' });
    expect(await refusal(fresh.run.start({ plan: mini.plan, ...pinFor(mini.plan), versionHash: 'h', workflow: 'no-such-workflow' }))).toBe('invalid');
    expect(fresh.events()).toEqual([]);
  });

  it('answer: allowed once for an open item; a gate answer must be one of its answers; a comment where required', async () => {
    const h = await hold(M, mini);
    await h.work(untilPerson);
    const gate = first(h.open().items, 'an open question');
    expect(gate).toMatchObject({ kind: 'gate' });
    expect(await refusal(h.run.answer({ item: 'no-such-item', answer: 'approve' }))).toBe('not_found');
    expect(await refusal(h.run.answer({ item: gate.item, answer: 'perhaps' }))).toBe('invalid');
    const needsComment = gate.commentOn[0];
    if (needsComment) expect(await refusal(h.run.answer({ item: gate.item, answer: needsComment }))).toBe('invalid');
    const before = h.events().length;
    await h.run.answer({ item: gate.item, answer: 'approve', by: 'web' });
    await h.settle();
    expect(h.events()[before]).toMatchObject({ type: 'Answered', item: gate.item, answer: 'approve', by: 'web' });
    // the same answer again, from another client: refused, and nothing is written
    const n = h.events().length;
    expect(await refusal(h.run.answer({ item: gate.item, answer: 'approve', by: 'cli' }))).toBe('conflict');
    expect(h.events().length).toBe(n);
  });

  it('resumeHalt: only a halt something waits on, as that halt allows; it writes HaltResumed (ADR-0051)', async () => {
    const h = await hold(M, mini, { override: (e) => (e.kind === 'turn' ? { kind: 'turn', stopReason: 'refusal', last: '', hashes: {} } : undefined) });
    await h.work(untilPerson);
    const halt = first(h.open().halted, 'a halted step');
    expect(halt).toBeDefined();
    expect(await refusal(h.run.resumeHalt({ halt: 'halt999', action: 'retry' }))).toBe('not_found');
    expect(await refusal(h.resume(halt, undefined, 'continue'))).toBe('invalid');
    const id = first(h.open().halts, 'its halt').halt;
    await h.resume(halt, 'Try once more.');
    await h.settle();
    expect(ofType(h.events(), 'HaltResumed').at(-1)).toMatchObject({ halt: id, inst: halt, action: 'retry', note: 'Try once more.' });
    expect(await refusal(h.run.resumeHalt({ halt: id, action: 'retry' }))).toBe('not_found');
  });

  it('stop and resume: only when running, and only when stopped; nothing new starts while stopped', async () => {
    const h = await hold(M, mini);
    expect(await refusal(h.run.resume())).toBe('conflict');
    await h.run.stop();
    await h.settle();
    expect(ofType(h.events(), 'Stopped')).toHaveLength(1);
    const n = h.events().length;
    await h.work();
    expect(h.events().slice(n).filter((e) => e.type === 'EffectRequested' || e.type === 'EffectDone')).toEqual([]);
    await h.run.resume();
    await h.settle();
    expect(ofType(h.events(), 'Resumed')).toHaveLength(1);
    await h.work(untilPerson);
    expect(h.open().items.length + h.open().halted.length).toBeGreaterThan(0);
    holds(mini, h.events());
  });

  it('stop after the run ended is refused', async () => {
    const h = await hold(M, mini);
    for (let i = 0; i < 20 && !h.open().ended; i++) {
      await h.work(untilPerson);
      for (const q of h.open().items) await h.run.answer({ item: q.item, answer: q.kind === 'gate' ? 'approve' : 'Yes.' });
      await h.settle();
    }
    expect(h.open().ended).toBe('success');
    expect(await refusal(h.run.stop())).toBe('conflict');
  });

  it('every refusal is a coded error with plain words, and leaves the log as it was', async () => {
    const h = await hold(M, mini);
    const n = h.events().length;
    for (const p of [h.run.answer({ item: 'x', answer: 'y' }), h.run.resumeHalt({ halt: 'halt1', action: 'retry' }), h.run.resume()]) {
      try {
        await p;
        expect.unreachable('should be refused');
      } catch (e) {
        if (!(e instanceof Error) || !('code' in e)) throw new Error(`refused without a coded error: ${String(e)}`, { cause: e });
        expect(['conflict', 'not_found', 'refused', 'invalid', 'incompatible', 'unavailable']).toContain(e.code);
        expect(e.message).toMatch(/^[A-Z"“]/);
        expect(e.message).not.toMatch(/undefined|\[object|at .*\.ts:\d+/);
      }
    }
    expect(h.events().length).toBe(n);
  });

  it('a closed engine refuses every command (unavailable): another engine owns the run', async () => {
    const h = await hold(M, mini);
    h.run.close();
    expect(await refusal(h.run.stop())).toBe('unavailable');
  });
});
