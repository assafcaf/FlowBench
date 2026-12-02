/** What the engine does, case by case: each test names the rule it holds (docs/engine-spec.md). */
import type { EffectInput, EffectResult, EngineEvent } from '@flowbench/contracts';
import type { PlanWf, RunPlanContract as RunPlan } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { fold, type Run } from '../src/index.js';
import { MemLog, plainResult, present, runWith } from './support.js';
import { agent, planOf } from './plans.js';

/** A run whose workers answer at once, from `answer` (default: every output written, every check and script passes). */
async function drive(plan: RunPlan, answer: (i: EffectInput, files: Map<string, number>) => EffectResult | undefined = () => undefined) {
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
          for (const p of i.outputs) files.set(p, ++v);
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
        case 'commit':
        case 'files':
          return plainResult(i);
      }
    },
  };
  const log = new MemLog();
  const run = runWith('r1', { log, workers });
  await run.open();
  await run.start({ plan, versionHash: 'h', workflow: 'main' });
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

  it('asks the person when outputs are missing, and their answer goes into the same session', async () => {
    let first = true;
    const d = await drive(planOf([agent('a')], [['a']]), (i) => {
      if (i.kind === 'turn' && first) {
        first = false;
        return { kind: 'turn', stopReason: 'end_turn', last: 'Which file?', session: 's1', hashes: { 'out/a-1.md': null } };
      }
      return undefined;
    });
    const item = present([...d.run.state.items.values()][0], 'a question');
    expect(item.question).toBe('Which file?');
    await d.run.answer({ item: item.id, answer: 'reply', comment: 'The first one.' });
    await d.settle();
    const turns = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
    if (!turns[1]) throw new Error(d.run.events.map((e) => JSON.stringify(e).slice(0, 160)).join('\n'));
    expect(turns[1]).toMatchObject({ fresh: false, say: 'The first one.', session: 's1' });
    expect(d.run.state.ended).toBeDefined();
  });

  it('counts a missing output as the same cause however the agent words its question, and halts on the policy (E2, E6; test suite S07)', async () => {
    let n = 0;
    const d = await drive(planOf([agent('a')], [['a']]), (i) => {
      if (i.kind !== 'turn') return undefined;
      n++;
      return { kind: 'turn', stopReason: 'end_turn', last: `I could not write it (${String(n)}). Which file did you mean?`, session: 's1', hashes: { 'out/a-1.md': null } };
    });
    for (let asked = 0; asked < 10; asked++) {
      const open = [...d.run.state.items.values()].find((x) => !x.answered);
      if (!open) break;
      await d.run.answer({ item: open.id, answer: 'reply', comment: 'The one in out/.' });
      await d.settle();
    }
    // sameAsks 3: the person is asked twice; the third ending the same way halts
    expect(d.run.state.items.size).toBe(2);
    expect(n).toBe(3);
    const a = d.run.state.insts.get('main:a');
    expect(a?.status).toBe('halted');
    expect(a?.halt?.why).toMatch(/ended 3 times without writing a-1\.md/);
  });

  it('a gate that rejects goes back through its loop with the comment, then halts when out of tries; Retry gives one more', async () => {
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
    await d.run.answer({ item: ask().id, answer: 'reject', comment: 'Still long.' });
    await d.settle();
    expect(d.run.state.insts.get('main:g')).toMatchObject({ status: 'halted', halt: { why: 'Sent back once; no tries left' } });
    await d.run.retry({ inst: 'main:g', note: 'One more go.' });
    await d.settle();
    await d.run.answer({ item: ask().id, answer: 'approve' });
    await d.settle();
    expect(d.run.state.ended?.result).toBe('success');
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
    await run.start({ plan: planOf([agent('a', { brief: { text: 'Do a.', outputs: [], checks: [], params: [] } })], [['a']]), versionHash: 'h', workflow: 'main' });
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
    await run.start({ plan: planOf([agent('a')], [['a']]), versionHash: 'h', workflow: 'main' });
    await settle(run);
    await run.stop();
    await settle(run);
    expect(got).toEqual([undefined]);
    expect([...run.state.items.values()][0]?.answered?.answer).toBe('expired');
  });

  it('join: first skips an item that waits on the person once another is done, and its question expires', async () => {
    const d = await drive(planOf([agent('a', { items: { list: 'l.md', max: 2, first: true } })], [['a']]), (i) =>
      i.kind === 'turn' && i.item === '- a' ? { kind: 'turn', stopReason: 'end_turn', last: 'Which one?', session: 's', hashes: Object.fromEntries(i.outputs.map((o) => [o, null])) } : undefined,
    );
    expect(d.run.state.insts.get('main:a#1')?.status).toBe('skipped');
    expect([...d.run.state.items.values()].every((x) => x.answered)).toBe(true);
    expect(d.run.state.ended?.result).toBe('success');
  });

  it('Retry after a merge conflict does the conflicting item again, even under join: first', async () => {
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
    await d.run.retry({ inst: 'main:a' });
    await d.settle();
    expect(d.run.state.attempts.get(redo)).toBe(before + 1);
    expect(d.run.state.insts.get(redo)?.status).toBe('done');
    expect(d.run.state.ended?.result).toBe('success');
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
    const plan = planOf([{ id: 'c', key: 'main.c', name: 'Copies', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 2, first: false, gather: [], items: { list: 'l.md', max: 2, first: false } } }], [['c']], { sub });
    const d = await drive(plan);
    expect(d.run.state.ended?.result).toBe('success');
    const turns = d.seen.filter((i): i is Extract<EffectInput, { kind: 'turn' }> => i.kind === 'turn');
    expect(turns.map((t) => t.item).sort()).toEqual(['- a', '- b', '- c', '- d', '- e']);
    const taken = d.run.events.filter((e) => e.type === 'SlotTaken' && e.group === 'main:c');
    expect(taken).toHaveLength(5);
  });
});
