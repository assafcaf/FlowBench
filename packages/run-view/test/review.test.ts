/** A look back at a run, from its engine log (docs/run-view-spec.md §Review, RR1–RR12). */
import { describe, expect, it } from 'vitest';
import type { EngineEvent, EngineEventBody, PlanGate, PlanRoute, RunPlanContract } from '@flowbench/contracts';
import { ReviewFold, REVIEW_LIMITS, RunViewFault, durWord, tokWord, type ReviewCheckId, type RunReview } from '../src/index.js';
import { agent, askingAgent, drive, foldAll, golden, logOf, planOf, present, started, type Driven } from './support.js';

const go: PlanRoute = { go: { skip: [] } };
const loop = (to: string, max: number, resets: string[], exhausted = 'halt'): PlanRoute => ({ loop: { key: 'main.c1', max, resets, to, exhausted } });
const gate = (routes: Record<string, PlanRoute>): PlanGate => ({ id: 'ok', key: 'main.ok', name: 'Review', kind: 'gate', question: 'Ship it?', answers: Object.keys(routes), commentOn: ['needs-work'], show: [], routes });
/** Design → a gate that can send it back → Build. */
const reviewPlan = (max = 2, exhausted = 'halt'): RunPlanContract => planOf([agent('design'), gate({ approve: go, 'needs-work': loop('design', max, ['main.design'], exhausted) }), agent('build')], [['design'], ['ok'], ['build']]);

function reviewOf(events: readonly EngineEvent[]): RunReview {
  const f = new ReviewFold();
  for (const e of events) f.apply(e);
  return f.review();
}
const check = (r: RunReview, id: ReviewCheckId) => present(r.checks.find((c) => c.id === id), `the check ${id}`);
const step = (r: RunReview, id: string) => present(r.steps.find((s) => s.id === id), `the step ${id}`);
const openGate = (d: Driven) => present(foldAll(d.log).view().run.items.find((i) => i.kind === 'gate' && !i.answered && !i.expired), 'an open gate');

/** Answer whatever the run asks (each gate's first answer, a reply, a Retry) until it ends. */
async function toEnd(d: Driven): Promise<void> {
  for (let n = 0; n < 50; n++) {
    const it = foldAll(d.log).view().run.items.find((i) => !i.answered && !i.expired);
    if (!it) return;
    if (it.kind === 'halt') await d.run.resumeHalt({ halt: it.id, action: 'retry' });
    else await d.run.answer({ item: it.id, answer: present(it.answers[0], 'an answer').id === 'reply' ? 'Go on' : present(it.answers[0], 'an answer').id });
    await d.settle();
  }
  throw new Error('the run did not end within 50 answers');
}

/** A hand-written log: the plan's run, then `bodies`. */
const handLog = (p: RunPlanContract, bodies: EngineEventBody[]): EngineEvent[] => logOf([started(p), { type: 'InstanceDone', inst: 'main:start' }, ...bodies]);

describe('RR1 the review takes the same log as the view, with the same refusals', () => {
  it('RR1: a broken line, a gap and a repeat are refused; an unplaceable event breaks the review', async () => {
    const d = await drive(reviewPlan());
    const f = new ReviewFold();
    expect(() => {
      f.apply({ type: 'Nope', seq: 1, at: 'x' });
    }).toThrow(RunViewFault);
    const [first, second, third] = d.log;
    f.apply(present(first, 'the first event'));
    expect(() => {
      f.apply(present(third, 'the third event'));
    }).toThrow(/seq 2 is missing/);
    f.apply(present(second, 'the second event'));
    expect(() => {
      f.apply(present(second, 'the second event'));
    }).toThrow(/came again/);
    const g = new ReviewFold();
    expect(() => {
      g.apply({ type: 'Answered', item: 'nothing', answer: 'x', seq: 1, at: '2026-01-01T09:00:00.000Z' });
    }).toThrow(RunViewFault);
    expect(() => g.review()).toThrow(/broke this review/);
  });

  it('RR1, ADR-0055: a line of a type a newer engine added keeps its place in the review and changes nothing; an imported log is refused', async () => {
    const d = await drive(reviewPlan());
    const whole = new ReviewFold();
    for (const e of d.log) whole.apply(e);
    const f = new ReviewFold();
    const [first, ...rest] = d.log;
    f.apply(present(first, 'the first event'));
    f.apply({ type: 'SomethingNewer', seq: 2, at: present(first, 'the first event').at });
    for (const e of rest) f.apply({ ...e, seq: e.seq + 1 });
    expect(f.seq).toBe(d.log.length + 1);
    expect(f.review().checks).toEqual(whole.review().checks);
    expect(() => {
      new ReviewFold().apply({ type: 'RunImported', seq: 1, at: '2026-01-01T09:00:00.000Z' });
    }).toThrow(/imported run/);
  });

  it('RR1: a review before RunStarted is refused by name', () => {
    expect(() => new ReviewFold().review()).toThrow(/has not started/);
  });
});

describe('RR2 a run the engine ran as written holds every check', () => {
  const FIXTURES = ['fixtures/pad-like/runplan.json', 'examples/dogfood/stress.runplan.json', 'examples/dogfood/copies.runplan.json', 'examples/dogfood/feature.runplan.json', 'examples/dogfood/mini.runplan.json'];
  for (const f of FIXTURES)
    it(`RR2: ${f} on the real engine: every check holds, and each looked at something`, async () => {
      const { plan, workflow } = golden(f);
      const d = await drive(plan, { workflow });
      await toEnd(d);
      const r = reviewOf(d.log);
      expect(r.end).toBe('done');
      for (const c of r.checks) expect(c.issues, `${c.id}: ${c.issues.map((i) => i.text).join('; ')}`).toEqual([]);
      expect(check(r, 'order').checked).toBeGreaterThan(0);
      expect(r.notes.filter((n) => n.kind === 'halt' || n.kind === 'ended')).toEqual([]);
    });

  it('RR2: loops, jumps, stops and retries run as written hold every check', async () => {
    // a loop out of tries that jumps on to Build (a later stage) is the workflow's route, not out of order
    const d = await drive(reviewPlan(1, 'build'));
    await d.run.answer({ item: openGate(d).id, answer: 'needs-work', comment: 'a' });
    await d.settle();
    await d.run.stop();
    await d.run.resume();
    await d.settle();
    await d.run.answer({ item: openGate(d).id, answer: 'needs-work', comment: 'b' });
    await d.settle();
    const r = reviewOf(d.log);
    expect(r.end).toBe('done');
    for (const c of r.checks) expect(c.issues, c.id).toEqual([]);
    expect(check(r, 'loops').checked).toBe(1);
    expect(check(r, 'gates').checked).toBeGreaterThan(0);
  });
});

describe('RR3–RR7 what does not hold is named, with where', () => {
  it('RR3: a step that started before the stage before it finished', () => {
    const p = reviewPlan();
    const r = reviewOf(handLog(p, [{ type: 'InstanceReady', inst: 'main:design', attempt: 1 }, { type: 'InstanceReady', inst: 'main:build', attempt: 1 }]));
    expect(check(r, 'order')).toMatchObject({ ok: false, checked: 2 });
    expect(check(r, 'order').issues).toEqual([{ text: 'Build started while Design, Review had not finished', step: 'build', at: expect.any(String) as string }]);
  });

  it('RR4: a turn by an agent other than the one the step names', () => {
    const p = reviewPlan();
    const r = reviewOf(
      handLog(p, [
        { type: 'InstanceReady', inst: 'main:design', attempt: 1 },
        { type: 'EffectRequested', id: 'e1', inst: 'main:design', input: { kind: 'turn', inst: 'main:design', agent: 'a-other', step: 'Design', fresh: true, prompt: 'Do design.', outputs: [] } },
      ]),
    );
    expect(check(r, 'agents')).toMatchObject({ ok: false, checked: 1 });
    expect(check(r, 'agents').issues[0]).toMatchObject({ text: 'a-other worked at Design; the workflow names a-design', step: 'design' });
  });

  it('RR5: a loop past what it allows, or counted to another bound', () => {
    const p = reviewPlan(2);
    const ask: EngineEventBody[] = [
      { type: 'InstanceReady', inst: 'main:design', attempt: 1 },
      { type: 'InstanceDone', inst: 'main:design' },
      { type: 'InstanceReady', inst: 'main:ok', attempt: 1 },
      { type: 'AskedPerson', item: 'q1', inst: 'main:ok', kind: 'gate', question: 'Ship it?', answers: ['approve', 'needs-work'], commentOn: [], show: [] },
      { type: 'Answered', item: 'q1', answer: 'needs-work' },
    ];
    const r = reviewOf(handLog(p, [...ask, { type: 'LoopWentBack', loop: 'main|main.c1', count: 3, max: 5, from: 'main:ok', to: 'main:design', resets: ['main:design', 'main:ok'] }]));
    expect(check(r, 'loops').issues.map((i) => i.text)).toEqual(['The loop back to Design counted to 5; the workflow allows 2', 'The loop back to Design went round 3 times; the workflow allows 2']);
  });

  it('RR6: a gate that went on with no answer, or with one it does not offer', () => {
    const p = reviewPlan();
    const pre: EngineEventBody[] = [
      { type: 'InstanceReady', inst: 'main:design', attempt: 1 },
      { type: 'InstanceDone', inst: 'main:design' },
      { type: 'InstanceReady', inst: 'main:ok', attempt: 1 },
    ];
    const none = reviewOf(handLog(p, [...pre, { type: 'InstanceDone', inst: 'main:ok' }]));
    expect(check(none, 'gates').issues.map((i) => i.text)).toEqual(['Review went on with no answer from a person']);
    const asked: EngineEventBody = { type: 'AskedPerson', item: 'q1', inst: 'main:ok', kind: 'gate', question: 'Ship it?', answers: ['approve', 'ship'], commentOn: [], show: [] };
    const odd = reviewOf(handLog(p, [...pre, asked, { type: 'Answered', item: 'q1', answer: 'ship' }]));
    expect(check(odd, 'gates').issues.map((i) => i.text)).toEqual(['Review was answered "ship", which it does not offer']);
  });

  it('RR7: an action the platform could not do, and a fault of the engine', () => {
    const p = reviewPlan();
    const r = reviewOf(
      handLog(p, [
        { type: 'InstanceReady', inst: 'main:design', attempt: 1 },
        { type: 'EffectRequested', id: 'e1', inst: 'main:design', input: { kind: 'worktree', inst: 'main:design', attempt: 1 } },
        { type: 'EffectFailed', id: 'e1', error: 'git: not a repository\nmore' },
        { type: 'RunFaulted', why: 'an instance was done twice' },
      ]),
    );
    expect(check(r, 'platform').issues.map((i) => i.text)).toEqual(['The platform could not make a worktree for Design: git: not a repository more', 'The engine stopped the run on a fault of its own: an instance was done twice']);
    expect(r.end).toBe('faulted');
    expect(r.notes.find((n) => n.kind === 'ended')?.title).toBe('The engine stopped the run on a fault');
  });

  it('RR3: issues past the bound are counted, not listed', () => {
    const ids = Array.from({ length: REVIEW_LIMITS.refs + 2 }, (_, k) => `s${String(k)}`);
    const p = planOf([agent('a'), ...ids.map((id) => agent(id))], [['a'], ids]);
    const bodies: EngineEventBody[] = ids.map((id) => ({ type: 'InstanceReady', inst: `main:${id}`, attempt: 1 }));
    const r = reviewOf(handLog(p, bodies));
    expect(check(r, 'order').issues).toHaveLength(REVIEW_LIMITS.refs);
    expect(check(r, 'order').more).toBe(2);
  });
});

describe('RR8 each of the run\'s own steps as it ran', () => {
  it('RR8: tries, time, tokens, turns and models; a nested step counts for its block', async () => {
    const { plan, workflow } = golden('examples/dogfood/copies.runplan.json');
    const d = await drive(plan, { workflow, answer: (i, _ctx, files) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's', hashes: Object.fromEntries(i.outputs.map((o) => [o, String(files.size)])), tokens: { input: 10, output: 5, cacheWrite: 1 }, model: 'm-1' } : undefined) });
    await toEnd(d);
    const r = reviewOf(d.log);
    const block = present(r.steps.find((s) => s.kind === 'workflow'), 'the copies block');
    expect(block.turns).toBeGreaterThan(1);
    expect(block.tokens).toBe(block.turns * 16);
    expect(block.models).toEqual(['m-1']);
    expect(r.tokens).toBe(r.steps.reduce((n, s) => n + (s.tokens ?? 0), 0));
    expect(r.steps.every((s) => s.kind !== 'trigger')).toBe(true);
  });

  it('RR8: cache reads count among the tokens; the model the harness reports; the requested model, marked so, when it reports none (ADR-0051)', async () => {
    const plan = planOf([agent('design'), agent('build', { model: 'gpt-x' })], [['design'], ['build']]);
    const d = await drive(plan, {
      answer: (i, _ctx, files) => {
        if (i.kind !== 'turn') return undefined;
        const hashes = Object.fromEntries(i.outputs.map((o) => [o, String(files.size + 1)]));
        return i.inst === 'main:design'
          ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's', hashes, tokens: { input: 10, output: 5, cacheRead: 100, cacheWrite: 1 }, model: 'opus-x' }
          : { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's', hashes };
      },
    });
    await toEnd(d);
    const r = reviewOf(d.log);
    expect(step(r, 'design')).toMatchObject({ tokens: 116, models: ['opus-x'] });
    expect(step(r, 'build').models).toEqual(['gpt-x (requested)']);
  });

  it('RR8: a stop pauses the run\'s time and its steps\'; waits on a person are counted per step', () => {
    const p = reviewPlan();
    const log = handLog(p, [
      { type: 'InstanceReady', inst: 'main:design', attempt: 1 }, // 09:02
      { type: 'Stopped' }, // 09:03
      { type: 'Resumed' }, // 09:04
      { type: 'InstanceDone', inst: 'main:design' }, // 09:05
      { type: 'InstanceReady', inst: 'main:ok', attempt: 1 }, // 09:06
      { type: 'AskedPerson', item: 'q1', inst: 'main:ok', kind: 'gate', question: 'Ship it?', answers: ['approve', 'needs-work'], commentOn: [], show: [] }, // 09:07
      { type: 'Answered', item: 'q1', answer: 'approve' }, // 09:08
      { type: 'InstanceDone', inst: 'main:ok' }, // 09:09
    ]);
    const r = reviewOf(log);
    expect(step(r, 'design')).toMatchObject({ state: 'done', runs: 1, ms: 2 * 60_000, waitedMs: 0 });
    expect(step(r, 'ok')).toMatchObject({ state: 'done', runs: 1, ms: 3 * 60_000, waitedMs: 60_000, asked: 1 });
    expect(step(r, 'build')).toMatchObject({ state: 'not-reached', runs: 0, ms: 0 });
    // 09:00 to 09:09, less the minute it was stopped
    expect(r.ms).toBe(8 * 60_000);
    expect(r.waitedMs).toBe(60_000);
    expect(r.tokens).toBeUndefined();
  });

  it('RR8: words for durations and token counts', () => {
    expect([durWord(4_000), durWord(125_000), durWord(3_900_000), durWord(7_200_000)]).toEqual(['4 s', '2 min', '1 h 5 min', '2 h']);
    expect([tokWord(950), tokWord(12_400), tokWord(1_250_000), tokWord(25_000_000)]).toEqual(['950', '12k', '1.3M', '25M']);
  });
});

describe('RR9–RR11 what is worth a look, with its evidence', () => {
  it('RR9: a loop that went round twice, with its last feedback; out of tries it says so once', async () => {
    const d = await drive(reviewPlan(1));
    for (const c of ['Bigger', 'Smaller']) {
      await d.run.answer({ item: openGate(d).id, answer: 'needs-work', comment: c });
      await d.settle();
    }
    const r = reviewOf(d.log);
    const n = r.notes.filter((x) => x.kind === 'loop');
    expect(n.map((x) => x.title)).toEqual(['Review sent Design back once; no tries were left']);
    expect(n[0]?.refs[0]).toMatchObject({ text: 'Last feedback: Bigger', step: 'design' });
    // the halt that says the same is not a second note
    expect(r.notes.filter((x) => x.kind === 'halt')).toEqual([]);
    expect(step(r, 'ok').halts).toBe(1);
  });

  it('RR9: merge conflicts name the files; tools failing alike; a step with most of the tokens', async () => {
    const p = planOf([agent('design'), agent('build', { worktree: true, commit: true }), agent('ship')], [['design'], ['build'], ['ship']]);
    let merges = 0;
    const d = await drive(p, {
      answer: (i, ctx, files) => {
        // the first merge conflicts; the Retry merges
        if (i.kind === 'integrate' && merges++ === 0) return { kind: 'integrate', ok: false, branch: 'b/build', files: ['src/a.ts', 'src/b.ts'] };
        if (i.kind !== 'turn') return undefined;
        if (i.step === 'Design') for (let k = 0; k < 3; k++) ctx.progress({ kind: 'tool', name: 'Bash: npm test', ok: false, error: `exit ${String(k + 1)}: npm ERR missing script` });
        for (const o of i.outputs) files.set(o, files.size + 1);
        return { kind: 'turn', stopReason: 'end_turn', last: 'ok', session: 's1', hashes: Object.fromEntries(i.outputs.map((o) => [o, String(files.get(o))])), tokens: i.step === 'Design' ? { input: 900, output: 100 } : { input: 10, output: 5 } };
      },
    });
    await toEnd(d);
    const r = reviewOf(d.log);
    const title = (k: string) => r.notes.find((n) => n.kind === k)?.title;
    expect(title('conflict')).toBe('Work done side by side changed the same files (src/a.ts, src/b.ts): 1 merge conflict');
    expect(r.notes.find((n) => n.kind === 'conflict')?.refs[0]).toMatchObject({ text: 'Build: b/build · src/a.ts, src/b.ts', step: 'build' });
    expect(title('tool-errors')).toBe('a-design: 3 tool calls failed the same way');
    expect(r.notes.find((n) => n.kind === 'tool-errors')?.refs[0]).toMatchObject({ text: 'exit 1: npm ERR missing script', step: 'design' });
    expect(title('tokens')).toMatch(/^Design used 9\d% of the run's tokens \(1k\)$/);
  });

  it('RR9: the same question asked again', () => {
    const p = planOf([askingAgent('design')], [['design']]);
    const ask = (item: string): EngineEventBody => ({ type: 'AskedPerson', item, inst: 'main:design', kind: 'question', question: 'Which colour?', answers: ['reply'], commentOn: ['reply'], show: [], cause: 'question:abc' });
    const r = reviewOf(handLog(p, [{ type: 'InstanceReady', inst: 'main:design', attempt: 1 }, ask('q1'), { type: 'Answered', item: 'q1', answer: 'reply', comment: 'Blue' }, ask('q2')]));
    expect(r.notes.filter((n) => n.kind === 'repeat').map((n) => [n.title, n.refs[0]?.text, n.refs[0]?.step])).toEqual([['a-design asked the same thing twice', 'Which colour?', 'design']]);
  });

  it('RR10: long waits, dropped messages, uncommitted work, halts in their own words, and how it ended', () => {
    const p = planOf([agent('design', { sends: [{ to: 'build', file: 'note.md' }] }), agent('build')], [['design', 'build']]);
    const log = handLog(p, [
      { type: 'InstanceReady', inst: 'main:design', attempt: 1 },
      { type: 'InstanceReady', inst: 'main:build', attempt: 1 },
      { type: 'MessageDropped', inst: 'main:design', to: 'main:build', file: 'note.md', hash: 'h', why: 'Build was not working' },
      { type: 'Halted', inst: 'main:build', why: 'Build could not read its brief' },
      { type: 'EffectRequested', id: 'w1', input: { kind: 'work' } },
      { type: 'EffectDone', id: 'w1', result: { kind: 'work', branch: 'fb/r1', commits: 0, dirty: 3 } },
      { type: 'RunEnded', result: 'abandoned', notice: 'Given up', by: 'ana', why: 'Wrong ticket' },
    ]);
    const r = reviewOf(log);
    expect(r.end).toBe('abandoned');
    const t = (k: string) => r.notes.filter((n) => n.kind === k).map((n) => n.title);
    expect(t('dropped')).toEqual(['1 message between agents did not arrive']);
    expect(t('uncommitted')).toEqual(['The run ended with 3 changed files not committed on fb/r1']);
    expect(t('halt')).toEqual(['Build halted']);
    expect(r.notes.find((n) => n.kind === 'halt')?.refs[0]).toMatchObject({ text: 'Build could not read its brief', step: 'build' });
    expect(t('ended')).toEqual(['The run was abandoned']);
    expect(r.notes.find((n) => n.kind === 'ended')?.refs[0]?.text).toBe('At Design: Wrong ticket');
    // what the person committed after the end is no longer uncommitted work
    const after = reviewOf(handLog(p, [{ type: 'EffectRequested', id: 'w1', input: { kind: 'work' } }, { type: 'EffectDone', id: 'w1', result: { kind: 'work', branch: 'fb/r1', dirty: 3 } }, { type: 'RunEnded', result: 'success', notice: 'Done.' }, { type: 'WorkCommitted', message: 'Keep', by: 'ana', work: { kind: 'work', branch: 'fb/r1', dirty: 0, commit: 'a'.repeat(40) } }]));
    expect(after.notes.filter((n) => n.kind === 'uncommitted')).toEqual([]);

    const waits = handLog(reviewPlan(), [
      { type: 'InstanceReady', inst: 'main:design', attempt: 1 },
      { type: 'InstanceDone', inst: 'main:design' },
      { type: 'InstanceReady', inst: 'main:ok', attempt: 1 },
      { type: 'AskedPerson', item: 'q1', inst: 'main:ok', kind: 'gate', question: 'Ship it?', answers: ['approve', 'needs-work'], commentOn: [], show: [] },
    ]);
    // the gate is still open: its wait counts up to the last event, then ten minutes more of waiting
    const later = [...waits, ...logOf(Array.from({ length: 10 }, () => ({ type: 'Messaged', inst: 'main:ok', text: 'ping' }) satisfies EngineEventBody)).map((e, k) => ({ ...e, seq: waits.length + k + 1, at: new Date(Date.parse(present(waits.at(-1), 'last').at) + (k + 1) * 60_000).toISOString() }))];
    const w = reviewOf(later);
    expect(w.notes.find((n) => n.kind === 'waits')?.title).toMatch(/^The run waited on a person for 10 min, \d+% of its time$/);
  });

  it('RR11: nothing stood out in a plain run', async () => {
    const d = await drive(reviewPlan());
    await d.run.answer({ item: openGate(d).id, answer: 'approve' });
    await d.settle();
    expect(reviewOf(d.log).notes).toEqual([]);
  });
});

describe('RR12 the review is a pure fold', () => {
  it('RR12: the same events give the same review, and what it hands out changes nothing inside', async () => {
    const d = await drive(reviewPlan(1));
    await d.run.answer({ item: openGate(d).id, answer: 'needs-work', comment: 'x' });
    await d.settle();
    const a = reviewOf(d.log);
    const f = new ReviewFold();
    for (const e of structuredClone(d.log)) f.apply(e);
    const b = f.review();
    expect(b).toEqual(a);
    b.checks[0]?.issues.push({ text: 'x' });
    b.notes[0]?.refs.push({ text: 'x' });
    b.steps[0]?.models.push('x');
    expect(f.review()).toEqual(a);
  });
});
