import { IMPORT_LIMITS, RunId, checkImported, type ImportedEventBody, type RunImported } from '@flowbench/contracts';
import type { Compiler } from '@flowbench/compiler';
import { beforeAll, describe, expect, it } from 'vitest';
import { importedRunId, oldRunToEvents, type PlanOutcome } from '../src/convert.js';
import { parseLog, parseWait, readRecord, readTranscript, timingOf } from '../src/old.js';
import { planOf } from '../src/plan.js';
import { COPIES, MINI, compileWith, compiler, folderRun, miniFolder, record, studioRun } from './support.js';

let c: Compiler;
beforeAll(async () => {
  c = await compiler();
});

const plan = (def: string | undefined = MINI): PlanOutcome => planOf(def, compileWith(c));
const NO_PLAN: PlanOutcome = { compiled: false, why: 'the run folder has no definition.json' };

function head(events: ImportedEventBody[]): RunImported {
  const h = events[0];
  if (h?.type !== 'RunImported') throw new Error('no RunImported');
  return h;
}

function convert(...a: Parameters<typeof oldRunToEvents>): ImportedEventBody[] {
  const r = oldRunToEvents(...a);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

const placed = (events: ImportedEventBody[]) => events.map((e, i) => ({ ...e, seq: i + 1, at: '2026-12-02T10:00:00.000Z' }));

describe('reading the old files (CONV1)', () => {
  it('CONV1: a studio record is read field by field; anything else is said', () => {
    expect(readRecord('{')).toBe('the record is not JSON');
    expect(readRecord('{"v":2}')).toBe('the record is not a run record (v 1)');
    expect(readRecord('[]')).toBe('the record is not a run record (v 1)');
    expect(readRecord('{"v":1,"rid":"nope"}')).toBe('the record has no rid');
    expect(readRecord('{"v":1,"rid":"a1b2c3-x"}')).toBe('the record has no runId, folder or startedAt');
    const r = readRecord(record({ skill: 'mini', workflowId: undefined, inputs: { a: 1, b: 'x' }, tokens: 3, costUsd: 'free' }));
    expect(typeof r).toBe('object');
    if (typeof r === 'string') return;
    expect(r).toMatchObject({ workflowId: 'mini', inputs: { b: 'x' }, project: 'notes', version: 3 });
    expect(r.tokens).toBeUndefined();
    expect(r.costUsd).toBeUndefined();
    const bare = readRecord(JSON.stringify({ v: 1, rid: 'a1b2c3-x', runId: 'x', folder: '/f', startedAt: '2026-01-05T10:00:00Z' }));
    expect(bare).toEqual({ rid: 'a1b2c3-x', runId: 'x', folder: '/f', startedAt: '2026-01-05T10:00:00Z', command: '', workflowId: '', items: [] });
  });

  it('CONV1: transcript lines that are not objects are counted, not guessed', () => {
    expect(readTranscript('{"a":1}\n\nnot json\n[1]\n')).toEqual({ lines: [{ a: 1 }], bad: 2 });
  });

  it('CONV1: log.md, timings and waits read as fb.sh wrote them', () => {
    const log = parseLog('- 2026-01-05T10:00:00Z run started\n- 2026-01-05T10:00:01Z run started\n- 2026-01-05T10:01:00Z GATE main.ok approve\n- 2026-01-05T10:02:00Z ABANDONED: no longer needed\nnot a line\n- 2026-01-05T10:03:00Z ABANDONED');
    expect(log.startedAt).toBe('2026-01-05T10:00:00Z');
    expect(log.abandoned).toEqual({ at: '2026-01-05T10:03:00Z' });
    expect(timingOf(log, 'main.ok')).toEqual({ endedAt: '2026-01-05T10:01:00Z' });
    expect(timingOf(log, 'main.x')).toEqual({});
    expect(parseWait('k', 'kind=other')).toBeNull();
    expect(parseWait('k', 'kind=gate\nquestion=Ok?\nanswers=approve, reject,\nsince=2026-01-05T10:00:00Z\nnoequals')).toEqual({ key: 'k', kind: 'gate', question: 'Ok?', answers: ['approve', 'reject'], since: '2026-01-05T10:00:00Z' });
    expect(parseWait('k', 'kind=halt')).toEqual({ key: 'k', kind: 'halt', question: '', answers: [], since: '' });
  });
});

describe('the plan comes from the run definition, never made up (CONV2)', () => {
  it('CONV2: definition.json compiled by today\'s compiler gives the plan', () => {
    const p = plan();
    expect(p.compiled).toBe(true);
  });

  it('CONV2: no plan, and why, when the definition is missing, not JSON, not a document or does not compile', () => {
    expect(planOf(undefined, compileWith(c))).toEqual(NO_PLAN);
    expect(plan('{')).toEqual({ compiled: false, why: 'its definition.json is not JSON' });
    const notDoc = plan('{"format":"x"}');
    expect(!notDoc.compiled && notDoc.why).toMatch(/not a flowbench\.workflow\/v1 document/);
    const doc = JSON.parse(MINI) as { root: string };
    const broken = plan(JSON.stringify({ ...doc, root: 'nowhere' }));
    expect(!broken.compiled && broken.why).toMatch(/does not compile now|compiler failed/);
    const thrown = planOf(MINI, () => {
      throw new Error('boom');
    });
    expect(thrown).toEqual({ compiled: false, why: 'the compiler failed on its definition.json (boom)' });
    const warned = planOf(MINI, () => ({ runnable: false, compiler: 'x', problems: [{ rule: 'W1', level: 'warning', message: 'only a warning' }] }));
    expect(warned).toEqual({ compiled: false, why: 'its definition.json does not compile now: only a warning' });
  });

  it('CONV2: a finished folder run: steps in the plan\'s order and names, times from log.md, the gate as decided elsewhere', () => {
    const events = convert(folderRun(), plan());
    const r = head(events);
    expect(r.plan.compiled).toBe(true);
    expect(r).toMatchObject({ runId: 'imported-a1b2c3-20260105-1000-ab12', workflow: 'Mini', workflowId: 'main', end: 'done', result: 'success', endedAt: '2026-01-05T10:05:02Z', startedAt: '2026-01-05T10:00:00Z', branch: 'flowbench/run-ab12', repo: 'notes' });
    expect(r.steps.map((s) => [s.key, s.name, s.kind, s.status])).toEqual([
      ['main.start', 'Start', 'trigger', 'done'],
      ['main.write', 'Write note', 'agent', 'done'],
      ['main.ok', 'Approve note', 'gate', 'done'],
      ['main.done', 'Done', 'end', 'done'],
    ]);
    expect(r.steps[1]).toMatchObject({ startedAt: '2026-01-05T10:00:02Z', endedAt: '2026-01-05T10:03:00Z' });
    expect(r.steps[2]?.gate).toEqual({ decision: 'approve', comment: 'looks right' });
    expect(r.items).toEqual([
      expect.objectContaining({ kind: 'gate', key: 'main.ok', step: 'Approve note', answered: { answer: 'approve', label: 'approve', comment: 'looks right', at: '2026-01-05T10:05:00Z', by: 'elsewhere' } }),
    ]);
    // a folder alone: log.md's lines are its transcript
    expect(r.lines).toBe(8);
    expect(events[1]).toMatchObject({ type: 'ImportedLines', from: 0 });
    expect(checkImported(placed(events)).ok).toBe(true);
  });

  it('CONV2: without a plan, the rows are what the old files name, and the page says why', () => {
    const r = head(convert(folderRun(), NO_PLAN));
    expect(r.plan).toEqual(NO_PLAN);
    expect(r.workflow).toBe('20260105-1000-ab12');
    expect(r.steps.map((s) => [s.key, s.name, s.kind])).toEqual([
      ['main.start', 'start', 'step'],
      ['main.write', 'write', 'step'],
      ['main.ok', 'ok', 'step'],
      ['main.done', 'done', 'step'],
    ]);
    expect(r.lost.some((l) => l.includes('its definition did not compile here (the run folder has no definition.json)'))).toBe(true);
  });

  it('CONV2: a run started by a command the plan names its workflow by that entry; nested and item keys keep their place', () => {
    const log = ['- 2026-01-05T10:00:00Z run started', '- 2026-01-05T10:01:00Z STEP main.each start', '- 2026-01-05T10:01:01Z STEP one.write.2 start', '- 2026-01-05T10:01:02Z STEP odd.x done', ''].join('\n');
    const run = folderRun({ kind: 'studio', record: record({ command: '/copies', items: [] }), transcript: '', dir: { ...miniFolder({ log, definition: COPIES }), steps: { 'one.write.2': 'start', 'main.each': 'start', 'one.write': 'bogus' }, gates: {} } });
    const r = head(convert(run, plan(COPIES)));
    expect(r.workflow).toBe('Copies');
    expect(r.steps.map((s) => [s.key, s.name, s.kind, s.depth])).toEqual([
      ['main.start', 'Start', 'trigger', 0],
      ['main.list', 'List topics', 'agent', 0],
      ['main.each', 'Note per topic', 'workflow', 0],
      ['main.ok', 'Approve notes', 'gate', 0],
      ['main.done', 'Done', 'end', 0],
      ['one.write', 'Write note', 'agent', 1],
      ['one.write.2', 'Write note · 2', 'item', 2],
      ['odd.x', 'x', 'step', 1],
    ]);
    expect(r.steps.find((s) => s.key === 'one.write')?.status).toBeUndefined();
    expect(r.lost).toEqual(expect.arrayContaining([expect.stringContaining('The status of one.write reads "bogus"'), 'Copies of a nested workflow run once per item are shown as step rows, not as copies.']));
    // a plan with no entry for the command: the plan's root
    const noEntry = head(convert({ ...run, record: record({ command: '/other', items: [] }) }, plan(COPIES)));
    expect(noEntry.workflowId).toBe('main');
  });

  it('CONV2: an abandoned run says why; a failed one is failed; an unfinished one is neither', () => {
    const abandoned = head(convert(folderRun({ dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started\n- 2026-01-05T10:09:00Z ABANDONED: not needed', abandoned: 'not needed\n' }) }), plan()));
    expect(abandoned).toMatchObject({ end: 'abandoned', note: 'not needed', endedAt: '2026-01-05T10:09:00Z' });
    const fileOnly = head(convert(folderRun({ dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started', abandoned: '' }) }), plan()));
    expect(fileOnly.end).toBe('abandoned');
    expect(fileOnly.note).toBeUndefined();
    const failed = head(convert(folderRun({ dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started\n- 2026-01-05T10:09:00Z Run finished: failure' }) }), plan()));
    expect(failed).toMatchObject({ end: 'failed', result: 'failure' });
    const halted = head(convert(folderRun({ dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started\n- 2026-01-05T10:09:00Z HALTED main.write: tests keep failing' }) }), plan()));
    expect(halted).toMatchObject({ end: 'unfinished', note: 'tests keep failing' });
    expect(halted.endedAt).toBeUndefined();
    const bare = head(convert(folderRun({ dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started\n- 2026-01-05T10:09:00Z HALTED main.write' }) }), plan()));
    expect(bare.note).toBe('HALTED main.write');
    const quiet = head(convert(folderRun({ dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started' }) }), plan()));
    expect(quiet.note).toBeUndefined();
    const recEnded = head(convert(studioRun({ record: record({ endedAt: 'yesterday' }), dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started\n- 2026-01-05T10:09:00Z ABANDONED' }) }), plan()));
    expect(recEnded.endedAt).toBe('2026-01-05T10:09:00Z');
    const badEnd = head(convert(studioRun({ record: record({ endedAt: 'yesterday' }), dir: miniFolder({ log: '', abandoned: 'x' }) }), plan()));
    expect(badEnd.endedAt).toBeUndefined();
  });

  it('CONV2: an open wait of a folder run is an item nobody answered', () => {
    const r = head(convert(folderRun({ dir: miniFolder({ gates: { 'main.ok': { decision: '' } }, waits: { 'main.ok': 'kind=gate\nquestion=Is it right?\nanswers=approve,reject\nsince=2026-01-05T10:03:01Z', 'main.write': 'kind=halt\nquestion=Stuck\nsince=soon', 'main.x': 'kind=other' } }) }), plan()));
    expect(r.items).toEqual([
      { id: 'a1b2c3-20260105-1000-ab12:gate:main.ok:2026-01-05T10:03:01Z', kind: 'gate', key: 'main.ok', step: 'Approve note', question: 'Is it right?', answers: [{ id: 'approve', label: 'approve' }, { id: 'reject', label: 'reject' }], since: '2026-01-05T10:03:01Z' },
      { id: 'a1b2c3-20260105-1000-ab12:halt:main.write:2026-01-05T10:00:00Z', kind: 'halt', key: 'main.write', step: 'Write note', question: 'Stuck', answers: [], since: '2026-01-05T10:00:00Z' },
    ]);
    const noLine = head(convert(folderRun({ dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started', gates: { 'main.ok': { decision: 'reject' } } }) }), plan()));
    expect(noLine.items[0]?.answered).toEqual({ answer: 'reject', label: 'reject', at: '2026-01-05T10:00:00Z', by: 'elsewhere' });
  });

  it('CONV2: a studio record carries its own questions, answers, cost, request and history links', () => {
    const r = head(convert(studioRun(), plan()));
    expect(r).toMatchObject({ project: 'notes', version: 3, harnessHash: 'abc123', title: 'Write a note about bees', request: 'Write a note about bees\nwith detail', n: 7, costUsd: 0.42, tokens: { input: 100, output: 50, cacheRead: 10, total: 160 }, restartOf: 'a1b2c3-20260104-0900-zz99', command: '/mini' });
    expect(r.from).toEqual({ kind: 'studio', rid: 'a1b2c3-20260105-1000-ab12', runId: '20260105-1000-ab12', folder: '/repos/notes' });
    expect(r.items).toEqual([
      {
        id: 'a1b2c3-20260105-1000-ab12:gate:main.ok:2026-01-05T10:03:01Z',
        kind: 'gate',
        key: 'main.ok',
        step: 'Approve note',
        question: 'Is the note right?',
        answers: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }],
        since: '2026-01-05T10:03:01Z',
        answered: { answer: 'approve', label: 'Approve', comment: 'looks right', at: '2026-01-05T10:05:00Z', by: 'you' },
      },
    ]);
    expect(r.lines).toBe(3);
  });

  it('CONV2: a record with odd fields keeps only what it proves', () => {
    const items = [
      { id: 'i1', kind: 'question', question: 'Why?', since: '2026-01-05T10:00:00Z', answers: [{ id: 'reply' }, { label: 'x' }], answered: { answer: 'because', at: '2026-01-05T10:01:00Z', by: 'robot' } },
      { id: 'i2', kind: 'halt', question: 'Stuck', since: '2026-01-05T10:00:00Z', answered: { answer: 'retry', at: 'later' } },
      { id: 'i3', kind: 'nope', question: 'x', since: '2026-01-05T10:00:00Z' },
      { id: '', kind: 'gate', question: 'x', since: '2026-01-05T10:00:00Z' },
      'not an item',
    ];
    const r = head(convert(studioRun({ record: record({ items, tokens: { input: 1, output: 2 }, version: 0, n: 1.5, costUsd: -1, inputs: undefined }) }), plan()));
    expect(r.items).toEqual([
      { id: 'i1', kind: 'question', question: 'Why?', answers: [{ id: 'reply', label: 'reply' }], since: '2026-01-05T10:00:00Z', answered: { answer: 'because', label: 'because', at: '2026-01-05T10:01:00Z', by: 'elsewhere' } },
      { id: 'i2', kind: 'halt', question: 'Stuck', answers: [], since: '2026-01-05T10:00:00Z' },
    ]);
    expect(r.lost).toContain('3 of the record\'s questions could not be read and are left out.');
    expect(r.tokens).toBeUndefined();
    expect(r.version).toBeUndefined();
    expect(r.n).toBeUndefined();
    expect(r.costUsd).toBeUndefined();
    expect(r.request).toBeUndefined();
    const noTokens = head(convert(studioRun({ record: record({ tokens: undefined, items: [] }) }), plan()));
    expect(noTokens.tokens).toBeUndefined();
    const cacheWrite = head(convert(studioRun({ record: record({ tokens: { input: 1, output: 2, total: 3, cacheWrite: 4 } }) }), plan()));
    expect(cacheWrite.tokens).toEqual({ input: 1, output: 2, total: 3, cacheWrite: 4 });
  });

  it('CONV2: refused, saying why, when the files do not make a run', () => {
    const bad = oldRunToEvents(studioRun({ record: '{' }), plan());
    expect(!bad.ok && bad.error.message).toBe('a1b2c3-20260105-1000-ab12: the record is not JSON.');
    const noStart = oldRunToEvents(folderRun({ dir: miniFolder({ log: 'nothing' }) }), plan());
    expect(!noStart.ok && noStart.error.message).toMatch(/says when the run started/);
    const noDir = oldRunToEvents(folderRun({ dir: undefined }), plan());
    expect(noDir.ok).toBe(false);
    const steps: Record<string, string> = {};
    for (let i = 0; i <= IMPORT_LIMITS.steps; i++) steps[`main.s${String(i)}`] = 'done';
    const many = oldRunToEvents(folderRun({ dir: miniFolder({ steps }) }), NO_PLAN);
    expect(!many.ok && many.error.message).toMatch(/more than an imported run holds \(5000\)/);
    const items = Array.from({ length: IMPORT_LIMITS.items + 1 }, (_, i) => ({ id: `i${String(i)}`, kind: 'gate', question: 'q', since: '2026-01-05T10:00:00Z' }));
    const lots = oldRunToEvents(studioRun({ record: record({ items }) }), NO_PLAN);
    expect(!lots.ok && lots.error.message).toMatch(/questions, more than/);
    const longKey = oldRunToEvents(folderRun({ dir: miniFolder({ steps: { [`main.${'k'.repeat(600)}`]: 'done' } }) }), NO_PLAN);
    expect(!longKey.ok && longKey.error.message).toMatch(/does not hold/);
  });

  it('CONV2: a studio record whose run folder is gone keeps what the record says', () => {
    const r = head(convert(studioRun({ dir: undefined }), plan()));
    expect(r.steps).toEqual([]);
    expect(r.end).toBe('unfinished');
    expect(r.lost).toContain('The run folder /repos/notes/.work/runs/20260105-1000-ab12/ is gone: steps and their times are not known.');
  });
});

describe('ids and read-only (CONV4)', () => {
  it('CONV4: one rid, one engine run id; two rids never share one; every id is a valid run id', () => {
    expect(importedRunId('a1b2c3-run.1')).toBe('imported-a1b2c3-run_2e1');
    expect(importedRunId('a1b2c3-run_2e1')).toBe('imported-a1b2c3-run_5f2e1');
    expect(importedRunId('a1b2c3-run.1')).not.toBe(importedRunId('a1b2c3-run_2e1'));
    for (const rid of ['a1b2c3-x', 'a1b2c3-a.b_c-d']) expect(RunId.safeParse(importedRunId(rid)).success).toBe(true);
  });
});

describe('what is not carried is said (CONV6)', () => {
  it('CONV6: lanes, talks, run files, loops, unknown repository and line details are each named', () => {
    const r = head(convert(studioRun({ repo: undefined, dir: miniFolder({ loops: { 'main.fix': { count: '2', target: 'main.write' } } }) }), plan()));
    expect(r.repo).toBeUndefined();
    expect(r.lost).toEqual(
      expect.arrayContaining([
        'Who worked in each step (1 agent or script lanes: their tools, tokens and plans) is not carried.',
        "Loop counts (main.fix) are not shown as tries: the old files do not say each loop's limit.",
        '3 run files stay on disk in /repos/notes/.work/runs/20260105-1000-ab12/; the imported run does not serve them.',
        '2 talks beside the run are not carried.',
        '/repos/notes is not named in FLOWBENCH_ENGINE_REPOS: the run names no repository.',
        "Each line's details (the files a tool touched, its error, the agent's plan) are not carried: only what it said.",
      ]),
    );
  });

  it('CONV6: unreadable lines, long texts and lines past the bound are counted, the newest kept', () => {
    const long = 'x'.repeat(IMPORT_LIMITS.textChars + 10);
    const lines = [JSON.stringify({ at: 'later', kind: 'text', text: 'x' }), JSON.stringify({ at: '2026-01-05T10:00:00Z', kind: 'text', text: long }), 'nope'];
    for (let i = 0; i < IMPORT_LIMITS.lines; i++) lines.push(JSON.stringify({ at: '2026-01-05T10:00:01Z', kind: 'notice', text: `n${String(i)}` }));
    const events = convert(studioRun({ transcript: lines.join('\n') }), plan());
    const r = head(events);
    expect(r.lines).toBe(IMPORT_LIMITS.lines);
    expect(r.lost).toEqual(expect.arrayContaining(['2 transcript lines could not be read and are left out.', 'The oldest 1 transcript lines are left out (an imported run keeps the newest 5000).', '1 texts longer than 8192 characters were cut to that length.']));
    expect(events).toHaveLength(1 + IMPORT_LIMITS.lines / IMPORT_LIMITS.chunk);
    const last = events.at(-1);
    expect(last?.type === 'ImportedLines' && last.lines.at(-1)?.text).toBe(`n${String(IMPORT_LIMITS.lines - 1)}`);
    expect(checkImported(placed(events)).ok).toBe(true);
  });

  it('CONV6: the list of what is lost is bounded', () => {
    const steps: Record<string, string> = {};
    for (let i = 0; i < IMPORT_LIMITS.lost + 20; i++) steps[`main.s${String(i)}`] = 'weird';
    const r = head(convert(folderRun({ dir: miniFolder({ steps }) }), NO_PLAN));
    expect(r.lost).toHaveLength(IMPORT_LIMITS.lost);
  });

  it('CONV6: a long gate comment, title and note are cut and said', () => {
    const long = 'y'.repeat(IMPORT_LIMITS.textChars + 1);
    const r = head(convert(studioRun({ record: record({ title: long, note: long, items: [] }), dir: miniFolder({ log: '- 2026-01-05T10:00:00Z run started', gates: { 'main.ok': { decision: 'approve', comment: long } } }) }), plan()));
    expect(r.title).toHaveLength(IMPORT_LIMITS.textChars);
    expect(r.note).toHaveLength(IMPORT_LIMITS.textChars);
    expect(r.lost).toContain('3 texts longer than 8192 characters were cut to that length.');
  });
});
