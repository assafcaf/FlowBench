/** The run, its steps, lanes, transcript and needs, from real engine logs (docs/run-view-spec.md RV5–RV24). */
import { describe, expect, it } from 'vitest';
import type { EngineEvent, PlanGate, PlanRoute, PlanScript, PlanStep, PlanWf, RunPlanContract } from '@flowbench/contracts';
import type { NeedsItem, RunView } from '@flowbench/schema/runs';
import type { RunFold} from '../src/index.js';
import { ReviewFold, endState } from '../src/index.js';
import { runStatus } from '@flowbench/engine';
import { agent, askingAgent, askOnce, drive, foldAll, logOf, planOf, present, started, type Answer, type Driven } from './support.js';

const go: PlanRoute = { go: { skip: [] } };
const loop = (to: string, max: number, resets: string[], exhausted = 'halt'): PlanRoute => ({ loop: { key: 'main.c1', max, resets, to, exhausted } });

const gate = (routes: Record<string, PlanRoute>, extra: Partial<PlanGate> = {}): PlanGate => ({
  id: 'ok',
  key: 'main.ok',
  name: 'Review',
  kind: 'gate',
  question: 'Ship it?',
  answers: Object.keys(routes),
  commentOn: ['needs-work'],
  show: ['.work/runs/{run}/design.md', 'docs/a/design.md', 'docs/b/design.md'],
  routes,
  ...extra,
});

const script = (id: string, kind: 'script' | 'check', pass: PlanRoute, fail: PlanRoute, extra: Partial<PlanScript> = {}): PlanScript => ({
  id,
  key: `main.${id}`,
  name: id === 'tests' ? 'Tests' : 'Lint',
  kind,
  script: 'run-tests',
  args: ['--all'],
  tries: [],
  pass,
  fail,
  ...extra,
});

/** The view after the events up to and including the first that matches. */
function viewAt(log: readonly EngineEvent[], match: (e: EngineEvent) => boolean, o: ConstructorParameters<typeof RunFold>[0] = {}): RunView {
  const at = log.findIndex(match);
  if (at < 0) throw new Error('no such event');
  return foldAll(log.slice(0, at + 1), o).view().run;
}

const viewOf = (d: Driven, viewer?: string): { run: RunView; lines: ReturnType<RunFold['view']>['lines'] } => foldAll(d.log, viewer !== undefined ? { viewer } : {}).view();
const row = (v: RunView, key: string) => present(v.steps.find((s) => s.key === key), `the row ${key}`);
const openItem = (v: RunView, kind: NeedsItem['kind']): NeedsItem => present(v.items.find((i) => i.kind === kind && !i.answered && !i.expired), `an open ${kind}`);

const reviewPlan = (max = 2): RunPlanContract => planOf([agent('design'), gate({ approve: go, 'needs-work': loop('design', max, ['main.design']) }, { ask: 'the lead' }), agent('build')], [['design'], ['ok'], ['build']]);

describe('RV5 the run summary names what RunStarted pinned', () => {
  it('RV5: ids, project, version, workflow, harness, place, command and title come from RunStarted', async () => {
    const d = await drive(planOf([agent('design')], [['design']]));
    const s = foldAll(d.log).summary();
    expect(s).toMatchObject({
      rid: 'r1',
      runId: 'r1',
      project: 'p1',
      version: 3,
      workflowId: 'main',
      workflow: 'Feature',
      harnessHash: `sha256:${'0'.repeat(64)}`,
      branch: 'flowbench/r1',
      folder: 'shop',
      folderName: 'shop',
      command: '/feature',
      title: 'Add CSV export',
      startedAt: d.log[0]?.at,
      driver: 'engine',
    });
    expect(viewOf(d).run.request).toBe('\n  Add CSV export\nto the reports page');
  });

  it('RV5: a plan with no entry for its workflow has no command, and a run with no words in its inputs no title', () => {
    const p = { ...planOf([agent('design')], [['design']]), entries: [] };
    const f = foldAll(logOf([started(p, { request: '  ' })]));
    expect(f.summary().command).toBe('');
    expect(f.summary().title).toBeUndefined();
    expect(f.view().run.request).toBeUndefined();
    expect(f.summary().version).toBeUndefined();
  });
});

describe('RV6 the run state is worked out from its events', () => {
  it('RV6: done when the run ended well: endedAt, no current step, nothing open', async () => {
    const d = await drive(planOf([agent('design')], [['design']]));
    const v = viewOf(d).run;
    expect(v.state).toBe('done');
    expect(v.endedAt).toBe(d.log.at(-1)?.at);
    expect(v.current).toBeUndefined();
    expect(v.open).toBe(0);
  });

  it('an ended run says what it left uncommitted, while a person commits it and after (ADR-0048 item 6)', async () => {
    let left = 2;
    const author = { name: 'Dana Q', email: 'dana@example.com' };
    const answer: Answer = (i) => {
      if (i.kind !== 'work') return undefined;
      if (i.commit) {
        left = 0;
        return { kind: 'work', branch: 'flowbench/r1', commits: 3, dirty: 0, commit: 'cccccccccccccccccccccccccccccccccccccccc', author };
      }
      return { kind: 'work', branch: 'flowbench/r1', commits: 2, dirty: left, ...(left ? { files: ['src/a.ts', 'notes.md'] } : {}), author };
    };
    const d = await drive(planOf([agent('design'), agent('build')], [['design'], ['build']]), { answer });
    expect(viewOf(d).run).toMatchObject({ state: 'done', engineStatus: 'ended', uncommitted: { n: 2, files: ['src/a.ts', 'notes.md'], author } });
    await d.run.commitWork({ message: 'Add CSV export', by: 'dana' });
    const v = viewOf(d);
    // a fact about the branch: the run is as it ended, by the one derivation the engine API uses too (QA P11-1)
    expect(v.run).toMatchObject({ state: 'done', engineStatus: 'ended', committed: { commit: 'cccccccccccccccccccccccccccccccccccccccc', by: 'dana', message: 'Add CSV export' } });
    expect(v.run.engineStatus).toBe(runStatus(d.run.state));
    expect(v.run.uncommitted).toBeUndefined();
    expect(v.lines.at(-1)).toMatchObject({ kind: 'milestone', verb: 'commit', text: 'Committed ccccccc by dana: "Add CSV export"' });
  });

  it('shows the run controls in force, each with its Undo, and each control on the timeline (ADR-0060)', () => {
    const p = planOf([agent('slice', { name: 'Slices', items: { list: 'l.md', max: 5, first: false } })], [['slice']]);
    const log = logOf([
      started(p),
      { type: 'RunControlled', change: { what: 'cap', at: 2 }, prior: { what: 'cap', at: null }, by: 'assaf', via: 'orchestrator' },
      { type: 'RunControlled', change: { what: 'cap', step: 'main.slice', at: 1 }, prior: { what: 'cap', step: 'main.slice', at: null }, by: 'assaf' },
      { type: 'RunControlled', change: { what: 'pause', paused: true }, prior: { what: 'pause', paused: false } },
      { type: 'RunControlled', change: { what: 'pause', paused: false }, prior: { what: 'pause', paused: true }, undoes: 4, by: 'assaf' },
      { type: 'RunControlled', change: { what: 'priority', priority: 'high' }, prior: { what: 'priority', priority: 'normal' } },
    ]);
    const v = foldAll(log).view();
    expect(v.run.controls).toEqual([
      { setting: 'cap|', text: 'At most 2 at once', at: log[1]?.at, by: 'assaf', via: 'orchestrator', undo: 2 },
      { setting: 'cap|main.slice', text: 'At most 1 at once in Slices', at: log[2]?.at, by: 'assaf', undo: 3 },
      { setting: 'priority', text: 'Priority high', at: log[5]?.at, undo: 6 },
    ]);
    expect(v.lines.filter((l) => l.verb === 'control').map((l) => l.text)).toEqual(['At most 2 at once · by assaf through the orchestrator', 'At most 1 at once in Slices · by assaf', 'New starts paused', 'Undid "New starts paused": New starts resumed · by assaf', 'Priority high']);
    expect(foldAll(log.slice(0, 1)).view().run.controls).toBeUndefined();
  });

  it('a log from before engine/1.9, whose commit was an effect after the end, still reads: committing while it works, then committed', () => {
    const p = planOf([agent('design')], [['design']]);
    const log = logOf([
      started(p),
      { type: 'RunEnded', result: 'success', notice: 'Done.' },
      { type: 'EffectRequested', id: 'w1', input: { kind: 'work' } },
      { type: 'EffectDone', id: 'w1', result: { kind: 'work', branch: 'flowbench/r1', dirty: 1, files: ['a.md'] } },
      { type: 'EffectRequested', id: 'w2', input: { kind: 'work', commit: { message: 'Keep', by: 'dana' } } },
    ]);
    expect(foldAll(log).view().run).toMatchObject({ uncommitted: { n: 1, files: ['a.md'], committing: true } });
    const done = foldAll([...log, ...logOf([{ type: 'EffectDone', id: 'w2', result: { kind: 'work', branch: 'flowbench/r1', dirty: 0 } }]).map((e) => ({ ...e, seq: log.length + 1 }))]).view();
    expect(done.run.uncommitted).toBeUndefined();
    expect(done.run.committed).toMatchObject({ by: 'dana', message: 'Keep' });
    expect(done.lines.at(-1)).toMatchObject({ text: 'commit "Keep" by dana' });
  });

  it('a commit that found nothing staged says so, and what is still left stays to commit', () => {
    const p = planOf([agent('design')], [['design']]);
    const log = logOf([
      started(p),
      { type: 'RunEnded', result: 'success', notice: 'Done.' },
      { type: 'EffectRequested', id: 'w1', input: { kind: 'work' } },
      { type: 'EffectDone', id: 'w1', result: { kind: 'work', dirty: 2, files: ['a.md', 'b.md'] } },
      { type: 'WorkCommitted', message: 'Keep', work: { kind: 'work', dirty: 1 } },
    ]);
    const v = foldAll(log).view();
    expect(v.lines.at(-1)).toMatchObject({ text: 'Nothing to commit: the files were committed already' });
    expect(v.run.committed).toEqual({ message: 'Keep', at: log.at(-1)?.at });
    expect(v.run.uncommitted).toEqual({ n: 1, files: [] });
    const r = new ReviewFold();
    for (const e of log) r.apply(e);
    expect(r.review().notes.find((n) => n.kind === 'uncommitted')?.title).toBe('The run ended with 1 changed file not committed');
  });

  it('a running run shows nothing to commit, whatever it has changed so far', async () => {
    const d = await drive(planOf([askingAgent('design')], [['design']]), { answer: askOnce() });
    expect(viewOf(d).run.state).toBe('needs-you');
    expect(viewOf(d).run.uncommitted).toBeUndefined();
  });

  it('RV6: failed when the root ended with a failure result', async () => {
    const p = planOf([agent('design')], [['design']]);
    const main = present(p.workflows['main'], 'main');
    const failed: PlanWf = { ...main, steps: { ...main.steps, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'failure' } } };
    const d = await drive({ ...p, workflows: { main: failed } });
    expect(viewOf(d).run.state).toBe('failed');
  });

  it('RV6: cancelled, never failed, when the root ended at a cancelled End (a stop the author chose)', async () => {
    const p = planOf([agent('design')], [['design']]);
    const main = present(p.workflows['main'], 'main');
    const cancelled: PlanWf = { ...main, steps: { ...main.steps, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'cancelled' } } };
    const d = await drive({ ...p, workflows: { main: cancelled } });
    const v = viewOf(d).run;
    expect(v.state).toBe('cancelled');
    expect(v.endedAt).toBe(d.log.at(-1)?.at);
    expect(v.current).toBeUndefined();
    expect(endState('cancelled')).toBe('cancelled');
    expect(endState('failure')).toBe('failed');
    expect(endState('success')).toBe('done');
  });

  it('RV6: a fault fails the run, with the fault as its note', () => {
    const f = foldAll(logOf([started(planOf([agent('design')], [['design']])), { type: 'RunFaulted', why: 'the scheduler did not come to rest' }]));
    expect(f.summary()).toMatchObject({ state: 'failed', note: 'the scheduler did not come to rest', open: 0, endedAt: '2026-01-01T09:01:00.000Z' });
  });

  it('RV6: running while it works, needs-you while something waits on the person, stopped after Stop', async () => {
    const p = reviewPlan();
    const d = await drive(p);
    expect(viewAt(d.log, (e) => e.type === 'InstanceReady').state).toBe('running');
    const v = viewOf(d).run;
    expect(v.state).toBe('needs-you');
    expect(v.open).toBe(1);
    expect(v.current).toBe('Review');
    await d.run.stop();
    expect(viewOf(d).run.state).toBe('stopped');
  });
});

describe('RV7 a halt is the run note while it waits', () => {
  it('RV7: a failed script halts its step: blocked, a halt item, the why as the note, its lane failed', async () => {
    let fail = true;
    const p = planOf([script('tests', 'script', go, { halt: true })], [['tests']]);
    const d = await drive(p, { answer: (i) => (i.kind === 'script' ? { kind: 'script', passed: !fail, output: 'boom' } : undefined) });
    const v = viewOf(d).run;
    expect(v.state).toBe('needs-you');
    expect(row(v, 'main.tests')).toMatchObject({ status: 'blocked', waiting: true });
    expect(row(v, 'main.tests').endedAt).toBeDefined();
    const halt = openItem(v, 'halt');
    expect(halt).toMatchObject({ kind: 'halt', key: 'main.tests', step: 'Tests', asks: 'the run', show: [] });
    expect(halt.answers.map((a) => [a.id, a.label, a.consequence])).toEqual([
      ['retry', 'Retry', 'Runs Tests again'],
      ['abandon', 'Abandon…', 'Ends the run for good'],
    ]);
    expect(v.note).toBe(halt.question);
    // the halted script's lane needs you, as its step does: never "failed" while you can retry it (runs (r))
    expect(v.lanes[0]).toMatchObject({ kind: 'script', who: 'run-tests', title: 'run-tests --all', state: 'waiting', result: 'failed' });
    fail = false;
    await d.run.resumeHalt({ halt: halt.id, action: 'retry', by: 'ana' });
    await d.settle();
    const after = viewOf(d, 'ana').run;
    expect(after.state).toBe('done');
    // the person who resumed it reads it as theirs; anyone else, or a log that names nobody, as elsewhere
    expect(after.items[0]?.answered).toMatchObject({ answer: 'retry', label: 'Retry', by: 'you' });
    expect(viewOf(d, 'ben').run.items[0]?.answered).toMatchObject({ by: 'elsewhere' });
    expect(viewOf(d).run.items[0]?.answered).toMatchObject({ by: 'elsewhere' });
    expect(after.lanes).toHaveLength(1);
    expect(after.lanes[0]).toMatchObject({ state: 'done', result: 'passed' });
  });
});

describe('what the agent said on its way out (ADR-0051)', () => {
  it('RV21: a halt after a turn shows what the agent wrote to stderr, as written; a new try starts without it', async () => {
    let quiet = true;
    const p = planOf([agent('design')], [['design']]);
    const d = await drive(p, {
      answer: (i) => (i.kind === 'turn' && quiet ? { kind: 'turn', stopReason: 'end_turn', last: '', session: 's', hashes: {}, stderr: 'pi v0.9\nYou have no credits remaining.' } : undefined),
    });
    await d.settle();
    const halt = openItem(viewOf(d).run, 'halt');
    expect(halt.stderr).toBe('pi v0.9\nYou have no credits remaining.');
    quiet = false;
    await d.run.resumeHalt({ halt: halt.id, action: 'retry' });
    await d.settle();
    const after = viewOf(d, 'ana').run;
    expect(after.state).toBe('done');
    expect(after.items.find((i) => i.id === halt.id)?.stderr).toBe('pi v0.9\nYou have no credits remaining.');
  });

  it('a halt after a turn that wrote nothing to stderr has none', async () => {
    const d = await drive(planOf([agent('design')], [['design']]), { answer: (i) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: '', session: 's', hashes: {} } : undefined) });
    await d.settle();
    expect(openItem(viewOf(d).run, 'halt')).not.toHaveProperty('stderr');
  });
});

describe('the files a step wrote, and a script\'s log', () => {
  it('an output a turn left in place is made; a script\'s stdout is its log and made; a failed check\'s report is its log', async () => {
    const p = planOf([agent('design'), script('tests', 'script', go, go, { stdout: '.work/runs/{run}/out/tests.log' }), script('lint', 'check', go, go, { failReport: 'reports/lint.md' })], [['design'], ['tests'], ['lint']]);
    const d = await drive(p, { answer: (i) => (i.kind === 'script' ? { kind: 'script', passed: i.inst !== 'main:lint', output: '', ...(i.inst === 'main:lint' ? { report: 'x' } : {}) } : undefined) });
    const v = viewOf(d).run;
    const id = v.runId;
    expect(row(v, 'main.design').made).toEqual([`.work/runs/${id}/design.md`]);
    expect(row(v, 'main.tests').made).toEqual([`.work/runs/${id}/out/tests.log`]);
    expect(v.lanes.find((l) => l.key === 'main.tests')?.log).toBe(`.work/runs/${id}/out/tests.log`);
    expect(v.lanes.find((l) => l.key === 'main.lint')?.log).toBe(`.work/runs/${id}/reports/lint.md`);
  });

  it('an output a pass-through step left as it was is made and shown unchanged since before the step; one it changed is not (ADR-0051 amendment 1)', async () => {
    const p = planOf([agent('design'), agent('build')], [['design'], ['build']]);
    const d = await drive(p, {
      answer: (i) =>
        i.kind === 'snapshot'
          ? { kind: 'snapshot', hashes: Object.fromEntries(i.paths.map((x) => [x, 'h1'])) }
          : i.kind === 'turn'
            ? { kind: 'turn', stopReason: 'end_turn', last: '', session: 's', hashes: Object.fromEntries(i.outputs.map((x) => [x, i.inst === 'main:design' ? 'h1' : 'h2'])) }
            : undefined,
    });
    await d.settle();
    const v = viewOf(d).run;
    expect(v.state).toBe('done');
    const out = `.work/runs/${v.runId}/design.md`;
    expect(row(v, 'main.design')).toMatchObject({ made: [out], unchanged: [{ path: out }] });
    expect(row(v, 'main.build').made).toHaveLength(1);
    expect(row(v, 'main.build')).not.toHaveProperty('unchanged');
  });

  it('an output a loop try left as the try before wrote it is shown unchanged since that try', async () => {
    let n = 0;
    const d = await drive(reviewPlan(), {
      answer: (i) =>
        i.kind === 'snapshot'
          ? { kind: 'snapshot', hashes: Object.fromEntries(i.paths.map((x) => [x, n ? 'h2' : null])) }
          : i.kind === 'turn' && i.inst === 'main:design'
            ? (n++, { kind: 'turn', stopReason: 'end_turn', last: '', session: 's', hashes: Object.fromEntries(i.outputs.map((x) => [x, 'h2'])) })
            : undefined,
    });
    const out = `.work/runs/${viewOf(d).run.runId}/design.md`;
    // its first try wrote the file: nothing unchanged
    expect(row(viewOf(d).run, 'main.design')).not.toHaveProperty('unchanged');
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'More' });
    await d.settle();
    expect(row(viewOf(d).run, 'main.design').unchanged).toEqual([{ path: out, since: 1 }]);
  });
});

describe('RV8 tokens are summed from every turn', () => {
  it('RV8: finished turns count their result, a turn under way its usage so far', async () => {
    const d = await drive(planOf([agent('design'), agent('build')], [['design'], ['build']]));
    expect(viewOf(d).run.tokens).toEqual({ input: 20, output: 10, cacheRead: 4, total: 34 });
    const live = viewAt(d.log, (e) => e.type === 'EffectProgress' && e.progress.kind === 'usage');
    expect(live.tokens).toEqual({ input: 7, output: 3, total: 10 });
    expect(live.lanes[0]?.context).toEqual({ used: 120, size: 1000 });
  });

  it('RV8: a run whose harness reports no tokens has none', async () => {
    const d = await drive(planOf([agent('design')], [['design']]), { quiet: true, answer: (i) => (i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: '', hashes: Object.fromEntries(i.outputs.map((o) => [o, 'h'])) } : undefined) });
    const v = viewOf(d).run;
    expect(v.tokens).toBeUndefined();
    expect(v.lanes[0]?.result).toBeUndefined();
  });
});

describe('RV9 one row per step in stage order, keyed <workflow>.<step>', () => {
  it('RV9: rows follow the stages; a nested workflow run in place is indented under its block', async () => {
    const inner: PlanWf = {
      id: 'inner',
      name: 'Inner',
      stages: [['in'], ['spec'], ['fin']],
      steps: { in: { id: 'in', key: 'inner.in', name: 'In', kind: 'trigger' }, spec: { ...agent('spec'), key: 'inner.spec' }, fin: { id: 'fin', key: 'inner.fin', name: 'Fin', kind: 'end', result: 'done' } },
      isRoot: false,
    };
    const block: PlanStep = { id: 'sub', key: 'main.sub', name: 'Sub', kind: 'workflow', workflow: 'inner', copyIn: [] };
    const d = await drive(planOf([agent('design'), block], [['design'], ['sub']], { inner }));
    const v = viewOf(d).run;
    expect(v.steps.map((s) => [s.key, s.kind, s.depth, s.status])).toEqual([
      ['main.start', 'trigger', 0, 'done'],
      ['main.design', 'agent', 0, 'done'],
      ['main.sub', 'workflow', 0, 'done'],
      ['inner.in', 'trigger', 1, 'done'],
      ['inner.spec', 'agent', 1, 'done'],
      ['inner.fin', 'end', 1, 'done'],
      ['main.end', 'end', 0, 'done'],
    ]);
    expect(row(v, 'main.start').startedAt).toBe(d.log[0]?.at);
    expect(row(v, 'inner.spec').outputs).toEqual(['.work/runs/r1/spec.md']);
    expect(v.lanes.map((l) => l.key)).toEqual(['main.design', 'inner.spec']);
  });

  it('RV9: before a step is reached its row has no status', () => {
    const v = foldAll(logOf([started(planOf([agent('design')], [['design']]))])).view().run;
    expect(row(v, 'main.design').status).toBeUndefined();
    expect(row(v, 'main.design').startedAt).toBeUndefined();
  });
});

describe('RV10 a row status says where its step is', () => {
  it('RV10: start while it works, done, skip for a branch not taken, failed for a check that failed and went on', async () => {
    const p = planOf([script('tests', 'check', { go: { skip: ['main.lint'] } }, go), script('lint', 'check', go, go), agent('design')], [['tests'], ['lint'], ['design']]);
    const d = await drive(p, { answer: (i) => (i.kind === 'script' ? { kind: 'script', passed: i.inst !== 'main:lint', output: '' } : undefined) });
    const v = viewOf(d).run;
    expect(row(v, 'main.tests').status).toBe('done');
    expect(row(v, 'main.lint').status).toBe('skip');
    expect(viewAt(d.log, (e) => e.type === 'InstanceReady' && e.inst === 'main:design').steps.find((s) => s.key === 'main.design')?.status).toBe('start');
    const failing = await drive(planOf([script('lint', 'check', go, go)], [['lint']]), { answer: (i) => (i.kind === 'script' ? { kind: 'script', passed: false, output: 'x' } : undefined) });
    const f = viewOf(failing);
    expect(row(f.run, 'main.lint').status).toBe('failed');
    expect(f.lines.some((l) => l.verb === 'step' && l.key === 'main.lint' && l.fields?.[0] === 'failed')).toBe(true);
  });

  it('RV10: a gate whose answer sent the run back is rejected, with its decision, until it is reached again', async () => {
    const d = await drive(reviewPlan());
    const ask = openItem(viewOf(d).run, 'gate');
    await d.run.answer({ item: ask.id, answer: 'needs-work', comment: 'Bigger buttons' });
    await d.settle();
    const back = viewAt(d.log, (e) => e.type === 'LoopWentBack');
    expect(row(back, 'main.ok')).toMatchObject({ status: 'rejected', gate: { decision: 'needs-work', comment: 'Bigger buttons' } });
    expect(row(back, 'main.ok').endedAt).toBeDefined();
    const v = viewOf(d);
    expect(row(v.run, 'main.ok')).toMatchObject({ status: 'start', waiting: true });
    expect(row(v.run, 'main.ok').gate).toBeUndefined();
    expect(v.lines.some((l) => l.verb === 'step' && l.key === 'main.ok' && l.fields?.[0] === 'rejected')).toBe(true);
  });
  it('RV10: the step whose loop ran out and jumped on finished: an answered gate is done with its decision, a failed check is failed, never skipped', async () => {
    const p = planOf([agent('design'), gate({ approve: go, 'needs-work': loop('design', 1, ['main.design'], 'build') }), agent('build')], [['design'], ['ok'], ['build']]);
    const d = await drive(p);
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'Bigger buttons' });
    await d.settle();
    const last = openItem(viewOf(d).run, 'gate');
    expect(last.answers.find((a) => a.id === 'needs-work')?.needsComment).toBeUndefined();
    await d.run.answer({ item: last.id, answer: 'needs-work' });
    await d.settle();
    const v = viewOf(d);
    expect(d.log.some((e) => e.type === 'Jumped' && e.from === 'main:ok')).toBe(true);
    expect(row(v.run, 'main.ok')).toMatchObject({ status: 'done', gate: { decision: 'needs-work' } });
    expect(row(v.run, 'main.build').status).toBe('done');
    expect(v.lines.some((l) => l.verb === 'step' && l.key === 'main.ok' && l.fields?.[0] === 'done')).toBe(true);
    const c = await drive(planOf([agent('design'), script('tests', 'check', go, loop('design', 1, ['main.design'], 'build')), agent('build')], [['design'], ['tests'], ['build']]), {
      answer: (i) => (i.kind === 'script' ? { kind: 'script', passed: false, output: 'red' } : undefined),
    });
    expect(c.log.some((e) => e.type === 'Jumped' && e.from === 'main:tests')).toBe(true);
    expect(row(viewOf(c).run, 'main.tests').status).toBe('failed');
  });
});

describe('RV12 a loop that went back shows its tries on the step it went back to', () => {
  it('RV12: tries {k, max, loop} on the target until it is done again; a reset clears them', async () => {
    const d = await drive(reviewPlan());
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'More' });
    await d.settle();
    const back = viewAt(d.log, (e) => e.type === 'LoopWentBack');
    expect(row(back, 'main.design').tries).toEqual({ k: 1, max: 2, loop: 'main.c1' });
    expect(row(viewOf(d).run, 'main.design').tries).toBeUndefined();
    const line = present(viewOf(d).lines.find((l) => l.verb === 'attempt'), 'the attempt line');
    expect(line).toMatchObject({ key: 'main.design', fields: ['2', 'main.design', 'main.ok'] });
  });
});

describe('RV13 a gate row carries its decision', () => {
  it('RV13: decision and comment from the answer', async () => {
    const d = await drive(reviewPlan());
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'approve', comment: 'Fine' });
    await d.settle();
    const v = viewOf(d);
    expect(row(v.run, 'main.ok')).toMatchObject({ status: 'done', gate: { decision: 'approve', comment: 'Fine' } });
    expect(v.lines.find((l) => l.verb === 'gate')).toMatchObject({ key: 'main.ok', fields: ['approve', 'Fine'], text: 'gate main.ok approve Fine' });
  });
});

describe('RV15 items of a step run per item are rows of their own', () => {
  it('RV15: <key>.<n> rows of kind item, named by their item, each with its own outputs', async () => {
    const p = planOf([agent('write', { items: { list: '.work/runs/{run}/topics.md', max: 2, first: false } })], [['write']]);
    const d = await drive(p, { answer: (i) => (i.kind === 'list' ? { kind: 'list', lines: ['- T1: Owls', `- ${'A very long topic about many things '.repeat(3)}`] } : undefined) });
    const v = viewOf(d).run;
    expect(row(v, 'main.write').outputs).toEqual(['.work/runs/r1/write.md']);
    expect(row(v, 'main.write.1')).toMatchObject({ name: 'Write · T1: Owls', kind: 'item', depth: 1, status: 'done', outputs: ['.work/runs/r1/write-1.md'] });
    expect(row(v, 'main.write.2').name).toHaveLength('Write · '.length + 60);
    expect(v.lanes.map((l) => [l.key, l.title])).toEqual([
      ['main.write.1', 'T1: Owls'],
      ['main.write.2', 'A very long topic about many things A very long topic about many things A very long topic about many things'],
    ]);
  });
});

describe('RV17 a lane per try of a step that runs an agent or a script', () => {
  it('RV17: who, state, tools, now, result, plan, tokens and context of an agent lane', async () => {
    const d = await drive(planOf([agent('design')], [['design']]));
    const l = present(viewOf(d).run.lanes[0], 'a lane');
    expect(l).toMatchObject({ id: 'e-main.design#1', key: 'main.design', kind: 'agent', who: 'a-design', state: 'done', tools: 1, now: 'Read brief.md', result: 'Done: wrote it.' });
    expect(l.plan).toEqual([
      { text: 'Read', state: 'done' },
      { text: 'Write', state: 'running' },
      { text: 'Check', state: 'pending' },
    ]);
    expect(l.tokens).toEqual({ input: 10, output: 5, cacheRead: 2, total: 17 });
    expect(l.endedAt).toBeDefined();
    const running = viewAt(d.log, (e) => e.type === 'EffectProgress' && e.progress.kind === 'tool');
    expect(running.lanes[0]).toMatchObject({ state: 'running' });
    expect(running.lanes[0]?.endedAt).toBeUndefined();
  });

  it('RV17: a loop back gives the step a new lane; a failed effect halts the step, so its lane needs you until it is retried', async () => {
    const d = await drive(reviewPlan());
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'More' });
    await d.settle();
    expect(viewOf(d).run.lanes.map((l) => l.id)).toEqual(['e-main.design#1', 'e-main.design#2']);
    let down = true;
    const broke = await drive(planOf([agent('design')], [['design']]), { answer: (i) => (i.kind === 'turn' && down ? Promise.reject(new Error('The agent could not start.')) : undefined) });
    const v = viewOf(broke).run;
    expect(v.lanes[0]?.state).toBe('waiting');
    const halt = openItem(v, 'halt');
    expect(halt.halt).toBe('worker');
    down = false;
    await broke.run.resumeHalt({ halt: halt.id, action: 'retry' });
    await broke.settle();
    expect(viewOf(broke).run.lanes.map((l) => l.state)).toEqual(['done']);
  });
});

describe('RV19 the ways on from a halt (ADR-0051)', () => {
  it('RV21: a turn that halted in its session offers Retry from its brief (a note optional) and Continue in its session (a note needed); Continue answers it', async () => {
    let lazy = true;
    const d = await drive(planOf([agent('design')], [['design']]), {
      answer: (i) => (i.kind === 'turn' && lazy ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's-design', hashes: Object.fromEntries(i.outputs.map((p) => [p, null])) } : undefined),
    });
    const f = foldAll(d.log);
    const h = openItem(f.view().run, 'halt');
    expect(h.halt).toBe('step');
    expect(h.at).toMatchObject({ workflow: 'main', step: 'design' });
    expect(h.answers.map((a) => [a.id, a.label, a.consequence, a.takesNote, a.needsComment])).toEqual([
      ['retry', 'Retry', 'Runs Design again from its brief', true, undefined],
      ['continue', 'Continue', 'Tells a-design your note in its session', undefined, true],
      ['abandon', 'Abandon…', 'Ends the run for good', undefined, true],
    ]);
    expect(f.commandFor(h.id, 'continue', 'Write it now.')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'continue', note: 'Write it now.' } });
    expect(f.commandFor(h.id, 'continue', '  ')).toBeUndefined();
    expect(f.commandFor(h.id, 'retry', 'Shorter')).toEqual({ type: 'resumeHalt', body: { halt: h.id, action: 'retry', note: 'Shorter' } });
    lazy = false;
    await d.run.resumeHalt({ halt: h.id, action: 'continue', note: 'Write it now.' });
    await d.settle();
    const after = foldAll(d.log).view();
    expect(after.run.items.find((n) => n.id === h.id)?.answered).toMatchObject({ answer: 'continue', label: 'Continue', comment: 'Write it now.' });
    expect(after.lines.find((l) => l.kind === 'milestone' && l.verb === 'continue')?.fields).toEqual(['Write it now.']);
    expect(after.run.state).toBe('done');
  });
});

describe('RV18 the transcript', () => {
  it('RV18: chunks of one message merge into one line; thoughts, tools and notices are lines of their own lane', async () => {
    const d = await drive(planOf([agent('design')], [['design']]));
    const lines = viewOf(d).lines.filter((l) => l.lane !== undefined);
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ['text', 'Reading the brief.'],
      ['thought', 'Plan first.'],
      ['tool', 'Read brief.md'],
    ]);
    expect(lines[2]).toMatchObject({ ok: true, tool: 'Read', act: 'read', paths: ['brief.md'] });
    expect(viewOf(d).lines.at(-1)).toMatchObject({ kind: 'notice' });
    expect(viewOf(d).lines.at(-1)?.text).toContain('the run is finished');
  });

  it('RV18: a tool call reported from its start is one line, running until it ends; a call whose end never came stops when its turn ends (ADR-0051)', async () => {
    const seen: Array<{ running?: true; ok?: boolean; text: string; paths?: string[] }> = [];
    const d = await drive(planOf([agent('design')], [['design']]), {
      quiet: true,
      answer: (i, ctx) => {
        if (i.kind !== 'turn') return undefined;
        ctx.progress({ kind: 'tool', name: 'Terminal', call: 'c1', status: 'pending', act: 'execute' });
        ctx.progress({ kind: 'tool', name: 'Ran npm test', call: 'c1', status: 'running', tool: 'Bash', act: 'execute', paths: ['a.ts'] });
        ctx.progress({ kind: 'tool', name: 'Read b.md', call: 'c2', status: 'running', act: 'read' });
        ctx.progress({ kind: 'tool', name: 'Ran npm test', call: 'c1', status: 'failed', tool: 'Bash', act: 'execute', error: 'exit 1' });
        return undefined;
      },
    });
    await d.settle();
    // while the turn ran: the log up to the last progress shows c1 and c2 running
    const upTo = d.log.findLastIndex((e) => e.type === 'EffectProgress');
    for (const l of foldAll(d.log.slice(0, upTo)).view().lines) if (l.kind === 'tool') seen.push(l);
    expect(seen).toEqual([expect.objectContaining({ text: 'Ran npm test', running: true, paths: ['a.ts'] }), expect.objectContaining({ text: 'Read b.md', running: true })]);
    const lines = viewOf(d).lines.filter((l) => l.kind === 'tool');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ text: 'Ran npm test', ok: false, tool: 'Bash', error: 'exit 1' });
    expect(lines[0]).not.toHaveProperty('running');
    expect(lines[0]).not.toHaveProperty('paths');
    expect(lines[0]?.endedAt).toBeDefined();
    // c2 never said how it ended: it stopped running when its turn ended, with no ok
    expect(lines[1]).not.toHaveProperty('running');
    expect(lines[1]).not.toHaveProperty('ok');
    expect(lines[1]?.endedAt).toBeDefined();
    expect(viewOf(d).run.lanes[0]?.tools).toBe(2);
  });

  it('RV18: what the person sends is a you line in the lane of the agent it went to; words not taken are a notice', async () => {
    let take = true;
    const p = planOf([agent('design')], [['design']]);
    const d = await drive(p, {
      answer: async (i, ctx) => {
        if (i.kind !== 'turn') return undefined;
        ctx.onMessage(() => take);
        ctx.progress({ kind: 'notice', text: 'Compacting.' });
        await ctx.permission({ title: 'Bash: npm test', options: [{ id: 'allow', label: 'Allow' }] });
        return undefined;
      },
    });
    await d.run.message({ inst: 'main:design', text: 'Use tabs' });
    take = false;
    await expect(d.run.message({ inst: 'main:design', text: 'And spaces' })).rejects.toThrow();
    const v = viewOf(d);
    const lane = v.run.lanes[0]?.id;
    expect(v.lines.find((l) => l.kind === 'you')).toMatchObject({ text: 'Use tabs', lane });
    expect(v.lines.find((l) => l.kind === 'notice' && l.text.startsWith('Your words'))).toMatchObject({ lane });
    expect(v.lines.find((l) => l.text === 'Compacting.')).toMatchObject({ kind: 'notice', lane });
    expect(v.run.answersNow).toBe(true);
    expect(v.run.lanes[0]?.state).toBe('waiting');
  });

  it('RV18: commits and merges are milestones; a merge that conflicts says so', async () => {
    const p = planOf([agent('design', { worktree: true, commit: true })], [['design']]);
    const d = await drive(p, { answer: (i) => (i.kind === 'integrate' ? { kind: 'integrate', ok: false, branch: 'b/x', files: ['src/a.ts'] } : undefined) });
    const lines = viewOf(d).lines.filter((l) => l.verb === 'commit' || l.verb === 'integrate');
    expect(lines.map((l) => [l.verb, l.ok])).toEqual([
      ['commit', true],
      ['integrate', false],
    ]);
    expect(lines[1]?.error).toContain('src/a.ts');
    expect(viewOf(d).lines.some((l) => l.verb === 'halt')).toBe(true);
  });
});

describe('RV19 a gate asks the person with its answers and what each does', () => {
  it('RV19: labels, comments, consequences from the loop count, evidence files named apart, who asks', async () => {
    const d = await drive(reviewPlan());
    const first = openItem(viewOf(d).run, 'gate');
    expect(first).toMatchObject({ kind: 'gate', key: 'main.ok', step: 'Review', asks: 'the lead', question: 'Ship it?' });
    expect(first.show).toEqual([
      { path: '.work/runs/r1/design.md', name: 'r1/design.md' },
      { path: 'docs/a/design.md', name: 'a/design.md' },
      { path: 'docs/b/design.md', name: 'b/design.md' },
    ]);
    expect(first.answers).toEqual([
      { id: 'approve', label: 'Approve' },
      { id: 'needs-work', label: 'Needs work', needsComment: true, consequence: 'Back to Design · try 1 of 2' },
    ]);
    await d.run.answer({ item: first.id, answer: 'needs-work', comment: 'a', by: 'ana' });
    await d.settle();
    const v = viewOf(d, 'ana').run;
    expect(v.items.find((i) => i.id === first.id)?.answered).toMatchObject({ answer: 'needs-work', label: 'Needs work', comment: 'a', by: 'you' });
    expect(viewOf(d, 'bo').run.items.find((i) => i.id === first.id)?.answered?.by).toBe('elsewhere');
    const second = openItem(v, 'gate');
    expect(second.answers[1]?.consequence).toBe('Back to Design · try 2 of 2');
    await d.run.answer({ item: second.id, answer: 'needs-work', comment: 'b' });
    await d.settle();
    expect(openItem(viewOf(d).run, 'gate').answers[1]?.consequence).toBe('Back to Design · no tries left: the run halts');
  });

  it('RV19: a loop out of tries that jumps on says where; a halt route says the run halts; no ask leaves asks out', async () => {
    const p = planOf([agent('design'), gate({ approve: go, 'needs-work': loop('design', 1, ['main.design'], 'build'), stop: { halt: true } }, { ask: ' ' }), agent('build')], [['design'], ['ok'], ['build']]);
    const d = await drive(p);
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'x' });
    await d.settle();
    const it = openItem(viewOf(d).run, 'gate');
    expect(it.asks).toBeUndefined();
    expect(it.answers.map((a) => a.consequence)).toEqual([undefined, 'No tries left: on to Build', 'The run halts here']);
    // out of tries, the loop jumps on: the answered gate is done, and the run goes on to Build
    await d.run.answer({ item: it.id, answer: 'needs-work', comment: 'y' });
    await d.settle();
    const v = viewOf(d);
    expect(row(v.run, 'main.ok').status).toBe('done');
    expect(row(v.run, 'main.build').status).toBe('done');
  });
});

describe('RV20 an agent that asks gets a question item', () => {
  it('RV20: its words as the question, its lane, one Answer; the reply is recorded', async () => {
    const d = await drive(planOf([askingAgent('design')], [['design']]), { answer: askOnce() });
    const v = viewOf(d).run;
    const q = openItem(v, 'question');
    expect(q).toMatchObject({ asks: 'a-design', question: 'Which colour?', show: [{ path: '.work/runs/r1/design-q.md', name: 'design-q.md' }], lane: v.lanes[0]?.id, answers: [{ id: 'reply', label: 'Answer', needsComment: true }] });
    expect(row(v, 'main.design')).toMatchObject({ status: 'start', waiting: true });
    expect(v.lanes[0]?.state).toBe('waiting');
    await d.run.answer({ item: q.id, answer: 'Blue' });
    await d.settle();
    const after = viewOf(d).run;
    expect(after.items[0]?.answered).toMatchObject({ answer: 'reply', label: 'Answer', comment: 'Blue' });
    expect(after.lanes).toHaveLength(1);
  });
});

describe('RV21 a halt asks the person to Retry or Abandon', () => {
  it('RV21: a loop out of tries halts; Retry gives it its tries again; the item answered by Retry', async () => {
    const d = await drive(reviewPlan(1));
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'a' });
    await d.settle();
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'b' });
    await d.settle();
    const halt = openItem(viewOf(d).run, 'halt');
    expect(halt.answers[0]?.consequence).toBe('Back to Design · one more try');
    expect(row(viewOf(d).run, 'main.ok').status).toBe('blocked');
    await d.run.resumeHalt({ halt: halt.id, action: 'retry' });
    await d.settle();
    const v = viewOf(d).run;
    expect(v.items.find((i) => i.id === halt.id)?.answered).toMatchObject({ answer: 'retry' });
    expect(row(v, 'main.ok').status).toBe('start');
  });

  it('a halted run reads needs-you in the list, with the halt as its note', () => {
    const log = logOf([started(reviewPlan()), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }, { type: 'Halted', inst: 'main:design', why: 'No brief' }]);
    expect(foldAll(log).summary()).toMatchObject({ state: 'needs-you', open: 1, note: 'No brief' });
  });

  it('RV21: a halt whose step a loop reset expires', () => {
    const p = reviewPlan();
    const log = logOf([
      started(p),
      { type: 'InstanceReady', inst: 'main:design', attempt: 1 },
      { type: 'Halted', inst: 'main:design', why: 'No brief' },
      { type: 'InstanceReady', inst: 'main:ok', attempt: 1 },
      { type: 'AskedPerson', item: 'ask5', inst: 'main:ok', kind: 'gate', question: 'Ship it?', answers: ['approve', 'needs-work'], commentOn: [], show: [] },
      { type: 'Answered', item: 'ask5', answer: 'needs-work' },
      { type: 'LoopWentBack', loop: 'main|main.c1', count: 2, max: 2, from: 'main:ok', to: 'main:design', resets: ['main:design', 'main:ok'] },
    ]);
    const v = foldAll(log).view().run;
    expect(v.items.find((i) => i.kind === 'halt')).toMatchObject({ expired: true });
    expect(v.items.find((i) => i.kind === 'gate')?.answered?.by).toBe('elsewhere');
    expect(row(v, 'main.design').tries).toEqual({ k: 2, max: 2, loop: 'main.c1' });
  });
});

describe('RV22 a permission inside a turn is an item for the person', () => {
  const asking =
    (allow: { got?: string | undefined }): Answer =>
    async (i, ctx) => {
    if (i.kind !== 'turn') return undefined;
    ctx.onMessage(() => true);
    allow.got = await ctx.permission({ title: 'Bash: rm -rf dist', detail: 'rm -rf dist', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }, { id: 'deny', label: 'Deny' }] });
    return undefined;
  };

  it('RV22: its options, the tool, its lane; the answer goes back and is recorded', async () => {
    const got: { got?: string | undefined } = {};
    const d = await drive(planOf([agent('design')], [['design']]), { answer: asking(got) });
    const v = viewOf(d).run;
    const it = openItem(v, 'permission');
    expect(it).toMatchObject({ key: 'main.design', step: 'Design', asks: 'a-design', question: 'Allow Bash: rm -rf dist?', lane: v.lanes[0]?.id, tool: { title: 'Bash: rm -rf dist', detail: 'rm -rf dist' } });
    expect(it.answers).toEqual([
      { id: 'allow', label: 'Allow', kind: 'allow_once' },
      { id: 'deny', label: 'Deny' },
    ]);
    expect(v.state).toBe('needs-you');
    await d.run.answer({ item: it.id, answer: 'allow' });
    await d.settle();
    expect(got.got).toBe('allow');
    expect(viewOf(d).run.items[0]?.answered).toMatchObject({ answer: 'allow', label: 'Allow' });
  });

  it('RV22: unanswered when its turn ends (here: Stop), it expires; the run is stopped, not waiting', async () => {
    const d = await drive(planOf([agent('design')], [['design']]), { answer: asking({}) });
    await d.run.stop();
    const v = viewOf(d);
    expect(v.run.items[0]).toMatchObject({ kind: 'permission', expired: true });
    expect(v.run.state).toBe('stopped');
    expect(v.run.open).toBe(0);
    expect(v.run.answersNow).toBeUndefined();
    expect(v.lines.at(-1)).toMatchObject({ kind: 'notice', text: 'The run was stopped.' });
    await d.run.resume();
    await d.settle();
    const r = viewOf(d);
    expect(r.lines.some((l) => l.text === 'The run goes on.')).toBe(true);
    expect(r.run.items.filter((i) => !i.expired && !i.answered)).toHaveLength(1);
  });
});

describe('RV23 items: open ones first, newest first', () => {
  it('RV23: the open item comes before answered and expired ones, whatever their age', async () => {
    const d = await drive(reviewPlan());
    await d.run.answer({ item: openItem(viewOf(d).run, 'gate').id, answer: 'needs-work', comment: 'a' });
    await d.settle();
    const v = viewOf(d).run;
    expect(v.items.map((i) => (i.answered ? 'answered' : 'open'))).toEqual(['open', 'answered']);
    expect(v.open).toBe(1);
  });
});
