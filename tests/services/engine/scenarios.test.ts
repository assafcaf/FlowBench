/**
 * Regression scenarios from stress rounds 1-6 (tests/scenarios/cases), the engine-level ones,
 * as executable checks on the log. Each names its case (S01…) and the root cause it came from
 * (engine doc, "Where the holes came from"):
 *   RC1 truth in five places · RC2 control state hidden in the walk · RC3 identity as strings ·
 *   RC4 definition read from several places · RC5 effects not recorded as intents ·
 *   P   policy: the engine invented behaviour the workflow did not define.
 * App, CLI and reporting cases live in e2e/scenarios.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { checkRun, explain, watchOf, type Effect, type EffectResult, type LogEvent } from '@flowbench/testkit';
import { makeRun, missing, runOf } from '../sut.js';
import { hold, requested, untilPerson, type Held, first, last, nth } from '../support/harness.js';
import { compile, holds, ofType, scenario, type Compiled } from '../support/plans.js';

type TurnResult = Extract<EffectResult, { kind: 'turn' }>;
type TurnAsked = Extract<LogEvent, { type: 'EffectRequested' }> & { input: Extract<Effect, { kind: 'turn' }> };

/** The outputs a turn effect names (none for any other kind). */
const outputsOf = (e: Effect): string[] => (e.kind === 'turn' ? e.outputs : []);
/** A turn that wrote every output it was asked for. */
const turnDone = (e: Effect, extra: Partial<TurnResult> = {}): TurnResult => ({ kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(outputsOf(e).map((p) => [p, `v1:${p}`])), ...extra });

/** Answer whatever asks, with this policy, until the run ends or `stop` holds. */
async function play(h: Held, o: { gate?: (inst: string, n: number) => { answer: string; comment?: string }; question?: string; retry?: boolean; stop?: (h: Held) => boolean; limit?: number } = {}) {
  const asked = new Map<string, number>();
  for (let i = 0; i < (o.limit ?? 3000); i++) {
    if (o.stop?.(h) || h.open().ended !== undefined) return;
    const op = h.open();
    if (op.items.length) {
      const q = nth(op.items, 0, 'one');
      const n = (asked.get(q.inst) ?? 0) + 1;
      asked.set(q.inst, n);
      if (q.kind === 'gate') await h.run.answer({ item: q.item, ...(o.gate?.(q.inst, n) ?? { answer: 'approve' }) });
      else await h.run.answer({ item: q.item, answer: o.question ?? 'Yes, go on.' });
      await h.settle();
      continue;
    }
    if (op.halted.length && o.retry) {
      // a note where a step that works next takes one (an agent); a script takes none
      const inst = nth(op.halted, 0, 'one');
      await h.resume(inst, 'Try again.').catch((e: unknown) => (e instanceof Error && 'code' in e && e.code === 'invalid' ? h.resume(inst) : Promise.reject(e instanceof Error ? e : new Error(String(e)))));
      await h.settle();
      continue;
    }
    if (!h.world.step()) return;
    await h.settle();
  }
}

/**
 * The repetition cap (spec §4, policy.sameAsks = N): the agent may end the same way N times in a row.
 * The first N-1 go to the person as questions; the Nth halts the step instead of asking again.
 * Counted on the halted instance alone, between its first question and the halt.
 */
const turns = (events: readonly LogEvent[], inst: RegExp): TurnAsked[] => ofType(events, 'EffectRequested').filter((e): e is TurnAsked => e.input.kind === 'turn' && inst.test(e.input.inst));
const promptOf = (e: TurnAsked): string => `${e.input.prompt}\n${e.input.say ?? ''}`;

describe.skipIf(!makeRun)(`regression scenarios (engine)${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  const M = runOf;
  const mini = scenario('mini');

  it('S01 (RC1): a gate’s reject comment reaches the looped-back agent word for word', async () => {
    const h = await hold(M, mini, { override: (e) => (e.kind === 'turn' ? turnDone(e) : undefined) });
    const comment = 'Make it about pears, and say why “pears” — 3 lines max.';
    await play(h, { gate: (_, n) => (n === 1 ? { answer: 'reject', comment } : { answer: 'approve' }) });
    expect(h.open().ended).toBe('success');
    const ts = turns(h.events(), /:write$/);
    expect(ts.length).toBe(2);
    expect(promptOf(nth(ts, 1, 'one'))).toContain(comment);
    expect(promptOf(nth(ts, 0, 'one'))).not.toContain(comment);
    holds(mini, h.events());
  });

  it('S02 (P): Retry on an exhausted gate loop gives exactly one more try, and carries its note', async () => {
    const h = await hold(M, mini, { override: (e) => (e.kind === 'turn' ? turnDone(e) : undefined) });
    await play(h, { gate: () => ({ answer: 'reject', comment: 'Still wrong.' }), stop: (x) => x.open().halted.length > 0 });
    const halt = first(h.open().halted, 'a halted step');
    expect(halt, 'the loop runs out of tries and halts').toBeDefined();
    const back = ofType(h.events(), 'LoopWentBack');
    expect(back.length).toBe(nth(back, 0, 'one').max);
    expect(last(ofType(h.events(), 'Halted'), 'one').loop).toBeDefined();
    await h.resume(halt, 'Last chance: keep it short.');
    await h.settle();
    const after = last(ofType(h.events(), 'LoopWentBack'), 'one');
    expect(after).toMatchObject({ count: 1 });
    await play(h, { gate: () => ({ answer: 'reject', comment: 'No.' }), stop: (x) => x.open().halted.length > 0 });
    expect(turns(h.events(), /:write$/).some((t) => promptOf(t).includes('Last chance: keep it short.'))).toBe(true);
    holds(mini, h.events());
  });

  it('S06 (P): a looped fan-out item whose output is already there finishes without asking anyone', async () => {
    const c = scenario('stress');
    let checks = 0;
    const h = await hold(M, c, {
      items: [2, 2],
      override: (e, w) => {
        if (e.kind === 'turn') {
          // every writer writes on its first try; on the loop's try it finds nothing to change
          const again = e.outputs.every((p) => w.files.has(p));
          for (const p of e.outputs) if (!again) w.files.set(p, 1);
          return { kind: 'turn', stopReason: 'end_turn', last: again ? 'Nothing to change.' : 'Done.', hashes: Object.fromEntries(e.outputs.map((p) => [p, w.files.has(p) ? '1' : null])) };
        }
        if (e.kind === 'snapshot') return { kind: 'snapshot', hashes: Object.fromEntries(e.paths.map((p) => [p, w.files.has(p) ? '1' : null])) };
        if (e.kind === 'script' && e.check) return { kind: 'script', passed: ++checks > 1, output: 'note 1 is too short', report: 'note 1 is too short' };
        return undefined;
      },
    });
    await play(h);
    const questions = ofType(h.events(), 'AskedPerson').filter((q) => q.kind === 'question' && /:write#/.test(q.inst));
    expect(questions.map((q) => q.question), 'no writer item is asked "ended without writing" on the loop').toEqual([]);
    expect(ofType(h.events(), 'LoopWentBack').length).toBeGreaterThan(0);
    holds(c, h.events());
  });

  it('S07 (P, E3): an agent that ends without its output, asking in new words each time, halts at once naming the output; its words ask nothing', async () => {
    // decision E3: an agent asks only by writing its question file anew, never by how its reply reads,
    // so words cannot go round in circles; a missing output halts the step, naming it
    let n = 0;
    const h = await hold(M, mini, { override: (e) => (e.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: `I could not write it (${String(++n)}). Which file did you mean?`, hashes: Object.fromEntries(e.outputs.map((p) => [p, null])) } : undefined) });
    await play(h, { stop: (x) => x.open().halted.length > 0, limit: 200 });
    const inst = nth(h.open().halted, 0, 'one');
    expect(ofType(h.events(), 'AskedPerson').filter((q) => q.kind === 'question'), 'words alone ask nothing').toEqual([]);
    expect(turns(h.events(), /main:write/), 'one turn, then the halt').toHaveLength(1);
    expect(last(ofType(h.events(), 'Halted').filter((x) => x.inst === inst), 'a halt').why).toContain('note.md');
  });

  it('S07 (E3): the same question file is asked once; written again unchanged it asks nothing, so the step cannot go round', async () => {
    // the plan lets the step ask through a question file; the agent writes the same question every turn
    const plan = structuredClone(mini.plan);
    const wf = plan.workflows[mini.workflow];
    const write = wf?.steps['write'];
    if (write?.kind !== 'agent') throw new Error('mini has no agent step "write"');
    write.canAsk = true;
    write.brief.question = '.work/runs/{run}/question.md';
    const h = await hold(M, mini, { plan, override: (e) => (e.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Which file did you mean?', hashes: Object.fromEntries(e.outputs.map((p) => [p, p.endsWith('question.md') ? 'the-same-question' : null])) } : undefined) });
    await play(h, { question: 'note.md, as the brief says.', stop: (x) => x.open().halted.length > 0, limit: 200 });
    const asks = ofType(h.events(), 'AskedPerson').filter((q) => q.kind === 'question');
    expect(asks, 'asked once').toHaveLength(1);
    expect(first(asks, 'the question').show, 'the file is shown beside the reply').toEqual([expect.stringMatching(/question\.md$/)]);
    expect(h.open().halted, 'then it halts on the missing output').toHaveLength(1);
    holds({ ...mini, plan }, h.events());
  });

  it('S09 (P, RC5): a merge conflict halts naming the files; nothing is redone until Retry; Retry redoes it on the run branch', async () => {
    const c = scenario('feature-lab-v8');
    let conflicts = 0;
    const h = await hold(M, c, { items: [2, 2], override: (e) => (e.kind === 'integrate' && conflicts++ === 0 ? { kind: 'integrate', ok: false, branch: e.branches[0] ?? 'fb/x', files: ['src/cart.ts', 'src/cart.test.ts'] } : e.kind === 'turn' ? turnDone(e) : undefined) });
    await play(h, { stop: (x) => x.open().halted.length > 0 });
    const halt = last(ofType(h.events(), 'Halted'), 'one');
    expect(halt.why).toContain('src/cart.ts');
    const n = h.events().length;
    await h.work();
    expect(turns(h.events().slice(n), new RegExp(halt.inst.replace(/[#/]/g, '.'))), 'no automatic redo').toEqual([]);
    await h.resume(halt.inst);
    await h.settle();
    await play(h);
    expect(h.open().ended).toBe('success');
    const redo = turns(h.events().slice(n), /implement/);
    expect(redo.length, 'Retry redoes the conflicting work').toBeGreaterThan(0);
    expect(first(redo, 'a redo').input.fresh).toBe(true);
    holds(c, h.events());
  });

  it('S10 (RC3): a halt inside a copy is reached by its own id and Retry works there', async () => {
    const c = scenario('copies');
    let refused = false;
    const h = await hold(M, c, { items: [3, 3], override: (e) => (e.kind === 'turn' && /\/each#2:write$/.test(e.inst) && !refused ? ((refused = true), { kind: 'turn', stopReason: 'refusal', last: '', hashes: {} }) : e.kind === 'turn' ? turnDone(e) : undefined) });
    await play(h, { stop: (x) => x.open().halted.length > 0 });
    const halt = first(h.open().halted, 'a halted step');
    expect(halt).toMatch(/^main\/each#2:write$/);
    await h.resume(halt);
    await h.settle();
    await play(h, { retry: true });
    expect(h.open().ended).toBe('success');
    holds(c, h.events());
  });

  it('S12 (RC2): a halted copy gives up its place; a Retry with no place free waits for one, visibly; the limit holds', async () => {
    const c = scenario('feature-lab-v8');
    let firstTry = true;
    const h = await hold(M, c, { items: [4, 4], override: (e) => (e.kind === 'turn' && /implement-task#1:implement$/.test(e.inst) && firstTry ? ((firstTry = false), { kind: 'turn', stopReason: 'max_tokens', last: '', hashes: {} }) : e.kind === 'turn' ? turnDone(e) : undefined) });
    // copy 1 halts; let copy 3 take its place
    await h.work((x) => x.open().halted.length > 0);
    const halt = first(h.open().halted, 'a halted step');
    expect(halt).toMatch(/implement-task#1:implement$/);
    await h.settle();
    const took = ofType(h.events(), 'SlotTaken').map((e) => e.inst);
    expect(took.some((i) => /implement-task#3$/.test(i)), 'the next copy takes the freed place').toBe(true);
    await h.resume(halt);
    await h.settle();
    const sinceRetry = h.events().slice(last(ofType(h.events(), 'HaltResumed'), 'one').seq);
    const wait = sinceRetry.find((e) => e.type === 'WaitingForSlot');
    expect(wait, 'the retried copy waits for a place while two work').toBeDefined();
    await play(h, { retry: true });
    expect(h.open().ended).toBe('success');
    holds(c, h.events());
  });

  it('S13 (RC4): a run reads only the plan frozen in its log, even if a newer one is installed', async () => {
    const h = await hold(M, mini, { override: (e) => (e.kind === 'turn' ? turnDone(e) : undefined) });
    await h.work(untilPerson);
    // "install" a newer version: a new engine opens the log; nothing hands it the new plan
    await h.crash();
    await play(h);
    const started = ofType(h.events(), 'RunStarted');
    expect(started).toHaveLength(1);
    expect(nth(started, 0, 'one').versionHash).toBe('hash-1');
    holds(mini, h.events());
  });

  it('S17 (RC5): the end notice says what the repository holds, never a guess', async () => {
    const h = await hold(M, mini, { override: (e) => (e.kind === 'work' ? { kind: 'work', branch: 'fb/run-1', commits: 0, dirty: 3 } : e.kind === 'turn' ? turnDone(e) : undefined) });
    await play(h);
    const end = first(ofType(h.events(), 'RunEnded'), 'one');
    expect(requested(h, 'work')).toHaveLength(1);
    // it never claims commits the repository does not hold
    expect(end.notice).not.toMatch(/work is on the branch|[1-9]\d* commits?/i);
    expect(end.notice).toMatch(/3/);
  });

  it('S24 (RC3): items and copies carry their own line, so they can be told apart', async () => {
    const c = scenario('copies');
    const h = await hold(M, c, { items: [3, 3] });
    await play(h);
    // copies may open in any order; each carries the line of the item it stands for
    const byN = ofType(h.events(), 'ScopeOpened').flatMap((e) => (e.copy ? [e.copy] : [])).sort((a, b) => a.n - b.n);
    expect(byN.map((x) => x.n)).toEqual([1, 2, 3]);
    for (const x of byN) expect(x.line, `copy ${x.n}`).toBe(`- item ${x.n}`);
    const lines = ofType(h.events(), 'InstanceReady').filter((e) => /#\d+$/.test(e.inst)).map((e) => e.line);
    expect(lines.every((l) => typeof l === 'string' && l.length > 0)).toBe(true);
  });

  it('S27: each agent turn runs the agent the definition names, and the brief it defines', async () => {
    for (const name of ['stress', 'copies', 'feature-lab-v8', 'doc-pass-v2'] as const) {
      const c = scenario(name);
      const h = await hold(M, c, { items: [2, 2] });
      await play(h, { retry: true });
      const r = checkRun({ events: h.events(), plan: c.plan, definition: c.file });
      expect(r.violations.filter((v) => v.invariant === 'fidelity' || v.invariant === 'generic'), `${name}:\n${explain(r.violations)}`).toEqual([]);
    }
  });

  it('S31 (P): a check that always fails loops to its limit, then halts; Retry gives a fresh budget', async () => {
    const c = scenario('copies');
    const h = await hold(M, c, { items: [1, 1], override: (e) => (e.kind === 'script' ? { kind: 'script', passed: false, output: 'only 2 sentences', report: 'only 2 sentences' } : e.kind === 'turn' ? turnDone(e) : undefined) });
    await play(h, { stop: (x) => x.open().halted.length > 0 });
    const loops = ofType(h.events(), 'LoopWentBack');
    expect(loops.length).toBe(nth(loops, 0, 'one').max);
    const writes = turns(h.events(), /each#1:write$/);
    expect(writes.length).toBe((nth(loops, 0, 'one').max) + 1);
    const halt = first(h.open().halted, 'a halted step');
    await h.resume(halt);
    await h.settle();
    await play(h, { stop: (x) => x.open().halted.length > 0 });
    // a fresh budget: from the Retry to the next halt, the loop goes back exactly max times again
    const retrySeq = last(ofType(h.events(), 'HaltResumed'), 'one').seq;
    const again = ofType(h.events(), 'LoopWentBack').filter((e) => e.seq > retrySeq);
    expect(again.length).toBe(nth(loops, 0, 'one').max);
    expect(h.open().halted).toEqual([halt]);
    holds(c, h.events());
  });

  it('#71 (RC3): a copy’s finished check does not run again when a later step of the copy asks a question', async () => {
    const wf = copyThenAsk();
    const c = compile(wf, 'copy-then-ask');
    let asked = false;
    // it asks by writing its question file (E3); every other turn writes its outputs and leaves that file alone
    const w = watchOf(c.plan);
    const h = await hold(M, c, {
      items: [2, 2],
      override: (e) => {
        if (e.kind !== 'turn') return undefined;
        if (/:explain$/.test(e.inst) && !asked) {
          asked = true;
          return { kind: 'turn', stopReason: 'end_turn', last: 'Which tone: formal or casual?', hashes: Object.fromEntries(e.outputs.map((p) => [p, w.question(p) ? 'q:tone' : null])) };
        }
        const done = turnDone(e);
        return { ...done, hashes: Object.fromEntries(Object.entries(done.hashes).map(([p, v]) => [p, w.question(p) ? null : v])) };
      },
    });
    await play(h);
    expect(h.open().ended).toBe('success');
    expect(ofType(h.events(), 'AskedPerson').filter((q) => q.kind === 'question'), 'the later step did ask').toHaveLength(1);
    const checks = ofType(h.events(), 'EffectRequested').flatMap((e) => (e.input.kind === 'script' ? [e.input.inst] : []));
    expect(new Set(checks).size, `each copy's check ran once: ${checks.join(', ')}`).toBe(checks.length);
    holds(c, h.events());
  });

  it('#77 (P): no message of the platform’s own reaches an agent: no nudges, no protocol, no merge advice', async () => {
    const c = scenario('feature-lab-v8');
    let conflicts = 0;
    const h = await hold(M, c, { items: [2, 2], override: (e) => (e.kind === 'integrate' && conflicts++ === 0 ? { kind: 'integrate', ok: false, branch: 'fb/x', files: ['src/a.ts'] } : undefined) });
    await play(h, { retry: true });
    for (const t of turns(h.events(), /./)) expect(promptOf(t)).not.toMatch(/merge|conflict|fb\.sh|FlowBench|STATUS:/i);
  });
});

/** main: list → copies (fanOut 2) of [write → check → explain (may ask) → end] → end. */
function copyThenAsk(): unknown {
  const art = (name: string, path: string, items?: string) => ({ name, description: name, format: 'markdown', path, ...(items ? { items } : {}) });
  return {
    format: 'flowbench.workflow/v1',
    harness: { name: 'copy-then-ask', version: '0.1.0', description: 'A check inside a copy, then a step that asks.' },
    params: [],
    library: {
      agents: ['lister', 'writer', 'explainer'].map((n) => ({ name: n, description: n, system: `You are the ${n}.`, model: 'haiku', tools: ['Read', 'Write'] })),
      skills: [],
      rules: [],
      artifacts: [art('req', '.work/runs/{run}/req.md'), art('topics', '.work/runs/{run}/topics.md', '^- '), art('note', '.work/runs/{run}/note.md'), art('why', '.work/runs/{run}/why.md'), art('report', '.work/runs/{run}/report-{attempt}.md')],
      scripts: [{ name: 'ok', description: 'passes', runtime: 'bash', body: 'exit 0\n' }],
    },
    workflows: [
      {
        id: 'main', name: 'Main', description: 'd',
        steps: [
          { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'go', outputs: [{ name: 'req', artifact: 'req' }] },
          { id: 'list', kind: 'agent', name: 'List', agent: 'lister', task: 'List topics.', inputs: [{ name: 'req', artifact: 'req' }], outputs: [{ name: 'topics', artifact: 'topics' }] },
          { id: 'each', kind: 'workflow', name: 'Per topic', workflow: 'one', inputs: [{ name: 'topics', artifact: 'topics' }], outputs: [{ name: 'why', artifact: 'why' }] },
          { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'why', artifact: 'why' }] },
        ],
        connections: [
          { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'req' }, to: { step: 'list', port: 'req' } },
          { id: 'c2', kind: 'dispatch', from: { step: 'list', port: 'topics' }, to: { step: 'each', port: 'topics' }, forEach: 'topics', fanOut: 2, join: 'all' },
          { id: 'c3', kind: 'handoff', from: { step: 'each', port: 'why' }, to: { step: 'done', port: 'why' } },
        ],
      },
      {
        id: 'one', name: 'One', description: 'd',
        steps: [
          { id: 'in', kind: 'trigger', name: 'Topic', on: 'called', outputs: [{ name: 'topics', artifact: 'topics' }] },
          { id: 'write', kind: 'agent', name: 'Write', agent: 'writer', task: 'Write a note.', inputs: [{ name: 'topics', artifact: 'topics' }], outputs: [{ name: 'note', artifact: 'note' }] },
          { id: 'check', kind: 'check', name: 'Check', script: 'ok', args: ['{{in.in}}', '{{out.fail}}'] },
          { id: 'explain', kind: 'agent', name: 'Explain', agent: 'explainer', task: 'Explain the note.', canAskHuman: true, inputs: [{ name: 'note', artifact: 'note' }], outputs: [{ name: 'why', artifact: 'why' }] },
          { id: 'fin', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'why', artifact: 'why' }] },
        ],
        connections: [
          { id: 'd1', kind: 'handoff', from: { step: 'in', port: 'topics' }, to: { step: 'write', port: 'topics' } },
          { id: 'd2', kind: 'handoff', from: { step: 'write', port: 'note' }, to: { step: 'check', port: 'in' } },
          { id: 'd3', kind: 'handoff', from: { step: 'check', port: 'pass' }, to: { step: 'explain', port: 'note' } },
          { id: 'd4', kind: 'loop', from: { step: 'check', port: 'fail' }, to: { step: 'write', port: 'topics' }, maxAttempts: 2 },
          { id: 'd5', kind: 'handoff', from: { step: 'explain', port: 'why' }, to: { step: 'fin', port: 'why' } },
        ],
      },
    ],
    root: 'main',
  };
}

export type { Compiled };
