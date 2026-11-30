/**
 * Runs screens (design §4, §6 Web): routes, the state words, the notification plan, the store
 * reducer, the needs-you card's view model, and the list's one line. Fixtures follow §3.3.
 */
import { describe, expect, it } from 'vitest';
import { href, inProject, isEditable, parseLocation, parseRoute, runHref } from '../../src/store/route';
import { RUN_STATE, STEP_STATUS, duration, stepWord, triesWord } from '../../src/runs/words';
import { createNotifier, endPlan, notifyPlan, type Where } from '../../src/runs/notify';
import { initialRuns, listOrder, openCount, reduceRuns, runTitle, type RunsState } from '../../src/runs/store';
import { FOLD_LINES, SAY_WHAT, cardView, checkAnswer, inlinePath, isLong, pastOf } from '../../src/runs/NeedsCard';
import { rowLine } from '../../src/runs/RunsPage';
import { stepTime } from '../../src/runs/RunPage';
import { canRun, folderOrder } from '../../src/runs/StartDialog';
import { abandonRun, answerItem, parseEvent, readRunFile, resumeRun, startRun, stopRun, type NeedsItem, type RunFolder, type RunState, type RunSummary, type RunView, type StepStatus } from '../../src/runs/api';
import { runsBusy } from '../../vite.config';

const summary = (o: Partial<RunSummary> = {}): RunSummary => ({
  rid: 'a1b2c3-feature-1',
  runId: 'feature-1',
  folder: '/w/flowbench',
  folderName: 'flowbench',
  command: '/feature',
  workflow: 'Feature',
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
  it('parses and formats #/runs and #/runs/<rid>, outside any project', () => {
    expect(parseRoute('#/runs')).toEqual({ screen: 'runs' });
    expect(parseRoute('#/runs/a1b2c3-feature-1')).toEqual({ screen: 'run', rid: 'a1b2c3-feature-1' });
    expect(href({ screen: 'runs' }, 'my-project')).toBe('#/runs');
    expect(href({ screen: 'run', rid: 'a b' }, 'my-project')).toBe('#/runs/a%20b');
    expect(parseRoute(runHref('a b'))).toEqual({ screen: 'run', rid: 'a b' });
    expect(inProject({ screen: 'runs' })).toBe(false);
    expect(inProject({ screen: 'run', rid: 'x' })).toBe(false);
    expect(isEditable({ screen: 'runs' })).toBe(false);
    expect(isEditable({ screen: 'run', rid: 'x' })).toBe(false);
  });
  it('a scoped #/p/<x>/runs is the same page; extra segments are not found', () => {
    expect(parseLocation('#/p/demo/runs').route).toEqual({ screen: 'runs' });
    expect(parseRoute('#/runs/x/y').screen).toBe('notfound');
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
    const run: RunView = { ...summary(), steps: [], items: [], files: [] };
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
  it('parses stream data and ignores anything else', () => {
    expect(parseEvent(JSON.stringify({ type: 'summary', run: summary() }))?.type).toBe('summary');
    expect(parseEvent(JSON.stringify({ type: 'line', rid: 'r', line: { at: 'x', kind: 'text', text: 't' } }))?.type).toBe('line');
    expect(parseEvent('not json')).toBeUndefined();
    expect(parseEvent('{"type":"other"}')).toBeUndefined();
  });
});

describe('NeedsCard view', () => {
  const now = Date.parse('2026-11-30T07:52:00Z');
  it('an open gate: who asks, its answers, a comment field, the advancing one primary', () => {
    const v = cardView(gate(), now);
    expect(v.open).toBe(true);
    expect(v.head).toBe('Approve design · asks tech-lead');
    expect(v.buttons.map((b) => [b.label, b.primary])).toEqual([
      ['Approve', true],
      ['Reject', false],
    ]);
    expect(v.comment).toBe(true);
  });
  it('one primary per view: a card that is not the first has no primary', () => {
    expect(cardView(gate(), now, false).buttons.some((b) => b.primary)).toBe(false);
  });
  it('evidence: the first file inline, a folder by its first file, folded past 20 lines', () => {
    expect(inlinePath('a/design.md', { dir: false, text: '# x' })).toBe('a/design.md');
    expect(inlinePath('a/changes', { dir: true, files: [{ path: 'a/changes/1.md', size: 3, mtime: '' }] })).toBe('a/changes/1.md');
    expect(inlinePath('a/changes', { dir: true, files: [] })).toBeUndefined();
    expect(isLong(Array(FOLD_LINES).fill('l').join('\n') + '\n')).toBe(false);
    expect(isLong(Array(FOLD_LINES + 1).fill('l').join('\n'))).toBe(true);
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
  it('a halt: Retry primary, Abandon… danger and asked for in its own confirm', () => {
    const halt = gate({
      kind: 'halt',
      asks: undefined,
      question: 'Tests failed three times',
      answers: [
        { id: 'retry', label: 'Retry', consequence: 'Retry: runs Implement again' },
        { id: 'abandon', label: 'Abandon…', needsComment: true, consequence: 'Abandon: ends the run for good' },
      ],
      show: [],
    });
    const v = cardView(halt, now);
    expect(v.head).toBe('Approve design halted');
    expect(v.buttons.map((b) => [b.id, b.primary, b.danger])).toEqual([
      ['retry', true, false],
      ['abandon', false, true],
    ]);
    expect(v.comment).toBe(false);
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
    expect(v.head).toBe('Permission');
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
  it('dressed folders come first; an undressed one cannot be picked', () => {
    const f = (name: string, dressed: boolean, n = 1): RunFolder => ({ path: `/w/${name}`, name, dressed, commands: Array.from({ length: n }, () => ({ command: '/feature', skill: 'feature', workflow: 'feature', workflowName: 'Feature', inputs: [] })) });
    const order = folderOrder([f('a', false, 0), f('c', true), f('b', true, 0), f('d', true)]);
    expect(order.map((x) => x.name)).toEqual(['c', 'd', 'a', 'b']);
    expect(canRun(f('a', false, 0))).toBe(false);
    expect(canRun(f('b', true, 0))).toBe(false);
    expect(canRun(f('c', true))).toBe(true);
  });
});

describe('run files', () => {
  const res = (body: string, type: string, status = 200) => async () => new Response(body, { status, headers: { 'content-type': type } });
  it('a file comes back as text, a folder as its files (branching on the content type)', async () => {
    expect(await readRunFile('r', 'a.json', res('{"ok":true,"dir":true}', 'text/plain; charset=utf-8'))).toEqual({ dir: false, text: '{"ok":true,"dir":true}' });
    const files = [{ path: '.work/runs/x/changes/change-1.md', size: 12, mtime: '2026-11-30T07:00:00Z' }];
    expect(await readRunFile('r', '.work/runs/x/changes', res(JSON.stringify({ ok: true, dir: true, files }), 'application/json'))).toEqual({ dir: true, files });
  });
  it('an error says the server’s words', async () => {
    await expect(readRunFile('r', 'nope', res('{"ok":false,"error":"There is no such file."}', 'application/json', 404))).rejects.toThrow('There is no such file.');
  });
  it('every POST says it is JSON', async () => {
    const seen: Array<string | null> = [];
    const f = (async (_u: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('content-type'));
      return new Response('{"ok":true,"rid":"r"}', { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await startRun({ folder: '/w', command: '/feature', inputs: {} }, f);
    await answerItem('r', { item: 'i', answer: 'approve' }, f);
    await stopRun('r', f);
    await resumeRun('r', f);
    await abandonRun('r', 'why', f);
    expect(seen).toEqual(Array(5).fill('application/json'));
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
