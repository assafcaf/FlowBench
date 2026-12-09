/**
 * Runs screens (design §4, §6 Web): routes, the state words, the notification plan, the store
 * reducer, the needs-you card's view model, and the list's one line. Fixtures follow §3.3.
 */
import { describe, expect, it } from 'vitest';
import { href, inProject, isEditable, parseLocation, parseRoute, runHref, runsHref } from '../../src/store/route';
import { RUN_STATE, STEP_STATUS, duration, stepWord, triesWord } from '../../src/runs/words';
import { createNotifier, endPlan, notifyPlan, openHref, type Where } from '../../src/runs/notify';
import { initialRuns, listOrder, mergeStep, needWord, openByProject, openCount, projectOpen, projectRuns, reduceRuns, runTitle, type RunsState } from '../../src/runs/store';
import { SAY_WHAT, cardView, checkAnswer, pastOf, replyTarget } from '../../src/runs/needsModel';
import { launchOrder, lastFolder, rowLine, workflowsOf } from '../../src/runs/listModel';
import { stepTime } from '../../src/runs/graph';
import { atWork, parseTarget, targetValue } from '../../src/runs/TalkPanel';
import { agentHint, endWord, runVoiceName } from '../../src/runs/words';
import { ACT_LABEL, checkingSteps, commandsOf, defaultFolder, folderOrder, folderState, liveSteps, openNote, pendingSteps, primaryLabel, repoNameProblem, runBlocker, settingsMissing, runTitle as runButtonTitle } from '../../src/runs/dialogModel';
import type { Subscribe, TopicFrame } from '@flowbench/gateway-client';
import { followLaunches, launch, parseEvent, readFolders, planLaunch, runPath, type LaunchPlan, type LaunchStep, type NeedsItem, type RunFolder, type RunState, type RunSummary, type RunView, type StepStatus } from '../../src/runs/api';
import { exampleDoc } from '../../src/store/persist';
import type { Talk } from '../../src/runs/api';
import { runsBusy } from '../../vite.config';

const summary = (o: Partial<RunSummary> = {}): RunSummary => ({
  rid: 'a1b2c3-feature-1',
  runId: 'feature-1',
  folder: '/w/flowbench',
  folderName: 'flowbench',
  command: '/feature',
  workflow: 'Feature',
  workflowId: 'main',
  state: 'running',
  startedAt: '2026-11-30T07:00:00Z',
  open: 0,
  ...o,
});

const gate = (o: Partial<NeedsItem> = {}): NeedsItem => ({
  id: 'a1b2c3-feature-1:gate:main.approve-design:2026-11-30T07:40:00Z',
  rid: 'a1b2c3-feature-1',
  kind: 'gate',
  key: 'main.approve-design',
  step: 'Approve design',
  asks: 'tech-lead',
  question: 'Build this design?',
  answers: [
    { id: 'approve', label: 'Approve', consequence: 'On to Implement' },
    { id: 'reject', label: 'Reject', needsComment: true, consequence: 'Back to Design · try 2 of 3' },
  ],
  show: [{ path: '.work/runs/feature-1/design.md', name: 'design.md' }],
  since: '2026-11-30T07:40:00Z',
  ...o,
});

describe('routes', () => {
  it('runs live in the project: #/p/<project>/runs and #/p/<project>/runs/<rid>', () => {
    expect(parseLocation('#/p/demo/runs')).toEqual({ project: 'demo', route: { screen: 'runs' } });
    expect(parseLocation('#/p/demo/runs/a1b2c3-feature-1')).toEqual({ project: 'demo', route: { screen: 'run', rid: 'a1b2c3-feature-1' } });
    expect(href({ screen: 'runs' }, 'demo')).toBe('#/p/demo/runs');
    expect(href({ screen: 'run', rid: 'a b' }, 'demo')).toBe('#/p/demo/runs/a%20b');
    expect(runHref('r1', 'other')).toBe('#/p/other/runs/r1');
    expect(runsHref('demo')).toBe('#/p/demo/runs');
    expect(parseLocation(runHref('a b', 'demo')).route).toEqual({ screen: 'run', rid: 'a b' });
    expect(inProject({ screen: 'runs' })).toBe(true);
    expect(inProject({ screen: 'run', rid: 'x' })).toBe(true);
    expect(isEditable({ screen: 'runs' })).toBe(false);
    expect(isEditable({ screen: 'run', rid: 'x' })).toBe(false);
  });
  it('the old unscoped links still parse (the app rewrites them into a project); extra segments are not found', () => {
    expect(parseLocation('#/runs')).toEqual({ project: null, route: { screen: 'runs' } });
    expect(parseLocation('#/runs/a1b2c3-feature-1')).toEqual({ project: null, route: { screen: 'run', rid: 'a1b2c3-feature-1' } });
    // the unscoped form is written only when no project is known
    expect(href({ screen: 'runs' }, '')).toBe('#/runs');
    expect(href({ screen: 'run', rid: 'r' }, '')).toBe('#/runs/r');
    expect(parseRoute('#/runs/x/y').screen).toBe('notfound');
    expect(parseLocation('#/p/demo/runs/x/y').route).toEqual({ screen: 'notfound', path: 'runs/x/y', scoped: true });
  });
});

describe('words', () => {
  it('every run state and step status is a glyph and a word', () => {
    const states: RunState[] = ['running', 'needs-you', 'stopped', 'done', 'failed', 'abandoned'];
    expect(states.map((s) => RUN_STATE[s].word)).toEqual(['Running', 'Needs you', 'Stopped', 'Done', 'Failed', 'Abandoned']);
    expect(states.map((s) => RUN_STATE[s].icon)).toEqual(['running', 'message', 'stop', 'check', 'error', 'blocked']);
    const statuses: StepStatus[] = ['start', 'done', 'failed', 'rejected', 'blocked', 'skip'];
    for (const s of statuses) expect(STEP_STATUS[s].word && STEP_STATUS[s].icon).toBeTruthy();
    expect(statuses.map((s) => STEP_STATUS[s].word)).toEqual(['Running', 'Done', 'Failed', 'Rejected', 'Blocked', 'Skipped']);
    expect(stepWord({}).word).toBe('Not started');
    expect(triesWord({ k: 2, max: 3 })).toBe('try 2 of 3');
  });
  it('durations read plainly', () => {
    expect(duration(4000)).toBe('4 s');
    expect(duration(12 * 60000)).toBe('12 min');
    expect(duration(64 * 60000)).toBe('1 h 4 min');
  });
  it('a step time says running while it runs', () => {
    const now = Date.parse('2026-11-30T07:13:00Z');
    expect(stepTime({ key: 'k', name: 'n', kind: 'agent', depth: 0, status: 'start', startedAt: '2026-11-30T07:10:00Z' }, now)).toBe('running 3 min');
    expect(stepTime({ key: 'k', name: 'n', kind: 'agent', depth: 0, status: 'done', startedAt: '2026-11-30T07:00:00Z', endedAt: '2026-11-30T07:05:00Z' }, now)).toBe('5 min');
    expect(stepTime({ key: 'k', name: 'n', kind: 'agent', depth: 0 }, now)).toBe('');
  });
  it('a step with an open wait reads Needs you, with the needs glyph, whatever its status', () => {
    const now = Date.parse('2026-11-30T07:13:00Z');
    expect(stepWord({ waiting: true })).toEqual(RUN_STATE['needs-you']);
    expect(stepWord({ status: 'start', waiting: true }).word).toBe('Needs you');
    expect(stepWord({ status: 'start', waiting: true }).icon).toBe('message');
    expect(stepTime({ key: 'k', name: 'n', kind: 'gate', depth: 0, status: 'start', waiting: true, startedAt: '2026-11-30T07:10:00Z' }, now)).toBe('waiting 3 min');
  });
});

describe('notifyPlan', () => {
  const w = (o: Partial<Where>): Where => ({ visible: true, onThatRun: false, permission: 'default', ...o });
  it('on the run: nothing; visible elsewhere: a toast', () => {
    expect(notifyPlan(gate(), w({ onThatRun: true }))).toBe('none');
    expect(notifyPlan(gate(), w({}))).toBe('toast');
  });
  it('hidden: a system notification only with permission', () => {
    expect(notifyPlan(gate(), w({ visible: false, permission: 'granted' }))).toBe('system');
    expect(notifyPlan(gate(), w({ visible: false, permission: 'denied' }))).toBe('toast');
    expect(notifyPlan(gate(), w({ visible: false, permission: 'default' }))).toBe('toast');
  });
  it('an answered or expired item never notifies', () => {
    expect(notifyPlan(gate({ answered: { answer: 'approve', label: 'Approve', at: 'x', by: 'you' } }), w({ visible: false, permission: 'granted' }))).toBe('none');
    expect(notifyPlan(gate({ expired: true }), w({}))).toBe('none');
  });
  it('done, failed and abandoned: a passive toast only off the run', () => {
    for (const s of ['done', 'failed', 'abandoned'] as const) {
      expect(endPlan(s, { onThatRun: false })).toBe('toast');
      expect(endPlan(s, { onThatRun: true })).toBe('none');
    }
    expect(endPlan('running', { onThatRun: false })).toBe('none');
    expect(endPlan('stopped', { onThatRun: false })).toBe('none');
  });
});

describe('notifier', () => {
  it('notifies a new open item once, never a step change; closes it when answered', async () => {
    const toasts: string[] = [];
    const closed: string[] = [];
    let items = [gate()];
    let visible = true;
    const n = createNotifier({
      where: () => ({ visible, onThatRun: false, permission: 'granted' }),
      toast: (t) => toasts.push(t),
      open: () => undefined,
      items: async () => items,
      system: (_t, _b, tag) => () => closed.push(tag),
    });
    // a step change (same open count) says nothing
    await n.summary(summary(), summary({ current: 'Implement' }));
    expect(toasts).toEqual([]);
    await n.summary(summary(), summary({ state: 'needs-you', open: 1 }));
    expect(toasts).toEqual(['Feature needs you: Build this design?']);
    // the same item again: not news
    await n.summary(summary({ open: 0 }), summary({ state: 'needs-you', open: 1 }));
    expect(toasts.length).toBe(1);
    // hidden, a second item: a system notification, closed once it is answered
    visible = false;
    const second = gate({ id: 'second', question: 'Ship it?' });
    items = [second, gate()];
    await n.summary(summary({ open: 1 }), summary({ state: 'needs-you', open: 2 }));
    expect(closed).toEqual([]);
    items = [{ ...second, answered: { answer: 'approve', label: 'Approve', at: 'x', by: 'you' } }, gate()];
    await n.summary(summary({ open: 2 }), summary({ state: 'running', open: 1 }));
    expect(closed).toEqual(['second']);
  });
  it('a run that ends toasts when you are elsewhere', async () => {
    const toasts: string[] = [];
    const n = createNotifier({ where: () => ({ visible: true, onThatRun: false, permission: 'default' }), toast: (t) => toasts.push(t), open: () => undefined, items: async () => [] });
    await n.summary(summary(), summary({ state: 'done' }));
    expect(toasts).toEqual(['Feature · flowbench: Done']);
  });
});

describe('notification Open', () => {
  it('goes to the run in its own project; a run from before projects, or of a project not here, opens in the open one', () => {
    expect(openHref({ rid: 'r1', project: 'other' })).toBe('#/p/other/runs/r1');
    expect(openHref({ rid: 'r1', project: 'gone' }, (p) => p !== 'gone')).toBe(runHref('r1'));
    expect(openHref({ rid: 'r1' })).toBe(runHref('r1'));
  });
  it('the notifier opens with the run’s project', async () => {
    const opened: Array<[string, string | undefined]> = [];
    const toasts: Array<() => void> = [];
    const n = createNotifier({ where: () => ({ visible: true, onThatRun: false, permission: 'default' }), toast: (_t, open) => open && toasts.push(open), open: (rid, p) => opened.push([rid, p]), items: async () => [gate()] });
    await n.summary(summary({ project: 'other' }), summary({ project: 'other', state: 'needs-you', open: 1 }));
    toasts[0]!();
    expect(opened).toEqual([['a1b2c3-feature-1', 'other']]);
  });
});

describe('runs in a project', () => {
  const runs = [summary({ rid: 'a', project: 'p1', open: 1 }), summary({ rid: 'b', project: 'p2', open: 2 }), summary({ rid: 'c', open: 1 }), summary({ rid: 'd', project: 'p1', open: 0 })];
  it('a project lists its own runs, and the ones from before projects apart', () => {
    const { mine, before } = projectRuns(runs, 'p1');
    expect(mine.map((r) => r.rid)).toEqual(['a', 'd']);
    expect(before.map((r) => r.rid)).toEqual(['c']);
  });
  it('the Runs badge counts that project’s open items (and the ones from before projects)', () => {
    expect(projectOpen(runs, 'p1')).toBe(2);
    expect(projectOpen(runs, 'p2')).toBe(3);
    expect(projectOpen(runs, 'p3')).toBe(1);
  });
  it('the project switcher says "n need you" per project', () => {
    expect([...openByProject(runs)]).toEqual([
      ['p1', 1],
      ['p2', 2],
    ]);
    expect(needWord(1)).toBe('1 needs you');
    expect(needWord(3)).toBe('3 need you');
  });
  it('the workflow filter lists each workflow once', () => {
    expect(workflowsOf([summary(), summary({ rid: 'x', workflowId: 'hotfix', workflow: 'Hotfix' }), summary({ rid: 'y' })])).toEqual([
      { id: 'main', name: 'Feature' },
      { id: 'hotfix', name: 'Hotfix' },
    ]);
  });
});

describe('store', () => {
  it('a summary event adds or replaces the run, newest first', () => {
    let s = initialRuns();
    s = reduceRuns(s, { type: 'summary', run: summary() });
    s = reduceRuns(s, { type: 'summary', run: summary({ rid: 'new', startedAt: '2026-11-30T08:00:00Z' }) });
    expect(s.runs.map((r) => r.rid)).toEqual(['new', 'a1b2c3-feature-1']);
    s = reduceRuns(s, { type: 'summary', run: summary({ state: 'needs-you', open: 2 }) });
    expect(s.runs.find((r) => r.rid === 'a1b2c3-feature-1')?.state).toBe('needs-you');
    expect(s.runs.length).toBe(2);
    expect(openCount(s.runs)).toBe(2);
    expect(listOrder(s.runs)[0]!.rid).toBe('a1b2c3-feature-1');
  });
  it('a line event appends to the open run page only', () => {
    const line = { at: '2026-11-30T07:05:00Z', kind: 'text' as const, text: 'Hello' };
    let s: RunsState = { ...initialRuns(), view: { rid: 'r', lines: [] } };
    s = reduceRuns(s, { type: 'line', rid: 'other', line });
    expect(s.view?.lines).toEqual([]);
    s = reduceRuns(s, { type: 'line', rid: 'r', line });
    expect(s.view?.lines).toEqual([line]);
    expect(s.view?.lastEventAt).toBe(line.at);
  });
  it('a summary for the open run updates its view; the title follows', () => {
    const run: RunView = { ...summary(), steps: [], lanes: [], items: [], files: [] };
    let s: RunsState = { ...initialRuns(), view: { rid: run.rid, run, lines: [] } };
    s = reduceRuns(s, { type: 'summary', run: summary({ state: 'stopped' }) });
    expect(s.view?.run?.state).toBe('stopped');
    expect(runTitle(s, run.rid)).toBe('Feature · flowbench');
    expect(runTitle(initialRuns(), 'unknown')).toBe('unknown');
  });
  it('a summary with no open items drops its kept items', () => {
    let s: RunsState = { ...initialRuns(), items: { [summary().rid]: [gate()] } };
    s = reduceRuns(s, { type: 'summary', run: summary({ open: 0 }) });
    expect(s.items).toEqual({});
  });
  it('launch events keep the newest step of each stage, in stage order, per token', () => {
    let s = initialRuns();
    s = reduceRuns(s, { type: 'launch', token: 't', step: { stage: 'start', state: 'running', text: 'Starts /mini' } });
    s = reduceRuns(s, { type: 'launch', token: 't', step: { stage: 'compile', state: 'done', text: 'v4 compiles' } });
    s = reduceRuns(s, { type: 'launch', token: 't', step: { stage: 'start', state: 'done', text: 'Run 1 started' } });
    expect(s.launches.t!.map((x) => `${x.stage}:${x.state}`)).toEqual(['compile:done', 'start:done']);
    expect(mergeStep(undefined, { stage: 'start', state: 'todo', text: '' }).length).toBe(1);
    expect(parseEvent({ type: 'launch', token: 't', step: { stage: 'check', state: 'done', text: 'clean' } })?.type).toBe('launch');
  });
  it('the launch topic carries launch progress only: anything else is ignored', () => {
    expect(parseEvent({ type: 'summary', run: summary() })).toBeUndefined();
    expect(parseEvent({ type: 'line', rid: 'r', line: { at: 'x', kind: 'text', text: 't' } })).toBeUndefined();
    expect(parseEvent('not json')).toBeUndefined();
    expect(parseEvent(null)).toBeUndefined();
    expect(parseEvent({ type: 'other' })).toBeUndefined();
    expect(parseEvent({ type: 'launch', token: '', step: { stage: 'x' } })).toBeUndefined();
  });
});

describe('NeedsCard view', () => {
  const now = Date.parse('2026-11-30T07:52:00Z');
  it('an open gate: who asks, its answers, a comment field, the advancing one primary', () => {
    const v = cardView(gate(), now);
    expect(v.open).toBe(true);
    expect(v.head).toBe('Approve design · you decide');
    expect(v.buttons.map((b) => [b.label, b.primary])).toEqual([
      ['Approve', true],
      ['Reject', false],
    ]);
    expect(v.comment).toBe(true);
  });
  it('one primary per view: a card that is not the first has no primary', () => {
    expect(cardView(gate(), now, false).buttons.some((b) => b.primary)).toBe(false);
  });
  it('a required comment: pressing without one asks for it', () => {
    expect(checkAnswer({ needsComment: true }, '  ')).toBe(SAY_WHAT);
    expect(checkAnswer({ needsComment: true }, 'tighten §3')).toBeUndefined();
    expect(checkAnswer({}, '')).toBeUndefined();
  });
  it('after an answer: one line, no buttons', () => {
    const at = new Date('2026-11-30T07:45:00Z');
    const v = cardView(gate({ answered: { answer: 'approve', label: 'Approve', comment: 'looks good', at: at.toISOString(), by: 'you' } }), now);
    expect(v.open).toBe(false);
    expect(v.buttons).toEqual([]);
    expect(v.outcome).toMatch(/^Approved by you · \d\d:\d\d · ‘looks good’$/);
    expect(cardView(gate({ answered: { answer: 'approve', label: 'approve', at: at.toISOString(), by: 'elsewhere' } }), now).outcome).toBe('Answered elsewhere · approve');
    expect(cardView(gate({ kind: 'permission', expired: true }), now).outcome).toMatch(/^Expired/);
  });
  it('a halt you retried whose step then passed says so; a long note folds to its start', () => {
    const note = 'Port 5173 is free: pid 2784 (the compiler-app Vite dev server) was stopped, and a follow-up check found no listener on 5173.';
    const halt = gate({ kind: 'halt', step: 'Red for the right reason?', answered: { answer: 'retry', label: 'Retry', comment: note, at: '2026-11-30T07:33:00Z', by: 'you' } });
    expect(cardView(halt, now, true, 'done').head).toBe('Red for the right reason? passed after a retry');
    expect(cardView(halt, now, true, 'start').head).toBe('Red for the right reason? halted');
    const v = cardView(halt, now);
    expect(v.full).toBe(note);
    expect(v.outcome).toMatch(/‘Port 5173 is free: .*…’$/);
    expect(v.outcome!.length).toBeLessThan(note.length);
  });
  it('a halt: Retry primary, Abandon… danger and asked for in its own confirm', () => {
    const halt = gate({
      kind: 'halt',
      asks: undefined,
      question: 'Tests failed three times',
      answers: [
        { id: 'retry', label: 'Retry', consequence: 'Runs Implement again from its brief', takesNote: true },
        { id: 'abandon', label: 'Abandon…', needsComment: true, consequence: 'Ends the run for good' },
      ],
      show: [],
    });
    const v = cardView(halt, now);
    expect(v.head).toBe('Approve design halted');
    expect(v.buttons.map((b) => [b.id, b.primary, b.danger])).toEqual([
      ['retry', true, false],
      ['abandon', false, true],
    ]);
    expect(v.comment).toBe(true); // an optional note goes with Retry
    expect(v.commentLabel).toContain('Note for the retry');
  });
  it('a halt whose way on reaches no agent takes no note; one with Continue names both ways its one note goes with (ADR-0051)', () => {
    const base = { kind: 'halt' as const, asks: undefined, question: 'Lint failed', show: [] };
    const none = cardView(gate({ ...base, answers: [{ id: 'retry', label: 'Retry', consequence: 'Runs Lint again' }, { id: 'abandon', label: 'Abandon…', needsComment: true }] }), now);
    expect(none.comment).toBe(false);
    const cont = cardView(
      gate({ ...base, answers: [{ id: 'retry', label: 'Retry', takesNote: true }, { id: 'continue', label: 'Continue', needsComment: true }, { id: 'abandon', label: 'Abandon…', needsComment: true }] }),
      now,
    );
    expect(cont.comment).toBe(true);
    expect(cont.commentLabel).toBe('Note for Retry or Continue: what to do differently (Continue needs one)');
    expect(checkAnswer({ needsComment: true }, ' ')).toBe(SAY_WHAT);
    const went = gate({ ...base, answers: [], answered: { answer: 'continue', label: 'Continue', at: '2026-11-30T07:33:00Z', by: 'you' } });
    expect(cardView(went, now, true, 'done').head).toBe('Approve design passed after it continued');
  });
  it("the run's own halt names no step: The run halted, Retry or Put back primary, Abandon… danger, no note, no id in its words (ADR-0051 amendment 2)", () => {
    const why = 'Every step is through, but the engine could not read what the run left in its checkout, so the run has not ended: the clone is damaged. Retry reads it again; Abandon ends the run.';
    const abandon = { id: 'abandon', label: 'Abandon…', needsComment: true, consequence: 'Ends the run for good' };
    const runHalt = (answers: NeedsItem['answers']): NeedsItem => ({ id: 'halt12', rid: 'a1b2c3-feature-1', kind: 'halt', halt: 'worker', asks: 'the run', question: why, answers, show: [], since: '2026-11-30T07:40:00Z' });
    const v = cardView(runHalt([{ id: 'retry', label: 'Retry', consequence: 'Reads what the run left in its checkout again, then ends the run' }, abandon]), now);
    expect(v.head).toBe('The run halted');
    expect(v.buttons.map((b) => [b.label, b.primary, b.danger])).toEqual([
      ['Retry', true, false],
      ['Abandon…', false, true],
    ]);
    expect(v.comment).toBe(false);
    const off = cardView(runHalt([{ id: 'rebranch', label: 'Put the checkout back on the run branch and read it again', consequence: 'Switches the checkout back to flowbench/r1 (never forced), then reads what the run left and ends the run' }, abandon]), now);
    expect(off.head).toBe('The run halted');
    expect(off.buttons.map((b) => [b.label, b.primary])).toEqual([
      ['Put the checkout back on the run branch and read it again', true],
      ['Abandon…', false],
    ]);
    // every instruction in the why comes with its button; the halt's id is never in visible text
    for (const c of [v, off]) {
      expect(c.buttons.some((b) => b.label.startsWith('Abandon'))).toBe(true);
      expect([c.head, ...c.buttons.flatMap((b) => [b.label, b.consequence ?? ''])].join(' ')).not.toContain('halt12');
    }
    const done = cardView({ ...runHalt([]), answered: { answer: 'retry', label: 'Retry', at: '2026-11-30T07:45:00Z', by: 'you' } }, now);
    expect(done.outcome).toMatch(/^Retried by you/);
  });
  it('a permission keeps the agent’s option names; reject is never the primary', () => {
    const p = gate({
      kind: 'permission',
      step: undefined,
      asks: undefined,
      answers: [
        { id: 'r', label: 'Reject', kind: 'reject_once' },
        { id: 'a', label: 'Always allow Bash(npm test:*)', kind: 'allow_always' },
      ],
    });
    const v = cardView(p, now);
    expect(v.head).toBe('An agent asks');
    expect(v.buttons.find((b) => b.primary)?.label).toBe('Always allow Bash(npm test:*)');
    expect(v.comment).toBe(false);
  });
  it('past tense of answer words', () => {
    expect(pastOf('Approve')).toBe('Approved');
    expect(pastOf('Reject')).toBe('Rejected');
    expect(pastOf('Retry')).toBe('Retried');
    expect(pastOf('Send')).toBe('Sent');
    expect(pastOf('Abandon…')).toBe('Abandoned');
  });
});

describe('runs list and start dialog', () => {
  it('a row says the question when it needs you, else where it is or how it ended', () => {
    expect(rowLine(summary({ state: 'needs-you', open: 1 }), [gate()])).toBe('Approve design: Build this design?');
    expect(rowLine(summary({ current: 'Implement' }), undefined)).toBe('At Implement');
    expect(rowLine(summary({ state: 'stopped', note: 'Interrupted when the server stopped' }), undefined)).toBe('Interrupted when the server stopped');
    expect(rowLine(summary({ state: 'done' }), undefined)).toBe('');
  });
});

const step = (stage: LaunchStep['stage'], state: LaunchStep['state'], text = ''): LaunchStep => ({ stage, state, text });
const plan = (o: Partial<LaunchPlan> = {}): LaunchPlan => ({
  token: 't1',
  folder: '/w/app',
  folderName: 'app',
  branch: 'main',
  harness: { name: 'feature', version: '0.1.0', hash: 'ef3671c8aa' },
  command: '/feature',
  workflowName: 'Feature',
  inputs: [],
  files: [{ path: '.claude/agents/a.md', action: 'create' }],
  steps: [step('compile', 'done'), step('check', 'done'), step('start', 'todo')],
  ok: true,
  ...o,
});

describe('Run button', () => {
  const doc = exampleDoc();
  const v = { n: 4, doc, verdict: { runnable: true as const, entries: [doc.root] } };
  it('runs the saved version; says why it cannot, in words', () => {
    expect(runBlocker({ version: v, workflow: doc.root })).toBeUndefined();
    expect(runBlocker({ offline: true, version: v, workflow: doc.root })).toBe('The runs service does not answer. Check that FlowBench is running');
    expect(runBlocker({ workflow: doc.root })).toBe('Save a version to run it');
    const sub = doc.workflows.find((w) => w.steps.some((s) => s.kind === 'trigger' && s.on === 'called'));
    expect(sub).toBeDefined();
    expect(runBlocker({ version: v, workflow: sub!.id })).toBe('Add a Trigger to run it');
    expect(runBlocker({ version: { ...v, verdict: { runnable: false, problems: [{ message: 'Connect "Plan".' }] } }, workflow: doc.root })).toBe('v4 won\'t run yet: Connect "Plan".');
  });
  it('with a draft open, the tooltip says the draft is not in it', () => {
    expect(runButtonTitle(4, undefined)).toBe('Runs v4, the saved version');
    expect(runButtonTitle(4, 3)).toBe("Runs v4, the saved version. Your draft's 3 changes are not in it.");
    expect(runButtonTitle(4, 1)).toBe("Runs v4, the saved version. Your draft's 1 change is not in it.");
  });
  it('the commands are the workflow’s started Triggers', () => {
    const c = commandsOf(doc, doc.root);
    expect(c.length).toBeGreaterThan(0);
    expect(c[0]!.command.startsWith('/')).toBe(true);
  });
});

describe('Run dialog', () => {
  it('the primary runs a plan that can run, and looks again at one that cannot: nothing is written either way', () => {
    expect(primaryLabel(plan())).toBe('Run');
    expect(primaryLabel(plan({ ok: false }))).toBe('Look again');
    expect(primaryLabel(undefined)).toBe('Look again');
  });
  it('every action a fix can name has its button (QA P5-4)', () => {
    expect(ACT_LABEL).toEqual({ look: 'Look again', replace: "Use the workflow's version", workflow: 'Open the workflow', settings: 'Open Settings › Runs', draft: 'Open as draft', republish: 'Publish again' });
  });
  it('a repo row has one state: only a folder that is not a repository cannot be picked (ADR-0048)', () => {
    const f = (o: Partial<RunFolder>): RunFolder => ({ path: '/w/a', name: 'a', dressed: false, commands: [], git: { repo: true, branch: 'main', dirty: 0 }, ...o });
    expect(folderState(f({}))).toEqual({ icon: 'check', text: 'Runs from main', ok: true });
    // the harness it holds, a run's branch, changes not committed: none stops a run, which starts from the commit on its own branch
    expect(folderState(f({ harness: { name: 'x', version: '1' } }))).toEqual({ icon: 'check', text: 'Runs from main', ok: true });
    expect(folderState(f({ git: { repo: true, branch: 'flowbench/run-1', dirty: 2, base: 'main' } }))).toEqual({ icon: 'check', text: 'Runs from flowbench/run-1', ok: true });
    expect(folderState(f({ git: { repo: true, dirty: 0 } }))).toMatchObject({ text: 'Runs from its commit', ok: true });
    // unfinished runs here do not stop a new one: the row says how many
    expect(folderState(f({ open: { rid: 'x-r1', runId: 'r1', state: 'needs-you', count: 2 } }))).toEqual({ icon: 'check', text: 'Runs from main · 2 runs open here', ok: true });
    expect(folderState(f({ git: { repo: false, dirty: 0 } }))).toEqual({ icon: 'error', text: 'Not a git repository', ok: false, fix: { text: 'Make it a git repository yourself (git init in that folder), or add it from Repositories.', act: 'look' } });
    // a .git pointing outside (a worktree or submodule): can't run here, and no "make it a repository"
    expect(folderState(f({ git: { repo: false, dirty: 0, outside: 'C:/src/app/.git/worktrees/a' } }))).toEqual({ icon: 'error', text: 'Can\'t run here · a worktree or submodule, its repository is outside this folder', ok: false });
    const order = folderOrder([f({ name: 'c' }), f({ name: 'b', git: { repo: false, dirty: 0 } }), f({ name: 'a' }), f({ name: 'z', recent: true })], (x) => folderState(x).ok);
    expect(order.map((x) => x.name)).toEqual(['z', 'a', 'c', 'b']);
  });

  it('picks the asked-for, the recent, or the only usable repository', () => {
    const f = (name: string, o: Partial<RunFolder> = {}): RunFolder => ({ name, path: `/r/${name}`, ...o }) as RunFolder;
    const ok = (x: RunFolder) => x.name !== 'blocked';
    expect(defaultFolder([f('demo')], ok)).toBe('/r/demo');
    expect(defaultFolder([f('demo'), f('blocked')], ok)).toBe('/r/demo');
    expect(defaultFolder([f('a'), f('b')], ok)).toBeUndefined();
    expect(defaultFolder([f('a'), f('b', { recent: true })], ok)).toBe('/r/b');
    expect(defaultFolder([f('a'), f('b', { recent: true })], ok, '/r/a')).toBe('/r/a');
    expect(defaultFolder([f('blocked')], ok, '/r/blocked')).toBeUndefined();
  });

  it('checks a new repository name as the server does, and names the settings still empty', () => {
    expect(repoNameProblem('')).toBe('Give it a name.');
    expect(repoNameProblem('todo-app')).toBeUndefined();
    expect(repoNameProblem('../x')).toMatch(/letters, digits/);
    expect(repoNameProblem('x.')).toMatch(/letters, digits/);
    expect(repoNameProblem('Mini-Repo', ['mini-repo'])).toBe('There is already a repository named Mini-Repo.');
    expect(settingsMissing({ settings: [{ name: 'a' }, { name: 'b' }] }, { a: ' x ', b: '  ' })).toEqual(['b']);
    // a need with a hint counts as picked until the person changes it
    expect(settingsMissing({ settings: [{ name: 'use_tracker', need: 'tracker', hint: 'linear' }, { name: 'use_docs', need: 'docs' }] }, {})).toEqual(['use_docs']);
    expect(settingsMissing({}, {})).toEqual([]);
  });
  it('while it runs: the stream replaces the plan’s rows; one row runs at a time', () => {
    const p = plan().steps;
    expect(liveSteps(p, undefined).map((s) => s.state)).toEqual(['running', 'todo', 'todo']);
    const heard = [step('compile', 'done'), step('check', 'done')];
    expect(liveSteps(p, heard).map((s) => s.state)).toEqual(['done', 'done', 'running']);
    expect(liveSteps(p, [step('compile', 'done'), step('check', 'failed')]).map((s) => s.state)).toEqual(['done', 'failed', 'todo']);
  });
  it('while it looks again, Check shows it is checking and no row keeps an answer from before (QA P10-2)', () => {
    const p = [step('compile', 'done'), { ...step('check', 'failed'), fix: { text: 'Sign in.', act: 'settings' as const } }, step('start', 'todo')];
    const rows = checkingSteps(p, 'shop');
    expect(rows.map((s) => s.state)).toEqual(['done', 'running', 'todo']);
    expect(rows[1]).toEqual({ stage: 'check', state: 'running', text: 'Checking shop…' });
  });
});

describe('run files', () => {
  it("names a run file from the run's folder: an older path's .work/runs/<run>/ goes", () => {
    expect(runPath('.work/runs/run-1/output/a.log')).toBe('output/a.log');
    expect(runPath('.work/runs/run-1/')).toBe('');
    expect(runPath('spec.md')).toBe('spec.md');
    expect(runPath('out/')).toBe('out');
  });
  it('every POST says it is JSON', async () => {
    const seen: Array<string | null> = [];
    const f = (async (_u: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('content-type'));
      return new Response('{"ok":true,"rid":"r"}', { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await planLaunch({ project: 'p1', workflow: 'main', version: 4, doc: {}, folder: '/w' }, f).catch(() => undefined);
    await launch({ token: 't', inputs: {} }, f);
    expect(seen).toEqual(Array(2).fill('application/json'));
  });
  it('the list and the folders ask for the project; a launch that the repo outran answers a new plan', async () => {
    const urls: string[] = [];
    const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const clients: Array<string | null> = [];
    const f = (async (u: string, init?: RequestInit) => {
      urls.push(u);
      clients.push(new Headers(init?.headers).get('flowbench-client'));
      if (u.includes('/folders/adding')) return ok({ ok: false, error: 'The agent panel only answers this machine.' }, 403);
      return ok(u.endsWith('/folders?project=p%201') ? { ok: true, folders: [] } : { ok: true, runs: [] });
    }) as typeof fetch;
    // ADR-0033: the list goes through the Gateway (the door takes only a named client); adding is asked of this machine, and its refusal is no error
    expect(await readFolders('p 1', f)).toEqual({ folders: [] });
    expect(urls).toEqual(['/__flowbench/gateway/v1/launch/folders?project=p%201', '/__flowbench/claude/runs/folders/adding?project=p%201']);
    expect(clients).toEqual(['web', null]);
    const again = plan({ token: 't2' });
    expect(await launch({ token: 't', inputs: {} }, (async () => ok({ ok: false, error: 'The repository changed since you looked. This is the plan now.', plan: again }, 409)) as typeof fetch)).toEqual({ ok: false, error: 'The repository changed since you looked. This is the plan now.', plan: again });
    expect(await launch({ token: 't', inputs: {} }, (async () => ok({ ok: false, error: 'x', steps: [step('start', 'failed', 'refused')] })) as typeof fetch)).toMatchObject({ ok: false, steps: [{ stage: 'start' }] });
    expect(await launch({ token: 't', inputs: {} }, (async () => ok({ ok: true, rid: 'r9' })) as typeof fetch)).toEqual({ ok: true, rid: 'r9' });
  });
});

describe('vite reload guard', () => {
  it('a run turn in flight keeps the studio module loaded', () => {
    const g = globalThis as { __flowbenchBusy?: number };
    delete g.__flowbenchBusy;
    expect(runsBusy()).toBe(false);
    g.__flowbenchBusy = 1;
    expect(runsBusy()).toBe(true);
    g.__flowbenchBusy = 0;
    expect(runsBusy()).toBe(false);
    delete g.__flowbenchBusy;
  });
});

describe('Run on the Runs page', () => {
  const started = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  it('offers the workflows you ran most recently first, the rest in their order', () => {
    const runs = [summary({ rid: '1', workflowId: 'c', startedAt: '2026-11-30T07:00:00Z' }), summary({ rid: '2', workflowId: 'b', startedAt: '2026-11-30T09:00:00Z' }), summary({ rid: '3', workflowId: 'c', startedAt: '2026-11-30T08:00:00Z' })];
    expect(launchOrder(started, runs).map((w) => w.id)).toEqual(['b', 'c', 'a']);
    expect(launchOrder(started, []).map((w) => w.id)).toEqual(['a', 'b', 'c']);
  });
  it('starts the dialog on the repo that workflow last ran in', () => {
    const runs = [summary({ rid: '1', workflowId: 'a', folder: '/old', startedAt: '2026-11-29T07:00:00Z' }), summary({ rid: '2', workflowId: 'a', folder: '/new', startedAt: '2026-11-30T07:00:00Z' }), summary({ rid: '3', workflowId: 'b', folder: '/b', startedAt: '2026-11-30T09:00:00Z' })];
    expect(lastFolder(runs, 'a')).toBe('/new');
    expect(lastFolder(runs, 'z')).toBeUndefined();
  });
  it('the dialog counts unfinished runs in a repo', () => {
    expect(openNote({ open: { rid: 'x-r1', runId: 'r1', state: 'needs-you', count: 3 } })).toBe('3 runs open here');
    expect(openNote({})).toBeUndefined();
  });
});

describe('Message the run', () => {
  it('a message goes straight to the agent, never through an orchestrator; old runs still name that voice', () => {
    expect(runVoiceName(true)).toBe('Run');
    expect(runVoiceName(false)).toBe('Orchestrator');
    expect(agentHint('running', 'writer', true)).toBe('It goes straight to writer, which answers while it works.');
    expect(agentHint('needs-you', 'writer', false)).toBe('It goes straight to writer, in its own session.');
    expect(agentHint('running', undefined, true)).toContain('pick one');
    expect(agentHint('done', 'writer', false)).toBe('The run has finished.');
    for (const h of [agentHint('running', 'writer', true), agentHint('needs-you', undefined, false)]) expect(h).not.toMatch(/orchestrator/i);
    const lane = (id: string, state: 'running' | 'waiting' | 'done') => ({ id, state }) as never;
    expect(atWork({ lanes: [lane('e-a', 'done'), lane('e-b', 'running')] })).toBe('e-b');
    expect(atWork({ lanes: [lane('e-a', 'waiting')] })).toBe('e-a');
    expect(atWork({ lanes: [lane('e-a', 'running'), lane('e-b', 'running')] })).toBeUndefined();
    expect(atWork({ lanes: [] })).toBeUndefined();
  });
  it('the Talk to picker round-trips its targets', () => {
    expect(parseTarget('talk:new')).toEqual({ k: 'talk' });
    expect(parseTarget('talk:aaaabbbb')).toEqual({ k: 'talk', tid: 'aaaabbbb' });
    expect(parseTarget('lane:')).toEqual({ k: 'run', lane: '' });
    expect(parseTarget('lane:a-t1')).toEqual({ k: 'run', lane: 'a-t1' });
    expect(targetValue({ k: 'run', lane: 'a-t1' })).toBe('lane:a-t1');
    expect(targetValue({ k: 'talk', about: 'h1' })).toBe('talk:new');
  });
});

describe('Talk beside a run', () => {
  const talk = (o: Partial<Talk> = {}) => ({ id: 'aaaaaaaa', rid: 'r1', title: 'Build halted', startedAt: '2026-11-30T09:00:00Z', ...o });
  const halt = { id: 'h1', rid: 'r1', kind: 'halt' as const, key: 'main.build', step: 'Build', question: 'autocrlf', answers: [], show: [], since: '2026-11-30T09:00:00Z' };
  it('opens the talk about the card, else the asked one, else a new one', async () => {
    const { talkFor } = await import('../../src/runs/TalkPanel');
    const ts = [talk({ id: 'a', about: 'h1' }), talk({ id: 'b' })];
    expect(talkFor(ts, { about: 'h1' })?.id).toBe('a');
    expect(talkFor(ts, { tid: 'b' })?.id).toBe('b');
    expect(talkFor(ts, { about: 'h2' })).toBeUndefined();
    expect(talkFor(ts, {})).toBeUndefined();
  });
  it('a proposal can be applied only when the run can take it', async () => {
    const { proposalState } = await import('../../src/runs/TalkPanel');
    const retry = { id: 'a1', do: 'retry' as const, text: 'go', label: 'Retry with this note' };
    expect(proposalState(retry, talk(), { state: 'needs-you', items: [halt] })).toEqual({ can: true });
    expect(proposalState(retry, talk(), { state: 'needs-you', items: [{ ...halt, answered: { answer: 'retry', label: 'Retry', at: 'x', by: 'you' } }] }).why).toBe('No step is halted now.');
    expect(proposalState(retry, talk({ applied: { a1: { at: 'x' } } }), { state: 'needs-you', items: [halt] })).toEqual({ can: false, done: true });
    expect(proposalState({ id: 'a2', do: 'resume', label: 'Resume' }, talk(), { state: 'running', items: [] }).can).toBe(false);
    expect(proposalState({ id: 'a3', do: 'message', text: 'x', label: 'Send' }, talk(), { state: 'done', items: [] }).why).toBe('The run has finished.');
  });
  it('talk events update the open run view, newest talk first; lines append only once read', async () => {
    const { reduceRuns, initialRuns } = await import('../../src/runs/store');
    let s: RunsState = { ...initialRuns(), view: { rid: 'r1', lines: [], talks: [talk({ id: 'a', startedAt: '2026-11-30T08:00:00Z' })] } };
    s = reduceRuns(s, { type: 'talk', rid: 'r1', talk: talk({ id: 'b', startedAt: '2026-11-30T09:00:00Z' }) });
    expect(s.view!.talks!.map((t) => t.id)).toEqual(['b', 'a']);
    const line = { at: '2026-11-30T09:01:00Z', kind: 'text' as const, text: 'hi' };
    expect(reduceRuns(s, { type: 'talkline', rid: 'r1', tid: 'b', line })).toBe(s);
    s = { ...s, view: { ...s.view!, talkLines: { b: [] } } };
    s = reduceRuns(s, { type: 'talkline', rid: 'r1', tid: 'b', line });
    s = reduceRuns(s, { type: 'talkline', rid: 'r1', tid: 'b', line });
    expect(s.view!.talkLines!.b).toHaveLength(1);
    expect(parseEvent({ type: 'talk', rid: 'r1', talk: talk() })).toBeUndefined();
  });
  it('a refreshed list keeps the view of a talk whose events were read (what it waits on)', async () => {
    const { keepRead } = await import('../../src/runs/store');
    const read = talk({ id: 'a', working: true, permission: { id: 'q1', title: 'Allow?', options: [] } });
    const listed = [talk({ id: 'a' }), talk({ id: 'b' })];
    expect(keepRead(listed, { rid: 'r1', lines: [], talks: [read], talkLines: { a: [] } })).toEqual([read, listed[1]]);
    expect(keepRead(listed, { rid: 'r1', lines: [], talkLines: { a: [] } })).toEqual(listed);
    expect(keepRead(listed, null)).toEqual(listed);
  });
});

describe('Enter sends a message', () => {
  it('Enter sends; Shift+Enter, Alt+Enter and an input method composing do not', async () => {
    const { sendsOnEnter } = await import('../../src/runs/keys');
    expect(sendsOnEnter({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(sendsOnEnter({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(sendsOnEnter({ key: 'Enter', shiftKey: false, altKey: true })).toBe(false);
    expect(sendsOnEnter({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true } })).toBe(false);
    expect(sendsOnEnter({ key: 'a', shiftKey: false })).toBe(false);
  });
});

describe('launch progress on the live stream (ADR-0033, ADR-0050)', () => {
  it('reads the launch topic from the start, passes each live event on, and unsubscribes when the signal ends', () => {
    const got: unknown[] = [];
    const ctl = new AbortController();
    const subs: Array<[string, number]> = [];
    let on: ((f: TopicFrame) => void) | undefined;
    let offs = 0;
    const subscribe: Subscribe = (topic, after, f) => {
      subs.push([topic, after]);
      on = f;
      return () => {
        offs += 1;
      };
    };
    followLaunches((d) => got.push(d), ctl.signal, subscribe);
    on?.({ kind: 'link', state: 'open' });
    on?.({ kind: 'live', event: { type: 'launch', token: 't' } });
    expect(subs).toEqual([['launch', 0]]);
    expect(got).toEqual([{ type: 'launch', token: 't' }]);
    ctl.abort();
    expect(offs).toBe(1);
    followLaunches(() => undefined, ctl.signal, subscribe);
    expect(subs).toHaveLength(1);
  });
});

describe('the message box answers an open question (replyTarget)', () => {
  const q = (id: string, more: Partial<NeedsItem> = {}): NeedsItem => ({ id, rid: 'r1', kind: 'question', question: 'Which?', answers: [{ id: 'reply', label: 'Send', needsComment: true }], show: [], since: '2026-12-04T09:00:00Z', ...more });
  it("the lane's own open question, with its reply option; else the run's first; none once answered", () => {
    const items = [q('a', { lane: 'L1' }), q('b', { lane: 'L2' }), { ...q('g'), kind: 'gate' as const }];
    expect(replyTarget(items, 'L2')).toMatchObject({ item: { id: 'b' }, answer: { id: 'reply' } });
    expect(replyTarget(items)).toMatchObject({ item: { id: 'a' } });
    expect(replyTarget(items, 'L3')).toBeUndefined();
    expect(replyTarget([q('a', { answered: { answer: 'reply', label: 'Send', at: 'x', by: 'you' } }), q('e', { expired: true })])).toBeUndefined();
  });
  it('a question with fixed answers only: the box points at its card', () => {
    const t = replyTarget([q('a', { answers: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] })]);
    expect(t).toMatchObject({ item: { id: 'a' } });
    expect(t?.answer).toBeUndefined();
  });
});

describe('an End block reads the one run state (runs (r))', () => {
  it('never says the run has not reached its end beside a run that has finished', () => {
    expect(endWord('done', true, false)).toBe('The run reached its end.');
    expect(endWord('done', true, true)).toBe('This workflow reached its end.');
    expect(endWord('running', false, false)).toBe('The run has not reached its end yet.');
    expect(endWord('needs-you', false, true)).toBe('This workflow has not reached its end yet.');
    expect(endWord('done', false, false)).toBe('The run finished at another end.');
    expect(endWord('done', false, true)).toBe('This workflow ended at another end.');
    expect(endWord('failed', false, false)).toBe('The run ended without reaching it: failed.');
    expect(endWord('abandoned', false, true)).toBe('The run ended without reaching it: abandoned.');
  });
});

describe('the Run dialog while an update waits (QA P16-3)', () => {
  const line = 'An update is waiting: run npm run update in FlowBench\'s folder.';
  it('stops Check with the line; what came before stays, what comes after waits', () => {
    const plan = [
      { stage: 'compile' as const, state: 'done' as const, text: 'Compiled' },
      { stage: 'agents' as const, state: 'skip' as const, text: 'No agents to check' },
      { stage: 'check' as const, state: 'done' as const, text: 'notes is ready' },
      { stage: 'start' as const, state: 'todo' as const, text: 'Start' },
    ];
    expect(pendingSteps(plan, undefined)).toBe(plan);
    expect(pendingSteps(plan, line)).toEqual([plan[0], plan[1], { stage: 'check', state: 'failed', text: line }, { ...plan[3], state: 'todo' }]);
    // before any plan answers, Check alone says it
    expect(pendingSteps([], line)).toEqual([{ stage: 'check', state: 'failed', text: line }]);
  });
});
