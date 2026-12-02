/**
 * Durability and exactly-once (guarantees 4 and 5): a crash at any event, or a failing log write,
 * loses nothing that happened and repeats no effect that finished. A crashed run that resumes must
 * reach the same outcome as the run without the crash, when the world answers the same way.
 */
import { describe, expect, it } from 'vitest';
import { checkRun, explain, outcomeOf, watchOf, type Effect, type EffectResult, type LogEvent, type Watch } from '@flowbench/testkit';
import { makeRun, missing, runOf } from '../sut.js';
import { first, hold, nth, type Held } from '../support/harness.js';
import { ofType, scenario, type Compiled } from '../support/plans.js';

/** A world that answers by what is asked, never by chance or order: the same run every time. */
function same(watch: Watch): (e: Effect) => EffectResult | undefined {
  return (e) => sameFor(watch, e);
}
function sameFor(watch: Watch, e: Effect): EffectResult | undefined {
  switch (e.kind) {
    case 'list':
      return { kind: 'list', lines: ['- one', '- two', '- three'] };
    case 'turn':
      // it writes its outputs and notes, never its question file: this agent never asks (E3)
      return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(e.outputs.map((p) => [p, watch.question(p) ? null : `h:${p}`])), tokens: { input: 10, output: 2 } };
    case 'snapshot':
      return { kind: 'snapshot', hashes: Object.fromEntries(e.paths.map((p) => [p, null])) };
    case 'check':
      return { kind: 'check', passed: true, output: 'ok' };
    case 'script':
      return { kind: 'script', passed: true, output: 'ok' };
    case 'integrate':
      return { kind: 'integrate', ok: true };
    case 'commit':
    case 'worktree':
    case 'files':
    case 'save':
    case 'gather':
    case 'work':
    case 'deliver':
      return undefined; // the fake world's fixed answer: in a calm world none of these fails or varies
  }
}

/**
 * Run to the end, approving every gate; crash when the log reaches `crashAt` events. With
 * `between`, the crash comes right after the world carried out an effect and before the engine
 * could record it: the side effect happened, the log does not know (design review F4).
 */
async function toEnd(c: Compiled, crashAt?: number, between = false): Promise<{ h: Held; crashed: boolean; retried: string[] }> {
  const h = await hold(runOf, c, { override: same(watchOf(c.plan)) });
  let crashed = false;
  const retried: string[] = [];
  for (let i = 0; i < 2000 && h.open().ended === undefined; i++) {
    if (crashAt !== undefined && !crashed && h.events().length >= crashAt) {
      crashed = true;
      if (between) h.world.step(([...p]) => p.sort((a, b) => a.id.localeCompare(b.id))[0]); // nothing waiting: a plain crash
      await h.crash(); // no settle first: an answer given just now is never recorded
      continue;
    }
    const o = h.open();
    if (o.items.length) {
      const q = nth(o.items, 0, 'one');
      await h.run.answer({ item: q.item, answer: q.kind === 'gate' ? 'approve' : 'Yes.' });
      await h.settle();
      continue;
    }
    // a turn or a script that had started when the engine went down halts (D6): the person decides, here Retry
    const halt = o.halted[0];
    if (halt !== undefined) {
      retried.push(halt);
      await h.run.retry({ inst: halt });
      await h.settle();
      continue;
    }
    if (!h.world.step(([...p]) => p.sort((a, b) => a.id.localeCompare(b.id))[0])) break;
    await h.settle();
  }
  return { h, crashed, retried };
}

const effectsDone = (events: readonly LogEvent[], kind: Effect['kind']): Effect[] => {
  const asked = new Map(ofType(events, 'EffectRequested').map((e) => [e.id, e.input]));
  return ofType(events, 'EffectDone').flatMap((e) => {
    const input = asked.get(e.id);
    return input?.kind === kind ? [input] : [];
  });
};

/**
 * Effect kinds a worker must make safe to do twice, each proven by a "twice" test in
 * tests/services/workers.
 */
const SAFE_TO_REPEAT = ['commit', 'worktree', 'snapshot', 'save', 'integrate', 'files', 'gather', 'list', 'work', 'check'];
/**
 * Real work that is done again only when the person says so (decision D6): a turn or a script that
 * had started when the engine went down halts its step, and only Retry runs it again.
 */
const REDONE_ONLY_ON_RETRY = ['turn', 'script'];
const kindOfJson = (k: string): string => {
  const v: unknown = JSON.parse(k);
  return typeof v === 'object' && v !== null && 'kind' in v && typeof v.kind === 'string' ? v.kind : 'unknown';
};

describe.skipIf(!makeRun)(`durability${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  for (const name of ['mini', 'copies', 'feature-lab-v8'] as const)
    it(`${name}: a crash at any event reaches the same outcome, with no finished effect done twice`, async () => {
      const c = scenario(name);
      const plain = await toEnd(c);
      expect(plain.h.open().ended, 'the plain run ends').toBe('success');
      const want = outcomeOf(plain.h.events());
      const n = plain.h.events().length;
      const step = Math.max(1, Math.floor(n / Number(process.env['FB_CRASH_POINTS'] ?? 25)));
      for (let at = 2; at < n; at += step) {
        const { h, crashed } = await toEnd(c, at);
        const where = `${name}, crash at event ${at}`;
        if (!crashed) continue; // the run ended before the log reached this point
        const r = checkRun({ events: h.events(), plan: c.plan, definition: c.file });
        expect(r.violations, `${where}:\n${explain(r.violations)}`).toEqual([]);
        expect(outcomeOf(h.events()), where).toEqual(want);
        // a merge or a save that finished is never done again after the crash
        for (const kind of ['integrate', 'save', 'gather'] as const) {
          const done = effectsDone(h.events(), kind).map((e) => JSON.stringify(e));
          expect(new Set(done).size, `${where}: ${kind} done twice`).toBe(done.length);
        }
      }
    });

  for (const name of ['mini', 'copies', 'feature-lab-v8'] as const)
    it(`${name}: a crash between an effect's work and its record reaches the same outcome; what is done again is only work the workers must make safe to repeat`, async () => {
      const c = scenario(name);
      const plain = await toEnd(c);
      const want = outcomeOf(plain.h.events());
      const n = plain.h.events().length;
      const step = Math.max(1, Math.floor(n / Number(process.env['FB_CRASH_POINTS'] ?? 25)));
      const again = new Map<string, number>();
      let halts = 0;
      for (let at = 2; at < n; at += step) {
        const { h, crashed, retried } = await toEnd(c, at, true);
        if (!crashed) continue;
        halts += retried.length;
        const where = `${name}, crash after the world's move at event ${String(at)}`;
        const r = checkRun({ events: h.events(), plan: c.plan, definition: c.file });
        expect(r.violations, `${where}:\n${explain(r.violations)}`).toEqual([]);
        expect(outcomeOf(h.events()), where).toEqual(want);
        const seen = new Map<string, number>();
        for (const { effect } of h.world.carriedOut) {
          const k = JSON.stringify(effect);
          seen.set(k, (seen.get(k) ?? 0) + 1);
        }
        for (const [k, times] of seen) {
          if (times < 2) continue;
          const kind = kindOfJson(k);
          again.set(kind, (again.get(kind) ?? 0) + 1);
          // work the engine may not redo on its own is redone only for a step the person retried
          if (REDONE_ONLY_ON_RETRY.includes(kind)) expect(retried.length, `${where}: a ${kind} was carried out twice with no Retry`).toBeGreaterThan(0);
        }
      }
      // at least once (spec §5: Resume or a crash gives up what was in flight): each kind done again
      // must be one the worker suites prove safe to repeat (workers/*.test.ts, "twice" tests)
      for (const kind of again.keys()) expect([...SAFE_TO_REPEAT, ...REDONE_ONLY_ON_RETRY], `${name}: ${kind} was carried out twice`).toContain(kind);
      // the sweep lands on started turns too: D6's halt-and-Retry path is exercised, not only passed by
      expect(halts, `${name}: no crash point left a started turn or script to halt`).toBeGreaterThan(0);
    });

  it('a crash while a person’s answer is being written keeps the answer, or none, never half', async () => {
    const c = scenario('mini');
    const h = await hold(runOf, c, { override: same(watchOf(c.plan)) });
    await h.work((x) => x.open().items.length > 0);
    const q = first(h.open().items, 'an open question');
    h.log.failAt = h.events().length + 1;
    await h.run.answer({ item: q.item, answer: 'approve' }).catch(() => undefined);
    delete h.log.failAt;
    await h.crash();
    const answered = h.events().filter((e) => e.type === 'Answered');
    // the write failed: the question is still open and can be answered again
    expect(answered).toHaveLength(0);
    expect(h.open().items.map((x) => x.item)).toContain(q.item);
    await h.run.answer({ item: q.item, answer: 'approve' });
    await h.settle();
    expect(h.events().filter((e) => e.type === 'Answered')).toHaveLength(1);
  });

  it('a Stop during work keeps finished work and redoes only what was interrupted (S05)', async () => {
    const c = scenario('copies');
    const h = await hold(runOf, c, { override: same(watchOf(c.plan)) });
    // let some work finish, then stop while more is in flight
    for (let i = 0; i < 12; i++) {
      h.world.step();
      await h.settle();
    }
    const doneBefore = new Set(h.events().filter((e) => e.type === 'InstanceDone').map((e) => e.inst));
    await h.run.stop();
    await h.settle();
    const n = h.events().length;
    // what was in flight answers late: nothing is recorded
    while (h.world.step()) await h.settle();
    expect(h.events().slice(n).filter((e) => e.type === 'EffectDone')).toEqual([]);
    await h.run.resume();
    await h.settle();
    for (let i = 0; i < 2000 && !h.open().ended; i++) {
      const o = h.open();
      if (o.items.length) await h.run.answer({ item: nth(o.items, 0, 'one').item, answer: nth(o.items, 0, 'one').kind === 'gate' ? 'approve' : 'Yes.' });
      else if (!h.world.step()) break;
      await h.settle();
    }
    expect(h.open().ended).toBe('success');
    const afterResume = h.events().slice(n);
    for (const inst of doneBefore) expect(afterResume.some((e) => e.type === 'InstanceReady' && e.inst === inst), `${inst} was done before Stop and ran again`).toBe(false);
    expect(checkRun({ events: h.events(), plan: c.plan, definition: c.file }).violations).toEqual([]);
  });
});
