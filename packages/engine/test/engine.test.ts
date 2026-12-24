/** What the engine does, case by case: each test names the rule it holds (docs/engine-spec.md). */
import { PLAN_LIMITS, type EffectInput, type EffectResult, type EngineEvent } from '@flowbench/contracts';
import type { PlanAgent, PlanStep, PlanWf, RunPlanContract as RunPlan } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { CheckoutOffBranch, RunFilesOnBranch, fold, haltActions, offBranchWhy, runStatus, type Run } from '../src/index.js';
import { MemLog, haltOf, plainResult, present, runWith, PIN } from './support.js';
import { agent, asking, planOf } from './plans.js';

/** A run whose workers answer at once, from `answer` (default: every output written, every check and script passes). */
async function drive(plan: RunPlan, answer: (i: EffectInput, files: Map<string, number>) => EffectResult | undefined = () => undefined, params: Record<string, string> = {}) {
  const files = new Map<string, number>();
  let v = 0;
  const seen: EffectInput[] = [];
  let atOnce = 0;
  let most = 0;
  const hold: Array<() => void> = [];
  const workers = {
    perform: async (i: EffectInput): Promise<EffectResult> => {
      seen.push(i);
      atOnce++;
      most = Math.max(most, atOnce);
      // turns overlap: each waits a tick so parallel ones are in flight together
      if (i.kind === 'turn') await new Promise<void>((r) => hold.push(r) && setImmediate(() => hold.shift()?.()));
      atOnce--;
      const own = answer(i, files);
      if (own) return own;
      const hashes = (ps: string[]) => Object.fromEntries(ps.map((p) => [p, files.has(p) ? String(files.get(p)) : null]));
      switch (i.kind) {
        case 'turn':
          // it writes its work; it asks (writes its question file) only where a test says so
          for (const p of i.outputs) if (!p.endsWith('.q.md')) files.set(p, ++v);
          return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: i.session ?? `s-${i.inst}`, hashes: hashes(i.outputs) };
        case 'snapshot':
          return { kind: 'snapshot', hashes: hashes(i.paths) };
        case 'list':
          return { kind: 'list', lines: ['- a', '- b', '- c', '- d', '- e'] };
        case 'check':
          return { kind: 'check', passed: true, output: '' };
        case 'script':
          return { kind: 'script', passed: true, output: '' };
        case 'worktree':
          return { kind: 'worktree', dir: `/wt/${i.inst}`, branch: `b/${i.inst}` };
        case 'save':
          return { kind: 'save', branch: `b/${i.inst}` };
        case 'integrate':
          return { kind: 'integrate', ok: true };
        case 'gather':
          return { kind: 'gather', ok: true };
        case 'work':
          return { kind: 'work', dirty: 0 };
        case 'deliver':
          return { kind: 'deliver', delivered: true };
        case 'commit':
        case 'files':
          return plainResult(i);
      }
    },
  };
  const log = new MemLog();
  const run = runWith('r1', { log, workers });
  await run.open();
  await run.start({ plan, ...PIN, workflow: 'main', params });
  await settle(run);
  return { run, log, seen, most: () => most, settle: () => settle(run) };
}

async function settle(run: Run): Promise<void> {
  await run.settled();
}

const types = (evs: readonly EngineEvent[]) => evs.map((e) => e.type);

describe('engine', () => {
  it('runs stages in order and ends with a notice from what the repository holds', async () => {
    const d = await drive(planOf([agent('a'), agent('b')], [['a'], ['b']]));
    const ready = d.run.events.filter((e) => e.type === 'InstanceReady').map((e) => (e as { inst: string }).inst);
    expect(ready).toEqual(['main:a', 'main:b', 'main:end']);
    expect(d.run.state.ended?.result).toBe('success');
    expect(types(d.run.events).at(-1)).toBe('RunEnded');
  });

  it('never runs more items at once than the workflow allows, and runs them all', async () => {
    const d = await drive(planOf([agent('a', { items: { list: 'l.md', max: 2, first: false } })], [['a']]));
    expect(d.most()).toBeLessThanOrEqual(2);
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(5);
    expect(d.run.state.ended).toBeDefined();
  });

  it('sends a failed check back to the agent with its output, then halts after the plan policy', async () => {
    const d = await drive(planOf([agent('a', { brief: { text: 'Do a.', outputs: ['o.md'], checks: [{ name: 'lint', script: 'lint', args: [] }], params: [] } })], [['a']]), (i) =>
      i.kind === 'check' ? { kind: 'check', passed: false, output: 'line 3 is wrong' } : undefined,
    );
    const turns = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
    expect(turns).toHaveLength(3);
    expect(present(turns[1], 'a second turn').say).toBe('line 3 is wrong');
    expect(d.run.state.insts.get('main:a')?.status).toBe('halted');
  });

  it('asks the person when the agent writes its question file, and their answer goes into the same session (E3)', async () => {
    let first = true;
    const d = await drive(planOf([asking('a')], [['a']]), (i) => {
      if (i.kind === 'turn' && first) {
        first = false;
        return { kind: 'turn', stopReason: 'end_turn', last: 'Which file?', session: 's1', hashes: { 'out/a.md': null, 'out/a.q.md': 'h1' } };
      }
      return undefined;
    });
    const item = present([...d.run.state.items.values()][0], 'a question');
    expect(item).toMatchObject({ question: 'Which file?', show: ['out/a.q.md'] });
    await d.run.answer({ item: item.id, answer: 'reply', comment: 'The first one.' });
    await d.settle();
    const turns = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
    expect(turns[1]).toMatchObject({ fresh: false, say: 'The first one.', session: 's1' });
    expect(d.run.state.ended).toBeDefined();
  });

  it('a "?" in the reply asks nothing: an agent that writes neither its outputs nor its question halts at once, naming what is missing (E3)', async () => {
    let n = 0;
    const d = await drive(planOf([asking('a')], [['a']]), (i) => {
      if (i.kind !== 'turn') return undefined;
      n++;
      return { kind: 'turn', stopReason: 'end_turn', last: 'I could not write it. Which file did you mean?', session: 's1', hashes: { 'out/a.md': null, 'out/a.q.md': null } };
    });
    expect(d.run.state.items.size).toBe(0);
    expect(n).toBe(1);
    expect(d.run.state.insts.get('main:a')?.halt?.why).toBe('a-a ended its turn after 2 s with no tool calls and without writing a.md. Its reply: “I could not write it. Which file did you mean?”');
    // Continue tells the same session the note
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'continue', note: 'The one in out/.' });
    await d.settle();
    const turns = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
    expect(turns[1]).toMatchObject({ say: 'The one in out/.', session: 's1' });
  });

  it('a question file left as it was is not asked again: not after an answer, not after a Retry (E3)', async () => {
    const d = await drive(planOf([asking('a')], [['a']]), (i) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Hm.', session: 's1', hashes: { 'out/a.md': null, 'out/a.q.md': 'h1' } } : undefined));
    const item = present([...d.run.state.items.values()][0], 'a question');
    await d.run.answer({ item: item.id, answer: 'reply', comment: 'Go on.' });
    await d.settle();
    expect(d.run.state.items.size).toBe(1);
    expect(d.run.state.insts.get('main:a')?.status).toBe('halted');
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'continue', note: 'Try again.' });
    await d.settle();
    expect(d.run.state.items.size).toBe(1);
    expect(d.run.state.insts.get('main:a')?.status).toBe('halted');
  });

  it('a gate that rejects goes back through its loop with the comment, then (no comment asked once no tries are left) halts; Retry gives one more', async () => {
    const plan = planOf(
      [
        agent('a'),
        { id: 'g', key: 'main.g', name: 'Review', kind: 'gate', question: 'Good?', answers: ['approve', 'reject'], commentOn: ['reject'], show: [], routes: { approve: { go: { skip: [] } }, reject: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.g'], to: 'a', exhausted: 'halt' } } } },
      ],
      [['a'], ['g']],
    );
    const d = await drive(plan);
    const ask = () => present([...d.run.state.items.values()].find((x) => !x.answered), 'an open question');
    await expect(d.run.answer({ item: ask().id, answer: 'reject' })).rejects.toThrow(/needs a comment/);
    await d.run.answer({ item: ask().id, answer: 'reject', comment: 'Shorter, please.' });
    await d.settle();
    const turns = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
    expect(present(turns[1], 'a second turn').prompt).toContain('Shorter, please.');
    // no tries left: a reject sends nothing back, so its words are not asked for
    expect(ask().commentOn).toEqual([]);
    await d.run.answer({ item: ask().id, answer: 'reject' });
    await d.settle();
    expect(d.run.state.insts.get('main:g')).toMatchObject({ status: 'halted', halt: { why: 'Sent back once; no tries left' } });
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:g'), action: 'retry', note: 'One more go.' });
    await d.settle();
    await d.run.answer({ item: ask().id, answer: 'approve' });
    await d.settle();
    expect(d.run.state.ended?.result).toBe('success');
  });

  it('a try a check\'s loop sent back is told what the plan says: the report by its path for the try that failed, and its own outputs by the try that wrote them; the report is not pasted (engine/1.11, QA P9)', async () => {
    const check = (again: boolean): RunPlan =>
      planOf(
        [
          agent('a', { brief: { text: 'Do a.', outputs: ['out/a.md'], checks: [], params: [], ...(again ? { again: { 'main.back': 'Try {attempt}, sent back by c.\n- report: `.work/runs/{run}/reports/c-{back}.md` (try {back})\n- a: `out/a.md`, written by try {wrote:0}' } } : {}) } }),
          { id: 'c', key: 'main.c', name: 'c', kind: 'check', script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'halt' } }, failReport: 'reports/c-{attempt}.md' },
        ],
        [['a'], ['c']],
      );
    const failOnce = () => {
      let n = 0;
      return (i: EffectInput): EffectResult | undefined => (i.kind === 'script' ? { kind: 'script', passed: (n += 1) > 1, output: 'c failed', report: 'NOT FIXED: a.md says nothing.' } : undefined);
    };
    const prompts = (d: Awaited<ReturnType<typeof drive>>) => d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn').map((t) => t.prompt);
    const told = await drive(check(true), failOnce());
    expect(told.run.state.ended?.result).toBe('success');
    expect(prompts(told)).toEqual(['Do a.', 'Do a.\n\nTry 2, sent back by c.\n- report: `.work/runs/r1/reports/c-1.md` (try 1)\n- a: `out/a.md`, written by try 1']);
    expect(told.run.events.find((e) => e.type === 'LoopWentBack')).not.toHaveProperty('feedback');
    // the same replayed from the log alone
    expect([...fold(told.log.of('r1')).wrote]).toEqual([['out/a.md', 2]]);
    // a plan from before engine/1.11 has no `again`: the report goes back as its words, as it did
    const before = await drive(check(false), failOnce());
    expect(prompts(before)).toEqual(['Do a.', 'Do a.\n\nNOT FIXED: a.md says nothing.']);
  });

  describe('a step that keeps its session between a loop\'s tries (ADR-0063)', () => {
    type Turn = Extract<EffectInput, { kind: 'turn' }>;
    const AGAIN = { 'main.back': 'Try {attempt}, sent back by c: see `.work/runs/{run}/reports/c-{back}.md`.' };
    /** a → check c, whose fail loops back to a once; `keep`: a keeps its session; `again`: a's brief says what it is told. */
    const looped = (o: { keep?: boolean; again?: boolean; items?: boolean } = {}): RunPlan =>
      planOf(
        [
          agent('a', {
            ...(o.items ? { items: { list: 'l.md', max: 2, first: false } } : {}),
            brief: { text: o.items ? 'Do a: {line}.' : 'Do a.', outputs: [o.items ? 'out/a-{item}.md' : 'out/a.md'], checks: [], params: [], ...(o.again ? { again: AGAIN } : {}) },
            ...(o.keep ? { session: 'keep' as const } : {}),
          }),
          { id: 'c', key: 'main.c', name: 'c', kind: 'check', script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'halt' } }, failReport: 'reports/c-{attempt}.md' },
        ],
        [['a'], ['c']],
      );
    /** c fails once; `words`: its report, the loop's feedback. */
    const failOnce = (words?: string) => {
      let n = 0;
      return (i: EffectInput): EffectResult | undefined => (i.kind === 'script' ? { kind: 'script', passed: (n += 1) > 1, output: '', ...(words !== undefined ? { report: words } : {}) } : undefined);
    };
    const turns = (d: Awaited<ReturnType<typeof drive>>): Turn[] => d.seen.filter((i): i is Turn => i.kind === 'turn');
    const shape = (t: Turn) => ({ inst: t.inst, fresh: t.fresh, prompt: t.prompt, ...(t.session !== undefined ? { session: t.session } : {}), ...(t.say !== undefined ? { say: t.say } : {}), ...(t.keep !== undefined ? { keep: t.keep } : {}) });

    it('the try sent back goes on in its last session, told the filled again, with keep set; the log alone folds the same', async () => {
      const d = await drive(looped({ keep: true, again: true }), failOnce());
      expect(d.run.state.ended?.result).toBe('success');
      expect(turns(d).map(shape)).toEqual([
        { inst: 'main:a', fresh: true, prompt: 'Do a.' },
        { inst: 'main:a', fresh: false, prompt: 'Do a.', session: 's-main:a', say: 'Try 2, sent back by c: see `.work/runs/r1/reports/c-1.md`.', keep: true },
      ]);
      const again = fold(d.log.of('r1'));
      expect(again.insts.get('main:a')?.session).toBe('s-main:a');
      expect(again.kept.size).toBe(0);
    });

    it('with no again, it is told the loop\'s feedback; with neither, nothing is said, so it starts fresh (F1)', async () => {
      const fed = await drive(looped({ keep: true }), failOnce('NOT FIXED: a.md says nothing.'));
      expect(turns(fed).map(shape)[1]).toEqual({ inst: 'main:a', fresh: false, prompt: 'Do a.', session: 's-main:a', say: 'NOT FIXED: a.md says nothing.', keep: true });
      // a gate's reject that takes no comment carries no words, and a has no again
      const mute = await drive(
        planOf(
          [
            agent('a', { session: 'keep' }),
            { id: 'g', key: 'main.g', name: 'Review', kind: 'gate', question: 'Good?', answers: ['approve', 'reject'], commentOn: [], show: [], routes: { approve: { go: { skip: [] } }, reject: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.g'], to: 'a', exhausted: 'halt' } } } },
          ],
          [['a'], ['g']],
        ),
      );
      const ask = () => present([...mute.run.state.items.values()].find((x) => !x.answered), 'an open question');
      await mute.run.answer({ item: ask().id, answer: 'reject' });
      await mute.settle();
      expect(turns(mute).map(shape)).toEqual([
        { inst: 'main:a', fresh: true, prompt: 'Do a.' },
        { inst: 'main:a', fresh: true, prompt: 'Do a.' },
      ]);
    });

    it('a kept turn given up before it began is asked again in its session, never afresh', async () => {
      const d = await drive(looped({ keep: true, again: true }), failOnce());
      const evs = d.log.of('r1');
      const at = evs.findIndex((e) => e.type === 'EffectRequested' && e.input.kind === 'turn' && e.input.keep === true);
      expect(at).toBeGreaterThan(0);
      const cut = evs.slice(0, at + 1);
      const last = present(cut.at(-1), 'the kept turn asked for');
      const s = fold([...cut, { type: 'Resumed', seq: last.seq + 1, at: last.at } as unknown as EngineEvent]);
      expect(s.insts.get('main:a')).toMatchObject({ phase: 'resumed', session: 's-main:a' });
    });

    it('a step that does not say keep starts each try fresh, as before, and keeps nothing', async () => {
      const d = await drive(looped({ again: true }), failOnce());
      expect(turns(d).map(shape)[1]).toEqual({ inst: 'main:a', fresh: true, prompt: 'Do a.\n\nTry 2, sent back by c: see `.work/runs/r1/reports/c-1.md`.' });
      expect(d.run.events.find((e) => e.type === 'LoopWentBack')).toBeDefined();
      expect(fold(d.log.of('r1')).kept.size).toBe(0);
    });

    it('each item keeps its own session, never a sibling\'s', async () => {
      const d = await drive(looped({ keep: true, again: true, items: true }), failOnce());
      expect(d.run.state.ended?.result).toBe('success');
      const second = turns(d).slice(5);
      expect(second).toHaveLength(5);
      for (const t of second) expect([t.fresh, t.session, t.keep]).toEqual([false, `s-${t.inst}`, true]);
    });

    it('a kept session the worker cannot continue halts the step once, naming why, with Retry alone; Retry starts afresh from the brief', async () => {
      const d = await drive(looped({ keep: true, again: true }), (i) => {
        if (i.kind === 'script') return { kind: 'script', passed: false, output: '' };
        if (i.kind === 'turn' && i.keep === true) throw new Error('a could not continue its earlier session: no such session.');
        return undefined;
      });
      const st = present(d.run.state.insts.get('main:a'), 'a');
      expect(st.status).toBe('halted');
      expect(st.halt?.kind).toBe('worker');
      expect(st.halt?.why).toBe('a could not continue its earlier session: no such session.');
      expect(st.session).toBeUndefined();
      expect(haltActions(d.run.state, st)).toEqual([{ action: 'retry', note: 'optional' }]);
      expect(d.run.events.filter((e) => e.type === 'Halted')).toHaveLength(1);
      await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'retry' });
      await d.settle();
      const t = turns(d);
      expect(t.map(shape)[2]).toEqual({ inst: 'main:a', fresh: true, prompt: 'Do a.\n\nTry 2, sent back by c: see `.work/runs/r1/reports/c-1.md`.' });
    });
  });

  it('Stop gives up what is in flight; Resume asks for it again from the brief', async () => {
    let block = true;
    const d = await drive(planOf([agent('a')], [['a']]), (i) => (i.kind === 'turn' && block ? ({ kind: 'turn', stopReason: 'end_turn', last: '', hashes: {} } satisfies EffectResult) : undefined));
    // the first turn answered with nothing written: the person is asked; stop meanwhile
    await d.run.stop();
    expect(d.run.state.stopped).toBe(true);
    block = false;
    await d.run.resume();
    await d.settle();
    expect(types(d.run.events)).toContain('Resumed');
  });

  it('after a crash the log alone brings the run back, and it ends the same way', async () => {
    const d = await drive(planOf([agent('a'), agent('b')], [['a'], ['b']]));
    const again = fold(d.log.of('r1'));
    expect(again.ended).toEqual(d.run.state.ended);
    expect([...again.insts.values()].map((i) => [i.id, i.status])).toEqual([...d.run.state.insts.values()].map((i) => [i.id, i.status]));
  });

  it('a pass-through step whose output exists at the end of its turn is done, whether it rewrote the same bytes or left the file alone (ADR-0051 amendment 1)', async () => {
    for (const how of ['rewrites the same bytes', 'leaves the file alone'])
      await (async () => {
        const d = await drive(planOf([agent('a')], [['a']]), (i) =>
          i.kind === 'snapshot' ? { kind: 'snapshot', hashes: { 'out/a.md': 'h1' } } : i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: how, session: 's1', hashes: { 'out/a.md': 'h1' } } : undefined,
        );
        expect(d.run.state.insts.get('main:a')?.halt, how).toBeUndefined();
        expect(d.run.state.insts.get('main:a')?.status, how).toBe('done');
        expect(d.run.state.ended, how).toBeDefined();
      })();
  });

  it('a turn that ends without its outputs halts on the facts its log holds: how long, its tool calls, what it did not write, its reply as written (QA P12-1)', async () => {
    const run = runWith('p1', {
      log: new MemLog(),
      workers: {
        perform: (i, ctx) => {
          if (i.kind !== 'turn') return Promise.resolve(i.kind === 'snapshot' ? { kind: 'snapshot', hashes: {} } : plainResult(i));
          // one call reported as it starts and as it ends, another, and a 1.0 report without a call id
          ctx.progress({ kind: 'tool', name: 'Read', call: 'c1', status: 'running' });
          ctx.progress({ kind: 'tool', name: 'Read', call: 'c1', status: 'completed' });
          ctx.progress({ kind: 'tool', name: 'Grep', call: 'c2', status: 'completed' });
          ctx.progress({ kind: 'tool', name: 'Bash', ok: false });
          ctx.progress({ kind: 'text', text: 'thinking' });
          return Promise.resolve({ kind: 'turn', stopReason: 'end_turn', last: 'I looked.\n\nNothing to write.', session: 's1', hashes: { 'out/a.md': null } });
        },
      },
    });
    await run.open();
    await run.start({ plan: planOf([agent('a')], [['a']]), ...PIN, workflow: 'main' });
    await settle(run);
    const why = run.state.insts.get('main:a')?.halt?.why ?? '';
    expect(why).toMatch(/^a-a ended its turn after \d+ s with 3 tool calls and without writing a\.md\.\n\nI looked\.\n\nNothing to write\.$/);
  });

  it('a permission inside a turn is an item for the person; the answer goes back into the turn; Stop expires it', async () => {
    const got: Array<string | undefined> = [];
    const log = new MemLog();
    const run = runWith('p1', {
      log,
      workers: {
        perform: async (i, ctx) => {
          if (i.kind !== 'turn') return i.kind === 'snapshot' ? { kind: 'snapshot', hashes: {} } : plainResult(i);
          ctx.progress({ kind: 'session', session: 'sess-1' });
          ctx.onMessage(() => true);
          got.push(await ctx.permission({ title: 'Bash: rm -rf build', options: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] }));
          return { kind: 'turn', stopReason: 'end_turn', last: '', session: 'sess-1', hashes: {} };
        },
      },
    });
    await run.open();
    await run.start({ plan: planOf([agent('a', { brief: { text: 'Do a.', outputs: [], checks: [], params: [] } })], [['a']]), ...PIN, workflow: 'main' });
    await settle(run);
    const perm = present([...run.state.items.values()].find((x) => x.kind === 'permission'), 'a permission item');
    expect(perm).toMatchObject({ question: 'Allow Bash: rm -rf build?', answers: ['allow', 'deny'], inst: 'main:a' });
    expect(run.state.insts.get('main:a')?.session).toBe('sess-1');
    await expect(run.answer({ item: perm.id, answer: 'maybe' })).rejects.toThrow(/not an answer/);
    await run.message({ inst: 'main:a', text: 'Use the build folder only.' });
    await run.answer({ item: perm.id, answer: 'allow' });
    await settle(run);
    expect(got).toEqual(['allow']);
    expect(types(run.events)).toContain('Messaged');
    expect(run.state.ended).toBeDefined();
    await expect(run.message({ inst: 'main:a', text: 'late' })).rejects.toThrow(/has ended/);
  });

  it('Stop answers an open permission "no" to its worker and expires the item', async () => {
    const got: Array<string | undefined> = [];
    const run = runWith('p2', {
      log: new MemLog(),
      workers: {
        perform: async (i, ctx) => {
          if (i.kind !== 'turn') return i.kind === 'snapshot' ? { kind: 'snapshot', hashes: {} } : plainResult(i);
          got.push(await ctx.permission({ title: 'Write', options: [{ id: 'allow', label: 'Allow' }] }));
          throw new Error('stopped');
        },
      },
    });
    await run.open();
    await run.start({ plan: planOf([agent('a')], [['a']]), ...PIN, workflow: 'main' });
    await settle(run);
    await run.stop();
    await settle(run);
    expect(got).toEqual([undefined]);
    expect([...run.state.items.values()][0]?.answered?.answer).toBe('expired');
  });

  it('join: first cancels an item that began and waits on the person once another is done, and its question expires', async () => {
    const d = await drive(planOf([asking('a', { items: { list: 'l.md', max: 2, first: true }, brief: { text: 'Do {line}.', outputs: ['out/a-{item}.md'], checks: [], params: [], question: 'out/a-{item}.q.md' } })], [['a']]), (i) =>
      i.kind === 'turn' && i.item === '- a' ? { kind: 'turn', stopReason: 'end_turn', last: 'Which one?', session: 's', hashes: Object.fromEntries(i.outputs.map((o) => [o, o.endsWith('.q.md') ? 'q' : null])) } : undefined,
    );
    expect(d.run.state.items.size).toBe(1);
    expect(d.run.state.insts.get('main:a#1')?.status).toBe('cancelled');
    expect(d.run.events.find((e) => e.type === 'Cancelled')).toMatchObject({ inst: 'main:a#1', why: 'a · 2 finished first, and the step needs only one.' });
    expect([...d.run.state.items.values()].every((x) => x.answered)).toBe(true);
    expect(d.run.state.ended?.result).toBe('success');
  });

  it('Retry after a merge conflict does the conflicting item again, even under join: first, and its note reaches that item (runs (h))', async () => {
    let conflicts = 1;
    const d = await drive(planOf([agent('a', { worktree: true, items: { list: 'l.md', max: 5, first: true } })], [['a']]), (i) => {
      if (i.kind === 'list') return { kind: 'list', lines: ['- a', '- b'] };
      if (i.kind === 'integrate' && conflicts-- > 0) return { kind: 'integrate', ok: false, branch: present(i.branches[0], 'a branch'), files: ['x.ts'] };
      return undefined;
    });
    const owner = present(d.run.state.insts.get('main:a'), 'step a');
    expect(owner.status).toBe('halted');
    const redo = present(owner.halt?.redo, 'the item to redo');
    const before = present(d.run.state.attempts.get(redo), 'its attempts');
    const turnsBefore = d.seen.filter((i) => i.kind === 'turn').length;
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'retry', note: 'Keep the header as it is on main.' });
    await d.settle();
    expect(d.run.state.attempts.get(redo)).toBe(before + 1);
    expect(d.run.state.insts.get(redo)?.status).toBe('done');
    expect(d.run.state.ended?.result).toBe('success');
    // the person's note goes to the item's fresh turn, once, after its brief (runs (h), ADR-0051)
    const again = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn').slice(turnsBefore);
    expect(again.length).toBe(1);
    expect(present(again[0], 'the turn done again').prompt).toMatch(/\n\nKeep the header as it is on main\.$/);
    expect(d.run.state.notes.size).toBe(0);
  });

  it('an inner loop starts its count again when an outer loop sends the run back over it', async () => {
    const back = (key: string, to: string, resets: string[], max: number) => ({ loop: { key, max, resets, to, exhausted: 'halt' as const } });
    const plan = planOf(
      [
        agent('a'),
        { id: 'c', key: 'main.c', name: 'Check', kind: 'check', script: 'v', args: [], tries: [], pass: { go: { skip: [] } }, fail: back('main.inner', 'a', ['main.a', 'main.c'], 1) },
        { id: 'g', key: 'main.g', name: 'Review', kind: 'gate', question: 'Good?', answers: ['approve', 'reject'], commentOn: [], show: [], routes: { approve: { go: { skip: [] } }, reject: back('main.outer', 'a', ['main.a', 'main.c', 'main.g'], 2) } },
      ],
      [['a'], ['c'], ['g']],
    );
    let fails = 0;
    // the check fails once on each pass, then passes
    const d = await drive(plan, (i) => (i.kind === 'script' ? { kind: 'script', passed: fails++ % 2 === 1, output: 'no' } : undefined));
    const ask = () => present([...d.run.state.items.values()].find((x) => !x.answered), 'an open question');
    expect(d.run.state.loops.get('main|main.inner')).toBe(1);
    await d.run.answer({ item: ask().id, answer: 'reject' });
    await d.settle();
    // the check failed again on the second pass and could still send it back once
    expect(d.run.state.insts.get('main:c')?.status).toBe('done');
    expect(d.run.state.loops.get('main|main.inner')).toBe(1);
    expect(ask().kind).toBe('gate');
  });

  it('runs a nested workflow as copies, at most max at once, each with its own item', async () => {
    const sub: PlanWf = {
      id: 'sub',
      name: 'Sub',
      stages: [['start'], ['w'], ['end']],
      steps: { start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' }, w: { ...agent('w'), key: 'sub.w' }, end: { id: 'end', key: 'sub.end', name: 'End', kind: 'end', result: 'success' } },
      isRoot: false,
    };
    const plan = planOf([{ id: 'c', key: 'main.c', name: 'Copies', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 2, first: false, gather: [], items: { list: 'l.md', max: 2, first: false }, own: '.work/runs/{run}/copies/{copy}/l.md' } }], [['c']], { sub });
    const d = await drive(plan);
    expect(d.run.state.ended?.result).toBe('success');
    const turns = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
    expect(turns.map((t) => t.item).sort()).toEqual(['- a', '- b', '- c', '- d', '- e']);
    const taken = d.run.events.filter((e) => e.type === 'SlotTaken' && e.group === 'main:c');
    expect(taken).toHaveLength(5);
  });
});

/* ─────────── each outcome a step can have, one test each (R9) ─────────── */

const script = (id: string, extra: Partial<Extract<PlanWf['steps'][string], { kind: 'script' | 'check' }>> = {}): PlanWf['steps'][string] => ({
  id,
  key: `main.${id}`,
  name: id,
  kind: 'script',
  script: `${id}.sh`,
  args: ['{run}'],
  tries: [],
  pass: { go: { skip: [] } },
  fail: { halt: true },
  ...extra,
});
const noOutputs = { text: 'Do it.', outputs: [], checks: [], params: [] };
const why = (d: { run: Run }, inst: string) => d.run.state.insts.get(inst)?.halt?.why;
const haltActionsOf = (d: { run: Run }, inst: string) => haltActions(d.run.state, present(d.run.state.insts.get(inst), inst)).map((a) => a.action);

describe('a step past its token limit (ADR-0069)', () => {
  // each turn spends input 100 + cache writes 900 + output 500 = 1,500; cache reads never count
  const spending = (i: EffectInput, files: Map<string, number>): EffectResult | undefined => {
    if (i.kind !== 'turn') return undefined;
    for (const p of i.outputs) files.set(p, files.size + 1);
    return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's1', hashes: Object.fromEntries(i.outputs.map((p) => [p, String(files.get(p))])), tokens: { input: 100, output: 500, cacheWrite: 900, cacheRead: 50_000 } };
  };

  it('halts at the end of the turn that took the try past it, naming what it spent, and each way on is a new try with the same limit', async () => {
    const d = await drive(planOf([agent('a', { maxTokens: 1_000 })], [['a']]), spending);
    const st = d.run.state.insts.get('main:a');
    expect(st?.halt).toMatchObject({ kind: 'step', why: 'a-a spent 1,500 tokens on this try, past its limit of 1,000.' });
    expect(haltActionsOf(d, 'main:a')).toEqual(['retry', 'continue']);
    expect(d.log.of('r1').find((e) => e.type === 'Halted')).toMatchObject({ budget: { spent: 1_500, limit: 1_000 } });
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'continue', note: 'Finish up.' });
    await d.settle();
    // the continued try spent 1,500 again, from 0, so it halts again rather than at once
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(2);
    expect(d.run.state.insts.get('main:a')?.halt?.why).toMatch(/past its limit of 1,000\.$/);
  });

  it('a turn past its limit that also left the run checkout off its branch halts for the branch, whose way on is rebranch', async () => {
    const RUN = PIN.place.branch;
    const d = await drive(planOf([agent('a', { maxTokens: 1_000 })], [['a']]), (i, files) => {
      const r = spending(i, files);
      return r?.kind === 'turn' ? { ...r, head: { commit: 'c'.repeat(40), branch: 'tests/x' }, offBranch: { expected: RUN, on: 'tests/x', commits: 1 } } : r;
    });
    const st = present(d.run.state.insts.get('main:a'), 'step a');
    expect(st.halt).toMatchObject({ kind: 'worker', offBranch: { on: 'tests/x' } });
    expect(haltActionsOf(d, 'main:a')).toEqual(['rebranch']);
  });

  it('starts every new instance at 0: a retried try spends from nothing', async () => {
    const d = await drive(planOf([agent('a', { maxTokens: 1_000 })], [['a']]), spending);
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'retry' });
    await d.settle();
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(2);
    expect(fold(d.log.of('r1')).insts.get('main:a')?.spent).toBe(d.run.state.insts.get('main:a')?.spent);
    expect(d.run.state.insts.get('main:a')?.spent).toBe(1_500);
  });

  it('goes on when the try spent no more than its limit, and a step with no limit is never stopped for tokens', async () => {
    const within = await drive(planOf([agent('a', { maxTokens: 1_500 })], [['a']]), spending);
    expect(within.run.state.ended?.result).toBe('success');
    const none = await drive(planOf([agent('a')], [['a']]), spending);
    expect(none.run.state.ended?.result).toBe('success');
  });
});

describe('a loop with a token budget (ADR-0069)', () => {
  // each turn spends 1,500 (input 100 + cache writes 900 + output 500); the check always fails
  const spend = (i: EffectInput, files: Map<string, number>): EffectResult | undefined => {
    if (i.kind === 'script') return { kind: 'script', passed: false, output: 'not yet' };
    if (i.kind !== 'turn') return undefined;
    for (const p of i.outputs) files.set(p, files.size + 1);
    return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's1', hashes: Object.fromEntries(i.outputs.map((p) => [p, String(files.get(p))])), tokens: { input: 100, output: 500, cacheWrite: 900, cacheRead: 9_000 } };
  };
  const budgeted = (doer: PlanStep, resets: string[], more: Record<string, PlanWf> = {}) =>
    planOf([doer, { id: 'c', key: 'main.c', name: 'Check', kind: 'check', script: 'v', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.back', max: 50, resets, to: doer.id, exhausted: 'halt', maxTokens: 4_000 } } }], [[doer.id], ['c']], more);

  it('goes back until what the steps it runs over spent reaches its budget, then halts saying so, and Retry gives one more try', async () => {
    const d = await drive(budgeted(agent('a'), ['main.a', 'main.c']), spend);
    // 1,500, then 3,000: sent back; 4,500 spends the budget of 4,000 with 47 tries still left
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(3);
    expect(d.run.state.insts.get('main:c')?.halt).toMatchObject({ kind: 'loop', why: 'Spent 4,500 tokens against its budget of 4,000; no budget left' });
    expect(d.log.of('r1').find((e) => e.type === 'Halted')).toMatchObject({ budget: { spent: 4_500, limit: 4_000 } });
    expect(fold(d.log.of('r1')).loopSpent.get('main|main.back')).toBe(4_500);
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:c'), action: 'retry' });
    await d.settle();
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(4);
    expect(d.run.state.insts.get('main:c')?.halt?.why).toBe('Spent 6,000 tokens against its budget of 4,000; no budget left');
  });

  it('counts what a nested workflow it runs over spent', async () => {
    const sub: PlanWf = {
      id: 'sub',
      name: 'Sub',
      stages: [['start'], ['w'], ['end']],
      steps: { start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' }, w: { ...agent('w'), key: 'sub.w' }, end: { id: 'end', key: 'sub.end', name: 'End', kind: 'end', result: 'success' } },
      isRoot: false,
    };
    const d = await drive(budgeted({ id: 'n', key: 'main.n', name: 'Nested', kind: 'workflow', workflow: 'sub', copyIn: [] }, ['main.n', 'main.c', 'sub'], { sub }), spend);
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(3);
    expect(d.run.state.insts.get('main:c')?.halt?.why).toMatch(/^Spent 4,500 tokens/);
  });

  it('an inner loop\'s budget starts again when an outer loop sends the run back over it, and a budget spent may jump where the workflow says', async () => {
    const plan = planOf(
      [
        agent('a'),
        { id: 'c', key: 'main.c', name: 'Check', kind: 'check', script: 'v', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.inner', max: 50, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'g', maxTokens: 2_000 } } },
        { id: 'g', key: 'main.g', name: 'Review', kind: 'gate', question: 'Good?', answers: ['approve', 'reject'], commentOn: [], show: [], routes: { approve: { go: { skip: [] } }, reject: { loop: { key: 'main.outer', max: 2, resets: ['main.a', 'main.c', 'main.g'], to: 'a', exhausted: 'halt' } } } },
      ],
      [['a'], ['c'], ['g']],
    );
    const d = await drive(plan, spend);
    const ask = () => present([...d.run.state.items.values()].find((x) => !x.answered), 'an open question');
    // 1,500 goes back; 3,000 spends the inner budget of 2,000, so the run jumps to the review
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(2);
    expect(ask().kind).toBe('gate');
    await d.run.answer({ item: ask().id, answer: 'reject' });
    await d.settle();
    // the inner budget is whole again on the second pass: two more turns, not one
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(4);
    expect(d.run.state.loopSpent.get('main|main.inner')).toBe(3_000);
    expect(ask().kind).toBe('gate');
  });

  it('a loop with no budget never counts tokens', async () => {
    const plan = planOf([agent('a'), { id: 'c', key: 'main.c', name: 'Check', kind: 'check', script: 'v', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.back', max: 4, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'halt' } } }], [['a'], ['c']]);
    const d = await drive(plan, spend);
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(5);
    expect(d.run.state.loopSpent.size).toBe(0);
    expect(d.run.state.insts.get('main:c')?.halt?.why).toBe('Sent back 4 times; no tries left');
  });
});

describe('a person commits what an ended run left (ADR-0048 item 6, QA P11-1)', () => {
  const SHA = 'b'.repeat(40);
  const author = { name: 'Dana Q', email: 'dana@example.com' };
  const run = async (commit: (i: Extract<EffectInput, { kind: 'work' }>) => EffectResult, reading: Partial<Extract<EffectResult, { kind: 'work' }>> = {}) =>
    drive(planOf([], []), (i) => (i.kind !== 'work' ? undefined : i.commit ? commit(i) : { kind: 'work', branch: 'run/1', dirty: 2, files: ['a.md', 'b.md'], author, ...reading }));

  it('records one fact after the end, never an effect, and the run stays ended', async () => {
    const asked: unknown[] = [];
    const d = await run((i) => (asked.push(i.commit), { kind: 'work', branch: 'run/1', dirty: 0, commit: SHA }));
    const before = d.run.state.seq;
    await d.run.commitWork({ message: 'Keep it', by: 'dana', key: 'k1' });
    expect(asked).toEqual([{ message: 'Keep it', by: 'dana' }]);
    expect(d.run.state.seq).toBe(before + 1);
    expect(d.run.state.work).toMatchObject({ dirty: 0, commit: SHA });
    expect(runStatus(d.run.state)).toBe('ended');
    // the same key again writes nothing; nothing left, a new one is refused
    await d.run.commitWork({ message: 'Keep it', by: 'dana', key: 'k1' });
    expect(d.run.state.seq).toBe(before + 1);
    await expect(d.run.commitWork({ message: 'Again' })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('takes the author the person gives; refuses when neither they nor the repository name one', async () => {
    const asked: unknown[] = [];
    const d = await run((i) => (asked.push(i.commit), { kind: 'work', dirty: 0, commit: SHA }), { author: undefined });
    await expect(d.run.commitWork({ message: 'Keep it' })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('name no author') as string });
    await d.run.commitWork({ message: 'Keep it', author });
    expect(asked).toEqual([{ message: 'Keep it', author }]);
  });

  it('a commit that fails, or an answer that breaks the contract, writes nothing and says why', async () => {
    const failing = await run(() => {
      throw new Error('git said no');
    });
    const seq = failing.run.state.seq;
    await expect(failing.run.commitWork({ message: 'Keep it' })).rejects.toMatchObject({ code: 'refused', message: 'The commit was not made: git said no' });
    expect(failing.run.state.seq).toBe(seq);
    const odd = await run(() => ({ kind: 'files' }));
    await expect(odd.run.commitWork({ message: 'Keep it' })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining("broke its contract") as string });
  });

  it('a run that has not started or not ended takes no commit of its work', async () => {
    const fresh = runWith('rx', { log: new MemLog(), workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await fresh.open();
    await expect(fresh.commitWork({ message: 'Keep it' })).rejects.toMatchObject({ code: 'conflict', message: 'The run has not started.' });
    const halted = await drive(planOf([script('s', { fail: { halt: true } })], [['s']]), (i) => (i.kind === 'script' ? { kind: 'script', passed: false, output: 'no' } : undefined));
    expect(runStatus(halted.run.state)).toBe('halted');
    await expect(halted.run.commitWork({ message: 'Keep it' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('has not ended') as string });
  });
});

describe("FlowBench's run files on a branch of the run (ADR-0049 amendment 2)", () => {
  const SHA = 'a'.repeat(40);
  const REMOVED = 'd'.repeat(40);
  const dana = { name: 'Dana Q', email: 'dana@example.com' };
  const tracked = (branch: string) => ({ branch, commit: SHA, paths: ['.work/engine/fb.sh', '.work/runs/r1/plan.md', '.work/run.env', '.work/.gitignore'] });

  it('a turn that left them on its branch halts its own step; the only way on takes them off as the person, and its turn stands', async () => {
    const asked: EffectInput[] = [];
    let turns = 0;
    const d = await drive(planOf([agent('a'), agent('b')], [['a'], ['b']]), (i, files) => {
      if (i.kind === 'work' && i.untrack) return (asked.push(i), { kind: 'work', dirty: 0, commit: REMOVED });
      if (i.kind !== 'turn' || i.inst !== 'main:a') return undefined;
      turns++;
      files.set('out/a.md', 1);
      return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's-a', hashes: { 'out/a.md': '1' }, tracked: tracked('run/1') };
    });
    const st = present(d.run.state.insts.get('main:a'), 'step a');
    const h = present(st.halt, 'its halt');
    expect(h).toMatchObject({ kind: 'worker', why: "a-a committed FlowBench's run files to the run's branch (commit aaaaaaa: .work/engine/fb.sh, .work/runs/r1/plan.md, .work/run.env, …).", tracked: tracked('run/1') });
    expect(haltActions(d.run.state, st)).toEqual([{ action: 'untrack', note: 'none' }]);
    await expect(d.run.resumeHalt({ halt: h.id, action: 'untrack', note: 'go' })).rejects.toMatchObject({ code: 'invalid' });
    await d.run.resumeHalt({ halt: h.id, action: 'untrack', author: dana, by: 'dana', key: 'u1' });
    await d.settle();
    expect(asked).toEqual([{ kind: 'work', untrack: { branch: 'run/1', author: dana } }]);
    const resumed = d.log.runs.get('r1')?.find((e) => e.type === 'HaltResumed');
    expect(resumed).toMatchObject({ action: 'untrack', commit: REMOVED, author: dana, by: 'dana' });
    expect(turns).toBe(1);
    expect(d.run.state.ended?.result).toBe('success');
    // the same key again: answered, nothing more
    const seq = d.run.state.seq;
    await d.run.resumeHalt({ halt: h.id, action: 'untrack', key: 'u1' });
    expect(d.run.state.seq).toBe(seq);
  });

  it('an effect a worker stopped on them (a worktree, an integration, the mirror) halts naming the branch, and is asked again once they are off', async () => {
    let worktrees = 0;
    const d = await drive(planOf([agent('a', { worktree: true })], [['a']]), (i) => {
      if (i.kind === 'worktree' && ++worktrees === 1) throw new RunFilesOnBranch(tracked('run/1'));
      return i.kind === 'work' && i.untrack ? { kind: 'work', dirty: 0, commit: REMOVED } : undefined;
    });
    const h = present(d.run.state.insts.get('main:a')?.halt, 'the halt');
    expect(h.why).toBe("FlowBench's run files are committed to run/1 (commit aaaaaaa: .work/engine/fb.sh, .work/runs/r1/plan.md, .work/run.env, …), so the run cannot go on there.");
    expect(h.tracked?.branch).toBe('run/1');
    await d.run.resumeHalt({ halt: h.id, action: 'untrack' });
    await d.settle();
    expect(worktrees).toBe(2);
    expect(d.run.state.ended?.result).toBe('success');
    expect(new RunFilesOnBranch({ branch: 'b', commit: SHA, paths: ['.work/x'] }).message).toBe("FlowBench's run files are committed to b (commit aaaaaaa: .work/x).");
  });

  it('a removal that fails, or an answer that breaks the contract, writes nothing and says why', async () => {
    const make = (answer: () => EffectResult) =>
      drive(planOf([agent('a')], [['a']]), (i) => {
        if (i.kind === 'work' && i.untrack) return answer();
        return i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': '1' }, tracked: { ...tracked('run/1'), paths: ['.work/x'], more: 3 } } : undefined;
      });
    const failing = await make(() => {
      throw new Error('git said no');
    });
    const h = present(failing.run.state.insts.get('main:a')?.halt, 'the halt');
    expect(h.why).toContain('(commit aaaaaaa: .work/x, …)');
    const seq = failing.run.state.seq;
    await expect(failing.run.resumeHalt({ halt: h.id, action: 'untrack' })).rejects.toMatchObject({ code: 'refused', message: 'The run files were not taken off run/1: git said no' });
    expect(failing.run.state.seq).toBe(seq);
    const odd = await make(() => ({ kind: 'files' }));
    await expect(odd.run.resumeHalt({ halt: haltOf(odd.run.state, 'main:a'), action: 'untrack' })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('broke its contract') as string });
    const none = await make(() => ({ kind: 'work', dirty: 0 }));
    await expect(none.run.resumeHalt({ halt: haltOf(none.run.state, 'main:a'), action: 'untrack' })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('named no commit') as string });
  });
});

describe('the run checkout stays on the run branch (ADR-0049 amendment 3)', () => {
  const RUN = PIN.place.branch;
  const head = (branch?: string) => ({ commit: 'c'.repeat(40), ...(branch !== undefined ? { branch } : {}) });

  it('a turn that left the run checkout on another branch halts its own step; the only way on puts it back and asks the step again, from its brief', async () => {
    const asked: EffectInput[] = [];
    let turns = 0;
    const d = await drive(planOf([agent('a'), agent('b')], [['a'], ['b']]), (i, files) => {
      if (i.kind === 'work' && i.rebranch) return (asked.push(i), { kind: 'work', branch: RUN, dirty: 0 });
      if (i.kind !== 'turn' || i.inst !== 'main:a') return undefined;
      turns++;
      files.set('out/a.md', turns);
      const off = turns === 1 ? { head: head('tests/x'), offBranch: { expected: RUN, on: 'tests/x', commits: 2 } } : { head: head(RUN) };
      return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: `s-a${String(turns)}`, hashes: { 'out/a.md': String(turns) }, ...off };
    });
    const st = present(d.run.state.insts.get('main:a'), 'step a');
    const h = present(st.halt, 'its halt');
    expect(h).toMatchObject({ kind: 'worker', why: `a ended with the run checkout on tests/x, not on the run branch ${RUN}. tests/x holds 2 commits ${RUN} does not; it is left as it is.`, offBranch: { expected: RUN, on: 'tests/x', commits: 2 } });
    expect(d.run.state.insts.get('main:b')).toBeUndefined();
    expect(haltActions(d.run.state, st)).toEqual([{ action: 'rebranch', note: 'none' }]);
    await expect(d.run.resumeHalt({ halt: h.id, action: 'retry' })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('goes on by rebranch') as string });
    await expect(d.run.resumeHalt({ halt: h.id, action: 'rebranch', note: 'go' })).rejects.toMatchObject({ code: 'invalid' });
    await d.run.resumeHalt({ halt: h.id, action: 'rebranch', by: 'dana', key: 'r1' });
    await d.settle();
    expect(asked).toEqual([{ kind: 'work', rebranch: { branch: RUN } }]);
    expect(d.log.runs.get('r1')?.find((e) => e.type === 'HaltResumed')).toMatchObject({ action: 'rebranch', by: 'dana' });
    // asked again, afresh: its work off the branch is not on the run branch, so it does not stand
    expect(turns).toBe(2);
    const second = d.seen.filter((i) => i.kind === 'turn' && i.inst === 'main:a');
    expect(second[1]).toMatchObject({ fresh: true });
    expect(second[1]).not.toHaveProperty('session');
    expect(d.run.state.ended?.result).toBe('success');
    const seq = d.run.state.seq;
    await d.run.resumeHalt({ halt: h.id, action: 'rebranch', key: 'r1' });
    expect(d.run.state.seq).toBe(seq);
  });

  it("the engine reads it from the result's head too; on no branch it says so; a log with no head halts nothing", async () => {
    const at = (h: ReturnType<typeof head> | undefined) =>
      drive(planOf([agent('a')], [['a']]), (i, files) => {
        if (i.kind !== 'turn') return undefined;
        files.set('out/a.md', 1);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': '1' }, ...(h !== undefined ? { head: h } : {}) };
      });
    const other = await at(head('feature/y'));
    expect(present(other.run.state.insts.get('main:a')?.halt, 'the halt')).toMatchObject({ why: `a ended with the run checkout on feature/y, not on the run branch ${RUN}.`, offBranch: { expected: RUN, on: 'feature/y' } });
    const detached = await at(head());
    expect(present(detached.run.state.insts.get('main:a')?.halt, 'the halt')).toMatchObject({ why: `a ended with the run checkout on no branch, not on the run branch ${RUN}.`, offBranch: { expected: RUN } });
    expect((await at(head(RUN))).run.state.ended?.result).toBe('success');
    expect((await at(undefined)).run.state.ended?.result).toBe('success');
  });

  it('a script or a check that left it there halts its step, whatever it answered', async () => {
    const s = await drive(planOf([script('s')], [['s']]), (i) => (i.kind === 'script' ? { kind: 'script', passed: true, output: 'ok', head: head('tests/s') } : undefined));
    expect(present(s.run.state.insts.get('main:s')?.halt, 'the halt')).toMatchObject({ kind: 'worker', offBranch: { expected: RUN, on: 'tests/s' } });
    const c = await drive(planOf([agent('a', { brief: { text: 'Do a.', outputs: ['out/a.md'], checks: [{ name: 'lint', script: 'lint.sh', args: [] }], params: [] } })], [['a']]), (i) =>
      i.kind === 'check' ? { kind: 'check', passed: true, output: '', head: head(RUN), offBranch: { expected: RUN, on: 'tests/c', commits: 0 } } : undefined,
    );
    const h = present(c.run.state.insts.get('main:a')?.halt, 'the halt');
    expect(h).toMatchObject({ kind: 'worker', why: `a ended with the run checkout on tests/c, not on the run branch ${RUN}.` });
    await c.run.resumeHalt({ halt: h.id, action: 'rebranch' });
    await c.settle();
    // asked again: a fresh turn, then its check
    expect(c.seen.filter((i) => i.kind === 'turn')).toHaveLength(2);
  });

  it('an effect a worker stopped on it (a commit, a worktree, an integration, the mirror) halts its step, and is asked again once the checkout is back', async () => {
    let commits = 0;
    const d = await drive(planOf([agent('a', { commit: true })], [['a']]), (i) => {
      if (i.kind === 'commit' && ++commits === 1) throw new CheckoutOffBranch({ expected: RUN, on: 'tests/x', commits: 1 });
      return i.kind === 'work' && i.rebranch ? { kind: 'work', dirty: 0 } : undefined;
    });
    const h = present(d.run.state.insts.get('main:a')?.halt, 'the halt');
    expect(h).toMatchObject({ kind: 'worker', why: `The run checkout is on tests/x, not on the run branch ${RUN}. tests/x holds 1 commit ${RUN} does not; it is left as it is.`, offBranch: { expected: RUN, on: 'tests/x', commits: 1 } });
    expect(d.seen.some((i) => i.kind === 'turn')).toBe(false);
    await d.run.resumeHalt({ halt: h.id, action: 'rebranch' });
    await d.settle();
    expect(commits).toBe(2);
    expect(d.run.state.ended?.result).toBe('success');
    expect(new CheckoutOffBranch({ expected: 'flowbench/r-w', on: 'x' }, 'worktree').message).toBe('A worktree of the run is on x, not on its branch flowbench/r-w.');
    expect(offBranchWhy({ expected: 'b', commits: 1 })).toBe('The run checkout is on no branch, not on the run branch b. Its commit holds 1 commit b does not; it is left as it is.');
  });

  describe("a step's own worktree stays on its branch too (FLOW-133)", () => {
    const WT = 'b/main:a';
    const inWt = (extra: Partial<PlanAgent> = {}) => planOf([agent('a', { worktree: true, ...extra }), agent('b')], [['a'], ['b']]);
    /** Its own worktree: put back, or left as it is and the step done again in a new one (ADR-0049 amendment 4). */
    const OWN_WAYS = [
      { action: 'rebranch', note: 'none' },
      { action: 'newWorktree', note: 'optional' },
    ];

    it('a turn that left its worktree on another branch halts its step naming both; the only way on puts it back and asks the step again', async () => {
      const asked: EffectInput[] = [];
      let turns = 0;
      const d = await drive(inWt(), (i, files) => {
        if (i.kind === 'work' && i.rebranch) return (asked.push(i), { kind: 'work', dirty: 0 });
        if (i.kind !== 'turn' || i.inst !== 'main:a') return undefined;
        turns++;
        files.set('out/a.md', turns);
        const wt = turns === 1 ? { head: head('tests/w'), offBranch: { expected: WT, on: 'tests/w', commits: 1 } } : { head: head(WT) };
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': String(turns) }, head: head(RUN), worktree: wt };
      });
      const st = present(d.run.state.insts.get('main:a'), 'step a');
      const h = present(st.halt, 'its halt');
      expect(h).toMatchObject({ kind: 'worker', why: `a ended with its worktree on tests/w, not on its branch ${WT}. tests/w holds 1 commit ${WT} does not; it is left as it is.`, offBranch: { expected: WT, on: 'tests/w', commits: 1 } });
      expect(d.seen.some((i) => i.kind === 'save' || i.kind === 'integrate')).toBe(false);
      expect(haltActions(d.run.state, st)).toEqual(OWN_WAYS);
      await d.run.resumeHalt({ halt: h.id, action: 'rebranch' });
      await d.settle();
      expect(asked).toEqual([{ kind: 'work', rebranch: { branch: WT } }]);
      // the same attempt's worktree is asked for again, then a fresh turn in it
      expect(d.seen.filter((i) => i.kind === 'worktree')).toEqual([
        { kind: 'worktree', inst: 'main:a', attempt: 1 },
        { kind: 'worktree', inst: 'main:a', attempt: 1 },
      ]);
      expect(turns).toBe(2);
      expect(d.run.state.ended?.result).toBe('success');
    });

    it("read from the worktree's head alone; detached is off too; on its branch, or a log with no worktree reading, halts nothing", async () => {
      const at = (wt: { head: ReturnType<typeof head> } | undefined) =>
        drive(inWt(), (i, files) => {
          if (i.kind !== 'turn' || i.inst !== 'main:a') return undefined;
          files.set('out/a.md', 1);
          return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': '1' }, head: head(RUN), ...(wt !== undefined ? { worktree: wt } : {}) };
        });
      const other = await at({ head: head('feature/w') });
      const h = present(other.run.state.insts.get('main:a')?.halt, 'the halt');
      expect(h).toMatchObject({ kind: 'worker', why: `a ended with its worktree on feature/w, not on its branch ${WT}.`, offBranch: { expected: WT, on: 'feature/w' } });
      expect(haltActions(other.run.state, present(other.run.state.insts.get('main:a'), 'step a'))).toEqual(OWN_WAYS);
      const detached = await at({ head: head() });
      expect(present(detached.run.state.insts.get('main:a')?.halt, 'the halt')).toMatchObject({ why: `a ended with its worktree on no branch, not on its branch ${WT}.`, offBranch: { expected: WT } });
      expect((await at({ head: head(WT) })).run.state.ended?.result).toBe('success');
      expect((await at(undefined)).run.state.ended?.result).toBe('success');
    });

    it("with both off, the run checkout's halt is the one, and the step halts once", async () => {
      const d = await drive(inWt(), (i, files) => {
        if (i.kind !== 'turn' || i.inst !== 'main:a') return undefined;
        files.set('out/a.md', 1);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': '1' }, head: head('tests/x'), worktree: { head: head('tests/w'), offBranch: { expected: WT, on: 'tests/w' } } };
      });
      expect(present(d.run.state.insts.get('main:a')?.halt, 'the halt')).toMatchObject({ why: `a ended with the run checkout on tests/x, not on the run branch ${RUN}.`, offBranch: { expected: RUN, on: 'tests/x' } });
      expect(d.log.runs.get('r1')?.filter((e) => e.type === 'Halted')).toHaveLength(1);
    });

    it('a check that left its worktree on another branch halts its step, whatever it answered', async () => {
      const d = await drive(inWt({ brief: { text: 'Do a.', outputs: ['out/a.md'], checks: [{ name: 'lint', script: 'lint.sh', args: [] }], params: [] } }), (i) =>
        i.kind === 'check' ? { kind: 'check', passed: true, output: '', head: head(RUN), worktree: { head: head('tests/c') } } : undefined,
      );
      expect(present(d.run.state.insts.get('main:a')?.halt, 'the halt')).toMatchObject({ kind: 'worker', why: `a ended with its worktree on tests/c, not on its branch ${WT}.`, offBranch: { expected: WT, on: 'tests/c' } });
    });
  });

  describe('or the step starts again in a new worktree (ADR-0049 amendment 4, FLOW-136)', () => {
    /** A worker whose worktree (and the save in it) names the attempt, so each try's branch is its own. */
    const byTry = (i: EffectInput): EffectResult | undefined => {
      if (i.kind === 'worktree') return { kind: 'worktree', dir: `/wt/${i.inst}-a${String(i.attempt)}`, branch: `b/${i.inst}-a${String(i.attempt)}` };
      if (i.kind === 'save') return { kind: 'save', branch: `b${i.cwd.slice('/wt'.length)}` };
      return undefined;
    };
    const turnIn = (dir: string, off: boolean, n: number, files: Map<string, number>, out = 'out/a.md'): EffectResult => {
      files.set(out, n);
      const branch = `b${dir.slice('/wt'.length)}`;
      const wt = off ? { head: head('tests/w'), offBranch: { expected: branch, on: 'tests/w', commits: 1 } } : { head: head(branch) };
      return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { [out]: String(n) }, head: head(RUN), worktree: wt };
    };
    const integrated = (seen: readonly EffectInput[]) => seen.flatMap((i) => (i.kind === 'integrate' ? [i.branches] : []));

    it('the next attempt gets a new worktree from the run branch; only its branch is integrated, the note reaches its fresh turn, and a later loop numbers on from there', async () => {
      let turns = 0;
      let checks = 0;
      const plan = planOf(
        [
          agent('a', { worktree: true }),
          { id: 'c', key: 'main.c', name: 'Check', kind: 'check', script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'halt' } } },
        ],
        [['a'], ['c']],
      );
      const d = await drive(plan, (i, files) => {
        if (i.kind === 'turn' && i.inst === 'main:a') return turnIn(present(i.cwd, 'its worktree'), ++turns === 1, turns, files);
        if (i.kind === 'script' && i.inst === 'main:c') return { kind: 'script', passed: ++checks > 1, output: '' };
        return byTry(i);
      });
      const st = present(d.run.state.insts.get('main:a'), 'step a');
      const h = present(st.halt, 'its halt');
      expect(h.offBranch).toEqual({ expected: 'b/main:a-a1', on: 'tests/w', commits: 1 });
      expect(haltActions(d.run.state, st)).toEqual([
        { action: 'rebranch', note: 'none' },
        { action: 'newWorktree', note: 'optional' },
      ]);
      await d.run.resumeHalt({ halt: h.id, action: 'newWorktree', note: 'Stay on your own branch.', by: 'dana' });
      await d.settle();
      expect(d.log.runs.get('r1')?.find((e) => e.type === 'HaltResumed')).toMatchObject({ action: 'newWorktree', note: 'Stay on your own branch.', by: 'dana' });
      // no worker put anything back: try 1's worktree is left as it is
      expect(d.seen.some((i) => i.kind === 'work' && i.rebranch !== undefined)).toBe(false);
      expect(d.seen.filter((i) => i.kind === 'worktree')).toEqual([
        { kind: 'worktree', inst: 'main:a', attempt: 1 },
        { kind: 'worktree', inst: 'main:a', attempt: 2 },
        { kind: 'worktree', inst: 'main:a', attempt: 3 },
      ]);
      // try 2 is a fresh turn from its brief in the new worktree, told the note once
      const tries = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
      expect(tries.map((t) => t.cwd)).toEqual(['/wt/main:a-a1', '/wt/main:a-a2', '/wt/main:a-a3']);
      expect(tries[1]).toMatchObject({ fresh: true });
      expect(tries[1]).not.toHaveProperty('session');
      expect(present(tries[1], 'try 2').prompt).toMatch(/\n\nStay on your own branch\.$/);
      expect(present(tries[2], 'try 3').prompt).not.toContain('Stay on your own branch.');
      // try 1's branch is never merged; the loop's try after it is 3, not 2 again
      expect(integrated(d.seen)).toEqual([['b/main:a-a2'], ['b/main:a-a3']]);
      expect(d.run.state.attempts.get('main:a')).toBe(3);
      expect(d.run.state.ended?.result).toBe('success');
    });

    it('an item of a step over items starts again in a new worktree; its parent integrates only the new branch', async () => {
      let first = true;
      const d = await drive(planOf([agent('a', { worktree: true, items: { list: 'l.md', max: 2, first: false }, brief: { text: 'Do {line}.', outputs: ['out/a-{item}.md'], checks: [], params: [] } })], [['a']]), (i, files) => {
        if (i.kind === 'list') return { kind: 'list', lines: ['- x', '- y'] };
        if (i.kind === 'turn' && i.inst === 'main:a#1') {
          const off = first;
          first = false;
          return turnIn(present(i.cwd, 'its worktree'), off, 1, files, 'out/a-1.md');
        }
        return byTry(i);
      });
      const item = present(d.run.state.insts.get('main:a#1'), 'item 1');
      const h = present(item.halt, 'its halt');
      expect(h.offBranch?.expected).toBe('b/main:a#1-a1');
      expect(haltActions(d.run.state, item)).toEqual([
        { action: 'rebranch', note: 'none' },
        { action: 'newWorktree', note: 'optional' },
      ]);
      expect(integrated(d.seen)).toEqual([]);
      await d.run.resumeHalt({ halt: h.id, action: 'newWorktree' });
      await d.settle();
      expect(d.seen.filter((i) => i.kind === 'worktree' && i.inst === 'main:a#1').map((i) => (i.kind === 'worktree' ? i.attempt : 0))).toEqual([1, 2]);
      expect(integrated(d.seen)).toEqual([['b/main:a#1-a2', 'b/main:a#2-a1']]);
      expect(integrated(d.seen).flat()).not.toContain('b/main:a#1-a1');
      expect(d.run.state.ended?.result).toBe('success');
    });

    it('is no way on from a run checkout off its branch, nor from any other halt: the command is invalid', async () => {
      const off = await drive(planOf([agent('a', { worktree: true })], [['a']]), (i, files) => {
        if (i.kind !== 'turn') return byTry(i);
        files.set('out/a.md', 1);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': '1' }, head: head('tests/x'), worktree: { head: head('b/main:a-a1') } };
      });
      const st = present(off.run.state.insts.get('main:a'), 'step a');
      expect(st.halt?.offBranch?.expected).toBe(RUN);
      expect(haltActions(off.run.state, st)).toEqual([{ action: 'rebranch', note: 'none' }]);
      await expect(off.run.resumeHalt({ halt: haltOf(off.run.state, 'main:a'), action: 'newWorktree' })).rejects.toMatchObject({ code: 'invalid', message: 'This halt goes on by rebranch, not newWorktree.' });
      const plain = await drive(planOf([agent('a', { worktree: true })], [['a']]), (i) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': null } } : byTry(i)));
      await expect(plain.run.resumeHalt({ halt: haltOf(plain.run.state, 'main:a'), action: 'newWorktree' })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('not newWorktree') as string });
    });
  });

  it('a switch back that fails, or an answer that breaks the contract, writes nothing and says why', async () => {
    const make = (answer: () => EffectResult) =>
      drive(planOf([agent('a')], [['a']]), (i) => {
        if (i.kind === 'work' && i.rebranch) return answer();
        return i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: { 'out/a.md': '1' }, head: head('tests/x') } : undefined;
      });
    const failing = await make(() => {
      throw new Error('The checkout has uncommitted changes (a.md).');
    });
    const seq = failing.run.state.seq;
    await expect(failing.run.resumeHalt({ halt: haltOf(failing.run.state, 'main:a'), action: 'rebranch' })).rejects.toMatchObject({ code: 'refused', message: `The checkout was not put back on ${RUN}: The checkout has uncommitted changes (a.md).` });
    expect(failing.run.state.seq).toBe(seq);
    const odd = await make(() => ({ kind: 'files' }));
    await expect(odd.run.resumeHalt({ halt: haltOf(odd.run.state, 'main:a'), action: 'rebranch' })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('broke its contract') as string });
  });
});

describe('how a run ends, said from what the repository holds', () => {
  const ending = async (work: EffectResult) => {
    const plan = planOf([], []);
    const end = plan.workflows['main']?.steps['end'];
    if (end?.kind === 'end') end.deliver = 'Open a pull request.';
    const d = await drive(plan, (i) => (i.kind === 'work' ? work : undefined));
    return present(d.run.state.ended, 'the end').notice;
  };
  it('names the branch and its commits, and what the workflow asks to deliver', async () => {
    expect(await ending({ kind: 'work', branch: 'run/1', commits: 2, dirty: 0 })).toBe('End: the run is finished (success). Its work is on the branch run/1 (2 commits). The workflow asks: "Open a pull request." Publishing it is yours, with whatever tool your repository uses.');
  });
  it('says one commit, and files left uncommitted', async () => {
    expect(await ending({ kind: 'work', branch: 'run/1', commits: 1, dirty: 1 })).toMatch(/\(1 commit\); 1 changed file is left uncommitted/);
  });
  it('says when nothing was committed', async () => {
    expect(await ending({ kind: 'work', branch: 'run/1', commits: 0, dirty: 2 })).toMatch(/Nothing was committed on the branch run\/1; 2 changed files are left uncommitted/);
  });
  it('names the branch when the count is unknown', async () => {
    expect(await ending({ kind: 'work', branch: 'run/1', dirty: 0 })).toMatch(/Its branch is run\/1\./);
  });
  it('says what is uncommitted when there is no branch', async () => {
    expect(await ending({ kind: 'work', dirty: 3 })).toMatch(/\(success\)\. 3 changed files are left uncommitted in the run's checkout\./);
  });
  it('says only that it finished when the workflow reached no End', async () => {
    const plan = planOf([], []);
    const main = plan.workflows['main'];
    if (main) {
      main.stages = [['start']];
      delete main.steps['end'];
    }
    const d = await drive(plan);
    expect(d.run.state.ended).toEqual({ result: 'done', notice: 'The run is finished.' });
  });
});

describe('an agent step halts, naming why', () => {
  it('when its turn stops for a reason other than ending its turn', async () => {
    const d = await drive(planOf([agent('a')], [['a']]), (i) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'max_tokens', last: '', hashes: {} } : undefined));
    expect(why(d, 'main:a')).toBe('a-a ran out of room for its answer');
  });
  it('when the stop reason is one ACP does not name', async () => {
    const d = await drive(planOf([agent('a')], [['a']]), (i) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'cancelled', last: '', hashes: {} } : undefined));
    expect(why(d, 'main:a')).toBe('a-a stopped (cancelled)');
  });
  it('when its turn ended with an error', async () => {
    const d = await drive(planOf([agent('a')], [['a']]), (i) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: '', error: 'The model is not available.', hashes: {} } : undefined));
    expect(why(d, 'main:a')).toBe('The model is not available.');
  });
  it('before any work, when a repository value its brief needs is not set', async () => {
    const d = await drive(planOf([agent('a', { brief: { ...noOutputs, text: 'Use {param:jira}.', params: [{ name: 'jira' }] } })], [['a']]));
    expect(why(d, 'main:a')).toBe('jira is not set for this repository.');
    expect(d.seen.some((i) => i.kind === 'snapshot')).toBe(false);
  });
  it('fills a set repository value, and drops an optional one nobody set (E17)', async () => {
    const d = await drive(planOf([agent('a', { brief: { ...noOutputs, text: 'Use {param:jira} {param:extra}.', params: [{ name: 'jira' }, { name: 'extra', optional: true }] } })], [['a']]), undefined, { jira: 'PROJ' });
    const turn = d.seen.find((i) => i.kind === 'turn');
    expect(turn?.kind === 'turn' ? turn.prompt : '').toBe('Use PROJ .');
  });
  it('gives the worker the files its agent reads that name settings, with the plain values, and its prompt unchanged (ADR-0041)', async () => {
    const d = await drive(planOf([agent('a', { fills: ['.claude/agents/a.md'], brief: { ...noOutputs, text: 'Do a.', params: [{ name: 'jira' }, { name: 'extra', optional: true }] } })], [['a']]), undefined, { jira: 'PROJ' });
    const turn = d.seen.find((i) => i.kind === 'turn');
    expect(turn).toMatchObject({ prompt: 'Do a.', fill: { files: ['.claude/agents/a.md'], params: { jira: 'PROJ', extra: '' } } });
  });
  it('fills nothing for a step whose files name no setting', async () => {
    const d = await drive(planOf([agent('a', { brief: { ...noOutputs, text: 'Use {param:jira}.', params: [{ name: 'jira' }] } })], [['a']]), undefined, { jira: 'PROJ' });
    expect(d.seen.find((i) => i.kind === 'turn')).not.toHaveProperty('fill');
  });
  it('when a worker could not do its part', async () => {
    const d = await drive(planOf([agent('a')], [['a']]), (i) => {
      if (i.kind === 'snapshot') throw new Error('The disk is full.');
      return undefined;
    });
    expect(why(d, 'main:a')).toBe('The disk is full.');
  });
  it('at once when its check fails and prints nothing: the engine has no words of its own to send back (F1)', async () => {
    const plan = planOf([agent('a', { brief: { text: 'Do a.', outputs: ['out/a.md'], checks: [{ name: 'lint', script: 'lint.sh', args: [] }], params: [] } })], [['a']]);
    plan.policy = { checkTries: 1 };
    const d = await drive(plan, (i) => (i.kind === 'check' ? { kind: 'check', passed: false, output: ' \n' } : undefined));
    expect(why(d, 'main:a')).toBe('The check lint failed and printed nothing, so there is nothing to send back to a-a.');
    expect(d.seen.filter((i) => i.kind === 'turn')).toHaveLength(1);
  });
});

describe('item steps', () => {
  it('halt when the list is not there', async () => {
    const d = await drive(planOf([agent('a', { items: { list: 'l.md', max: 1, first: false } })], [['a']]), (i) => (i.kind === 'list' ? { kind: 'list', lines: null } : undefined));
    expect(why(d, 'main:a')).toBe('The list l.md is not there.');
  });
  it('halt when the list has no items', async () => {
    const d = await drive(planOf([agent('a', { items: { list: 'l.md', max: 1, first: false } })], [['a']]), (i) => (i.kind === 'list' ? { kind: 'list', lines: [] } : undefined));
    expect(why(d, 'main:a')).toBe('The list l.md has no items.');
  });
  it('halt when the list is longer than a step may run (F8, bound B3), and run once it is shorter', async () => {
    let lines = Array.from({ length: PLAN_LIMITS.items + 1 }, (_, i) => `- ${String(i)}`);
    const d = await drive(planOf([agent('a', { brief: { text: 'Do {line}.', outputs: [], checks: [], params: [] }, items: { list: 'l.md', max: 1, first: false } })], [['a']]), (i) => (i.kind === 'list' ? { kind: 'list', lines } : undefined));
    expect(why(d, 'main:a')).toBe(`The list l.md has more than ${String(PLAN_LIMITS.items)} items, the most one step runs.`);
    expect(d.seen.find((i) => i.kind === 'list')).toMatchObject({ max: PLAN_LIMITS.items });
    expect(d.run.state.faulted).toBeUndefined();
    lines = lines.slice(0, 2);
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'retry' });
    await d.run.settled();
    expect(d.run.state.ended?.result).toBe('success');
  });
  it('runs a list of the most items a step may run without a fault (F8)', async () => {
    const d = await drive(planOf([agent('a', { brief: { text: 'Do {line}.', outputs: [], checks: [], params: [] }, items: { list: 'l.md', max: 100, first: false } })], [['a']]), (i) => (i.kind === 'list' ? { kind: 'list', lines: Array.from({ length: PLAN_LIMITS.items }, (_, n) => `- ${String(n)}`) } : undefined));
    expect(d.run.state.faulted).toBeUndefined();
    expect(d.run.state.ended?.result).toBe('success');
  }, 60_000);
  it('in worktrees, merge every item\'s branch when all are done', async () => {
    const d = await drive(planOf([agent('a', { worktree: true, items: { list: 'l.md', max: 2, first: false } })], [['a']]));
    const merge = d.seen.find((i) => i.kind === 'integrate' && i.inst === 'main:a');
    expect(merge?.kind === 'integrate' ? merge.branches.length : 0).toBe(5);
    expect(d.run.state.ended?.result).toBe('success');
  });
  it('name at most three conflicting files and count the rest', async () => {
    const d = await drive(planOf([agent('a', { worktree: true })], [['a']]), (i) => (i.kind === 'integrate' ? { kind: 'integrate', ok: false, branch: 'b/a', files: ['1.ts', '2.ts', '3.ts', '4.ts', '5.ts'] } : undefined));
    expect(why(d, 'main:a')).toMatch(/^a conflicts with work merged since it began in 1\.ts, 2\.ts, 3\.ts and 2 more\./);
  });
});

describe('script and check steps', () => {
  it('a script that fails halts with the last lines it printed', async () => {
    const d = await drive(planOf([script('s', { stdout: 'out/{run}.log' })], [['s']]), (i) => (i.kind === 'script' ? { kind: 'script', passed: false, output: 'one\ntwo\n\nthree\nfour' } : undefined));
    expect(why(d, 'main:s')).toBe('two three four');
    const ran = d.seen.find((i) => i.kind === 'script');
    expect(ran?.kind === 'script' ? [ran.stdout, ran.args] : []).toEqual(['out/r1.log', ['r1']]);
  });
  it('a script that fails and prints nothing halts naming the script', async () => {
    const d = await drive(planOf([script('s')], [['s']]), (i) => (i.kind === 'script' ? { kind: 'script', passed: false, output: '' } : undefined));
    expect(why(d, 'main:s')).toBe('s.sh failed');
  });
  it('a check that passes skips the branches its route names, and a bare workflow key names nothing', async () => {
    const d = await drive(planOf([script('c', { kind: 'check', pass: { go: { skip: ['main.x', 'main'] } } }), agent('x', { brief: noOutputs })], [['c'], ['x']]));
    expect(d.run.state.insts.get('main:x')?.status).toBe('skipped');
    expect(d.run.state.ended?.result).toBe('success');
  });
  it('a check that fails with no route but halt halts', async () => {
    const d = await drive(planOf([script('c', { kind: 'check' })], [['c']]), (i) => (i.kind === 'script' ? { kind: 'script', passed: false, output: 'bad' } : undefined));
    expect(why(d, 'main:c')).toBe('bad');
  });
});

describe('nested workflows', () => {
  const sub = (result: string): PlanWf => ({
    id: 'sub',
    name: 'Sub',
    stages: [['start'], ['end']],
    steps: { start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'sub.end', name: 'End', kind: 'end', result } },
    isRoot: false,
  });
  it('run in place copy their inputs first, and halt their block when they end in failure', async () => {
    const plan = planOf([{ id: 'n', key: 'main.n', name: 'Nested', kind: 'workflow', workflow: 'sub', copyIn: [{ from: 'a.md', to: '.work/runs/{run}/in.md' }] }], [['n']], { sub: sub('failure') });
    const d = await drive(plan);
    const files = d.seen.find((i) => i.kind === 'files');
    expect(files?.kind === 'files' ? files.copy : []).toEqual([{ from: 'a.md', to: '.work/runs/r1/in.md' }]);
    expect(why(d, 'main:n')).toBe('Nested ended: failure');
  });
  it('as copies halt the copy that ends in failure', async () => {
    const plan = planOf([{ id: 'c', key: 'main.c', name: 'Copies', kind: 'workflow', workflow: 'sub', copyIn: [{ from: 'l.md', to: '.work/runs/{run}/copies/{copy}/l.md' }, { from: 'spec.md', to: '.work/runs/{run}/copies/{copy}/spec.md' }], copies: { runner: 'r', me: 'c', skill: 'sub', max: 1, first: false, gather: [], items: { list: 'l.md', max: 1, first: false }, own: '.work/runs/{run}/copies/{copy}/l.md' } }], [['c']], { sub: sub('cancelled') });
    const d = await drive(plan);
    expect(why(d, 'main:c#1')).toBe('Copies 1 ended: cancelled');
    const files = d.seen.find((i) => i.kind === 'files');
    // the copy's input is its item alone; other inputs are copied as they are
    expect(files?.kind === 'files' ? [files.write.map((w) => w.text), files.copy] : []).toEqual([['- a\n', '- a\n'], [{ from: 'spec.md', to: '.work/runs/r1/copies/1/spec.md' }]]);
  });
  it('under join: first, a copy not yet started is skipped once one is done', async () => {
    const plan = planOf([{ id: 'c', key: 'main.c', name: 'Copies', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 1, first: true, gather: [], items: { list: 'l.md', max: 1, first: true }, own: '.work/runs/{run}/copies/{copy}/l.md' } }], [['c']], { sub: sub('success') });
    const d = await drive(plan);
    expect([...d.run.state.insts.values()].filter((x) => x.id.startsWith('main:c#') && x.status === 'skipped')).toHaveLength(4);
    expect(d.run.state.ended?.result).toBe('success');
  });
  it('halt when what the copies wrote cannot be merged', async () => {
    const plan = planOf([{ id: 'c', key: 'main.c', name: 'Copies', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 2, first: false, gather: [{ out: 'all.md', tpl: 'part-{n}.md' }] } }], [['c']], { sub: sub('success') });
    const d = await drive(plan, (i) => (i.kind === 'gather' ? { kind: 'gather', ok: false } : undefined));
    expect(why(d, 'main:c')).toBe('Could not merge what the copies wrote.');
  });
});

describe('start inputs (ADR-0036)', () => {
  /** The plan with its trigger naming where its outputs go. */
  const withInputs = (): RunPlan => {
    const p = planOf([agent('a')], [['a']]);
    const main = present(p.workflows['main'], 'main');
    main.steps['start'] = { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger', inputs: [{ port: 'request', path: '.work/runs/{run}/request.md' }, { port: 'ticket', path: '.work/runs/{run}/ticket.md' }] };
    return p;
  };

  async function started(plan: RunPlan, inputs: Record<string, string>, fail = false) {
    const seen: EffectInput[] = [];
    let failing = fail;
    const workers = {
      perform: (i: EffectInput): Promise<EffectResult> => {
        seen.push(i);
        if (i.kind === 'files' && failing) {
          failing = false;
          return Promise.reject(new Error('disk full'));
        }
        // every output written
        if (i.kind === 'turn') return Promise.resolve({ kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((o) => [o, 'h1'])) });
        return Promise.resolve(plainResult(i));
      },
    };
    const run = runWith('r1', { log: new MemLog(), workers });
    await run.open();
    await run.start({ plan, ...PIN, workflow: 'main', inputs });
    await run.settled();
    return { run, seen };
  }

  it('writes each input given to the file its trigger names, before any step, as written', async () => {
    const { run, seen } = await started(withInputs(), { request: 'Add slugify.\nWith tests.' });
    expect(seen[0]).toEqual({ kind: 'files', inst: 'main:start', copy: [], write: [{ to: '.work/runs/r1/request.md', text: 'Add slugify.\nWith tests.' }] });
    expect(seen.slice(1).some((i) => i.kind === 'files')).toBe(false);
    expect(run.state.insts.get('main:start')?.status).toBe('done');
    expect(run.state.ended?.result).toBe('success');
  });

  it('writes nothing for a trigger given no input, or one whose plan names no file', async () => {
    const none = await started(withInputs(), {});
    expect(none.seen.some((i) => i.kind === 'files')).toBe(false);
    const old = await started(planOf([agent('a')], [['a']]), { request: 'x' });
    expect(old.seen.some((i) => i.kind === 'files')).toBe(false);
    expect(old.run.state.ended?.result).toBe('success');
  });

  it('inputs that cannot be written halt the run before any step; Retry writes them again', async () => {
    const { run, seen } = await started(withInputs(), { request: 'r', ticket: 't' }, true);
    expect(run.state.insts.get('main:start')).toMatchObject({ status: 'halted', halt: { why: 'disk full' } });
    expect(seen.some((i) => i.kind === 'turn')).toBe(false);
    await run.resumeHalt({ halt: haltOf(run.state, 'main:start'), action: 'retry' });
    await run.settled();
    expect(seen.filter((i) => i.kind === 'files')).toHaveLength(2);
    expect(run.state.ended?.result).toBe('success');
  });
});

describe('every halt goes on through one command (ADR-0051)', () => {
  const nothing = (i: EffectInput): EffectResult | undefined => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'No.', session: 's1', hashes: { 'out/a.md': null } } : undefined);
  const turns = (d: { seen: EffectInput[] }) => d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');

  it("an agent's own halt can be retried from its brief, the note after it, or continued in its session, which needs a note", async () => {
    let fail = true;
    const d = await drive(planOf([agent('a')], [['a']]), (i) => (fail ? nothing(i) : undefined));
    const st = present(d.run.state.insts.get('main:a'), 'a');
    expect(st.halt?.kind).toBe('step');
    expect(haltActions(d.run.state, st)).toEqual([
      { action: 'retry', note: 'optional' },
      { action: 'continue', note: 'required' },
    ]);
    const halt = haltOf(d.run.state, 'main:a');
    await expect(d.run.resumeHalt({ halt, action: 'continue' })).rejects.toThrow(/write what it should do/);
    await expect(d.run.resumeHalt({ halt, action: 'continue', note: '  ' })).rejects.toThrow(/write what it should do/);
    fail = false;
    await d.run.resumeHalt({ halt, action: 'retry', note: 'Write out/a.md this time.' });
    await d.settle();
    expect(turns(d).at(-1)).toMatchObject({ fresh: true, prompt: 'Do a.\n\nWrite out/a.md this time.' });
    expect(d.run.state.ended?.result).toBe('success');
    await expect(d.run.resumeHalt({ halt, action: 'retry' })).rejects.toThrow(/has ended/);
  });

  it('retry, the deprecated alias, is resumeHalt {action: retry} on the step\'s open halt, on the same path', async () => {
    let fail = true;
    const d = await drive(planOf([agent('a')], [['a']]), (i) => (fail ? nothing(i) : undefined));
    const halt = haltOf(d.run.state, 'main:a');
    await expect(d.run.retry({ inst: 'main:nope' })).rejects.toThrow(/No step main:nope/);
    fail = false;
    await d.run.retry({ inst: 'main:a', note: 'Write out/a.md this time.', by: 'ana', key: 'k1' });
    await d.settle();
    // who resumed it is kept, as for an answer, so their own page reads it as theirs
    expect(d.log.of('r1').filter((e) => e.type === 'HaltResumed')).toEqual([expect.objectContaining({ halt, inst: 'main:a', action: 'retry', note: 'Write out/a.md this time.', by: 'ana', key: 'k1' })]);
    expect(turns(d).at(-1)).toMatchObject({ fresh: true, prompt: 'Do a.\n\nWrite out/a.md this time.' });
    // the same key again is answered as the first time, writing nothing
    await d.run.retry({ inst: 'main:a', key: 'k1' });
    expect(d.log.of('r1').filter((e) => e.type === 'HaltResumed')).toHaveLength(1);
  });

  it('a script takes no note: nobody would read it', async () => {
    let fail = true;
    const plan = planOf([{ id: 's', key: 'main.s', name: 'Build', kind: 'script', script: 'build.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { halt: true } }], [['s']]);
    const d = await drive(plan, (i) => (i.kind === 'script' && fail ? { kind: 'script', passed: false, output: 'boom' } : undefined));
    const halt = haltOf(d.run.state, 'main:s');
    expect(haltActions(d.run.state, present(d.run.state.insts.get('main:s'), 's'))).toEqual([{ action: 'retry', note: 'none' }]);
    await expect(d.run.resumeHalt({ halt, action: 'retry', note: 'Try harder.' })).rejects.toThrow(/a note would reach nobody/);
    await expect(d.run.resumeHalt({ halt, action: 'continue', note: 'x' })).rejects.toThrow(/goes on by retry, not continue/);
    fail = false;
    await d.run.resumeHalt({ halt, action: 'retry' });
    await d.settle();
    expect(d.run.state.ended?.result).toBe('success');
  });

  it("a loop out of tries goes back once more, and the note reaches the next turn of the step it goes back to", async () => {
    const plan = planOf(
      [
        agent('a'),
        { id: 'g', key: 'main.g', name: 'Review', kind: 'gate', question: 'Good?', answers: ['approve', 'reject'], commentOn: [], show: [], routes: { approve: { go: { skip: [] } }, reject: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.g'], to: 'a', exhausted: 'halt' } } } },
      ],
      [['a'], ['g']],
    );
    const d = await drive(plan);
    const ask = () => present([...d.run.state.items.values()].find((x) => !x.answered), 'an open question');
    for (let i = 0; i < 2; i++) {
      await d.run.answer({ item: ask().id, answer: 'reject' });
      await d.settle();
    }
    const g = present(d.run.state.insts.get('main:g'), 'g');
    expect(g.halt?.kind).toBe('loop');
    expect(haltActions(d.run.state, g)).toEqual([{ action: 'retry', note: 'optional' }]);
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:g'), action: 'retry', note: 'Make it shorter.' });
    await d.settle();
    expect(turns(d).at(-1)?.prompt).toBe('Do a.\n\nMake it shorter.');
    expect(d.run.state.notes.size).toBe(0);
  });

  it('a worker that cannot do its effect halts the step as the platform\'s halt, retried like any other', async () => {
    let down = true;
    const d = await drive(planOf([agent('a')], [['a']]), (i) => {
      if (i.kind === 'turn' && down) throw new Error('The claude agent is not signed in.');
      return undefined;
    });
    const st = present(d.run.state.insts.get('main:a'), 'a');
    expect(st.halt).toMatchObject({ kind: 'worker', why: expect.stringContaining('not signed in') as string });
    down = false;
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'retry' });
    await d.settle();
    expect(d.run.state.ended?.result).toBe('success');
  });

  it('a conflict is done again, never continued', async () => {
    let conflicts = 1;
    const d = await drive(planOf([agent('a', { worktree: true })], [['a']]), (i) => (i.kind === 'integrate' && conflicts-- > 0 ? { kind: 'integrate', ok: false, branch: present(i.branches[0], 'a branch'), files: ['x.ts'] } : undefined));
    const st = present(d.run.state.insts.get('main:a'), 'a');
    expect(st.halt?.kind).toBe('conflict');
    expect(haltActions(d.run.state, st)).toEqual([{ action: 'retry', note: 'optional' }]);
    await d.run.resumeHalt({ halt: haltOf(d.run.state, 'main:a'), action: 'retry', note: 'Rebase on main first.' });
    await d.settle();
    expect(turns(d).at(-1)?.prompt).toBe('Do a.\n\nRebase on main first.');
    expect(d.run.state.ended?.result).toBe('success');
  });

  it('records where the checkout stood as each step ended and as the run ended (ADR-0059 amendment 1)', async () => {
    let n = 0;
    const at = () => ({ commit: (++n).toString(16).padStart(40, '0'), branch: 'flowbench/run' });
    let last: { commit: string; branch?: string } | undefined;
    const d = await drive(planOf([agent('a'), agent('b')], [['a'], ['b']]), (i) => {
      if (i.kind === 'turn') return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: `s-${i.inst}`, hashes: Object.fromEntries(i.outputs.map((p) => [p, 'h'])), head: (last = at()) };
      if (i.kind === 'work') return { kind: 'work', dirty: 0, head: (last = at()) };
      return undefined;
    });
    const done = d.run.events.filter((e) => e.type === 'InstanceDone');
    expect(done.find((e) => e.inst === 'main:a')?.head).toEqual({ commit: '1'.padStart(40, '0'), branch: 'flowbench/run' });
    expect(done.find((e) => e.inst === 'main:b')?.head).toEqual({ commit: '2'.padStart(40, '0'), branch: 'flowbench/run' });
    const ended = d.run.events.find((e) => e.type === 'RunEnded');
    expect(ended?.type === 'RunEnded' ? ended.head : undefined).toEqual(last);
    // the fold keeps the last one, which Continue starts from
    expect(fold(d.run.events).head).toEqual(last);
    // a step whose worker recorded nothing records nothing: never a guess
    const bare = await drive(planOf([agent('a')], [['a']]));
    expect(bare.run.events.some((e) => (e.type === 'InstanceDone' || e.type === 'RunEnded') && e.head !== undefined)).toBe(false);
    expect(bare.run.state.head).toBeUndefined();
  });
});
