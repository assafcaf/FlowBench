/** The transcript in a person's words: milestones from the run script, folded tool calls. */
import { describe, expect, it } from 'vitest';
import type { TranscriptLine } from '../../src/runs/api';
import { actionOf, actionsWords, lede, marksOf, milestonesOf, readable, shellParts, story, taskOf } from '../../src/runs/readable';

const steps = [
  { key: 'ship.spec', name: 'Write spec' },
  { key: 'ship.approve-spec', name: 'Approve spec' },
  { key: 'build.implement', name: 'Implement' },
];
const tool = (text: string, o: Partial<TranscriptLine> = {}): TranscriptLine => ({ at: '2026-11-30T09:00:00Z', kind: 'tool', text, ok: true, ...o });

describe('the run script reads as milestones', () => {
  it('cuts a command into its simple commands, quotes kept together', () => {
    expect(shellParts(`a "b c" && d 'e;f'; g | h`)).toEqual([['a', 'b c'], ['d', 'e;f'], ['g'], ['h']]);
  });
  it('step, wait and gate calls in one command are each a milestone; housekeeping is not', () => {
    const cmd = `bash .flowbench/bin/fb.sh step R ship.spec done && bash .flowbench/bin/fb.sh wait R ship.approve-spec gate "Build this spec?" --answers approve,reject --ask "the tech lead"; echo ---; cat x`;
    expect(milestonesOf(cmd, steps)).toEqual([
      { text: 'Write spec done', tone: 'done' },
      { text: 'Asked the tech lead: Build this spec?', tone: 'ask' },
    ]);
    expect(milestonesOf('bash .flowbench/bin/fb.sh state R', steps)).toEqual([]);
    expect(milestonesOf('fb.sh step R build.implement.2 start', steps)).toEqual([{ text: 'Implement · 2 started', tone: 'start' }]);
    expect(milestonesOf('fb.sh gate R ship.approve-spec reject "too broad"', steps)).toEqual([{ text: 'Approve spec: reject', tone: 'failed' }]);
  });
});

describe("the engine's milestone lines", () => {
  const ms = (verb: string, key: string | undefined, fields: string[] = [], o: Partial<TranscriptLine> = {}): TranscriptLine => ({ at: '2026-11-30T09:00:00Z', kind: 'milestone', text: [verb, key, ...fields].filter(Boolean).join(' '), verb, ...(key ? { key } : {}), ...(fields.length ? { fields } : {}), ok: true, ...o });
  it('read as the same milestones as the old fb.sh lines', () => {
    expect(marksOf(ms('step', 'ship.spec', ['done']), steps)).toEqual([{ text: 'Write spec done', tone: 'done' }]);
    expect(marksOf(ms('wait', 'ship.approve-spec', ['gate', 'Build this spec?', '--answers', 'approve,reject', '--ask', 'the tech lead']), steps)).toEqual([{ text: 'Asked the tech lead: Build this spec?', tone: 'ask' }]);
    expect(marksOf(ms('gate', 'ship.approve-spec', ['reject', 'too broad']), steps)).toEqual([{ text: 'Approve spec: reject', tone: 'failed' }]);
    expect(marksOf(ms('integrate', undefined, ['wt-a', 'wt-b']), steps)).toEqual([{ text: 'Merged wt-a, wt-b', tone: 'done' }]);
    // a merge that conflicted never reads as merged
    expect(marksOf(ms('integrate', undefined, ['wt-a'], { ok: false }), steps)).toEqual([{ text: 'Could not merge wt-a', tone: 'failed' }]);
    expect(marksOf(ms('control', undefined, ['At most 2 at once · by assaf']), steps)).toEqual([{ text: 'At most 2 at once · by assaf', tone: 'start' }]);
  });
  it('a move that is no milestone folds with the actions, by what it does', () => {
    expect(actionOf(ms('script', 'ship.lint', ['--timeout', '600', 'lint']))).toMatchObject({ kind: 'run', text: 'Ran script ship.lint' });
    expect(actionOf(ms('reset-loop', 'ship.c4'))).toMatchObject({ kind: 'run', text: 'Reset a loop' });
    const es = readable([ms('step', 'ship.spec', ['start']), ms('gather', 'ship.spec', ['out.md', 'x-{n}.md'])], steps);
    expect(es.map((e) => e.t)).toEqual(['event', 'actions']);
  });
  it('make the same story as the old lines', () => {
    const S = [
      { key: 'ship.spec', name: 'Write spec', kind: 'agent' },
      { key: 'ship.approve-spec', name: 'Approve spec', kind: 'gate' },
    ];
    const old = (args: string): TranscriptLine => ({ at: '2026-11-30T09:00:00Z', kind: 'tool', text: `Ran bash .flowbench/bin/fb.sh ${args}`, ok: true, tool: 'Bash' });
    const you: TranscriptLine = { at: '2026-11-30T09:01:00Z', kind: 'you', text: 'approve' };
    const a = story([old('step R ship.spec start'), old('step R ship.spec done'), old('wait R ship.approve-spec gate "Build this spec?"'), you, old('gate R ship.approve-spec approve')], S);
    const b = story([ms('step', 'ship.spec', ['start']), ms('step', 'ship.spec', ['done']), ms('wait', 'ship.approve-spec', ['gate', 'Build this spec?']), you, ms('gate', 'ship.approve-spec', ['approve'])], S);
    const shape = (x: typeof a) => x.map((s) => ({ key: s.key, entries: s.entries.map((e) => (e.t === 'gate' ? { t: e.t, ask: e.gate.ask, decision: e.gate.decision, answer: e.gate.answer?.text } : { t: e.t })) }));
    expect(shape(b)).toEqual(shape(a));
    expect(shape(b)[1]!.entries[0]).toMatchObject({ t: 'gate', decision: 'approve', answer: 'approve' });
    // the engine marks a gate's start after its wait: still one section for the gate
    const c = story([ms('wait', 'ship.approve-spec', ['gate', 'Build this spec?']), ms('step', 'ship.approve-spec', ['start']), you, ms('gate', 'ship.approve-spec', ['approve'])], S);
    expect(c.map((x) => x.key)).toEqual(['ship.approve-spec']);
  });
});

describe('tool calls fold into actions', () => {
  it('drops the cd into a worktree and the worktree from paths; the run script says what it does', () => {
    expect(actionOf(tool('Ran cd D:/repo/.claude/worktrees/agent-ad70 && python -m unittest tests.test_logic')).text).toBe('Ran python -m unittest tests.test_logic');
    expect(actionOf(tool('Write .claude\\worktrees\\agent-ad70\\calculator\\logic.py')).text).toBe('Write calculator/logic.py');
    expect(actionOf(tool('Ran bash .flowbench/bin/fb.sh state R')).text).toBe("Read the run's state");
    expect(actionOf(tool('Bash', { tool: 'Bash' }))).toMatchObject({ kind: 'run', text: 'Ran a command' });
  });
  it('a stretch of calls is one entry between words and milestones, said in counts', () => {
    const lines = [
      tool('Ran bash .flowbench/bin/fb.sh state R'),
      tool('Ran bash .flowbench/bin/fb.sh step R ship.spec start'),
      { at: '2026-11-30T09:01:00Z', kind: 'text' as const, text: 'Hi' },
      tool('Read a.md'),
      tool('Read a.md'),
      tool('Edit b.ts'),
      tool('Ran npm test', { ok: false }),
      tool('ToolSearch'),
    ];
    const es = readable(lines, steps);
    expect(es.map((e) => e.t)).toEqual(['actions', 'event', 'line', 'actions']);
    const last = es[3]!;
    expect(last.t === 'actions' && actionsWords(last.actions)).toBe('Changed 1 file, ran 1 command, read 1 file, 1 other step');
  });
});

describe("the orchestrator's story, by step", () => {
  const S = [
    { key: 'ship.spec', name: 'Write spec', kind: 'agent' },
    { key: 'ship.approve-spec', name: 'Approve spec', kind: 'gate' },
    { key: 'build.implement', name: 'Implement', kind: 'agent' },
    { key: 'build.implement.1', name: 'Implement · 1', kind: 'item' },
    { key: 'build.done', name: 'Build done', kind: 'end' },
  ];
  const fb = (args: string, o: Partial<TranscriptLine> = {}) => tool(`Ran bash .flowbench/bin/fb.sh ${args}`, o);
  const say = (text: string): TranscriptLine => ({ at: '2026-11-30T09:00:00Z', kind: 'text', text });
  it('a section per step it started; starts, ends, housekeeping and end markers left out; a gate is one row', () => {
    const lines: TranscriptLine[] = [
      fb('state R'),
      tool('Load skill: ship-run'),
      say('The request file is elsewhere; I look for it first.'),
      fb('step R ship.spec start'),
      tool('Write spec', { opens: 'a-1' }),
      fb('step R ship.spec done && bash .flowbench/bin/fb.sh wait R ship.approve-spec gate "Build this spec?" --ask "the tech lead"'),
      say('The spec is ready.\n\nIt has 16 behaviours.'),
      { at: '2026-11-30T09:01:00Z', kind: 'you', text: 'approve' },
      fb('gate R ship.approve-spec approve'),
      fb('step R build.implement start'),
      fb('commit R "build: before Implement"'),
      tool('T1', { opens: 'a-2' }),
      tool('T2', { opens: 'a-3' }),
      fb('step R build.implement.1 done'),
      fb('integrate R wt-a wt-b'),
      fb('check R --timeout 600 tests'),
      fb('step R build.done done'),
      say('WORKFLOW build DONE\n\nBack in ship-run.'),
    ];
    const ss = story(lines, S);
    expect(ss.map((s) => s.key)).toEqual(['', 'ship.spec', 'ship.approve-spec', 'build.implement']);
    expect(ss[0]!.entries.map((e) => e.t)).toEqual(['line']);
    const gate = ss[2]!.entries[0]!;
    expect(ss[1]!.entries.map((e) => e.t)).toEqual(['agents']);
    expect(gate.t === 'gate' && [gate.gate.ask.text, gate.gate.message?.text, gate.gate.answer?.text, gate.gate.decision]).toEqual(['Asked the tech lead: Build this spec?', 'The spec is ready.\n\nIt has 16 behaviours.', 'approve', 'approve']);
    const impl = ss[3]!.entries;
    expect(impl.map((e) => e.t)).toEqual(['agents', 'event', 'actions', 'line']);
    expect(impl[0]!.t === 'agents' && impl[0]!.lines.length).toBe(2);
    expect(impl[1]!.t === 'event' && impl[1]!.mark.text).toBe('Merged 2 branches');
    expect(impl[2]!.t === 'actions' && impl[2]!.actions[0]!.text).toBe('Ran check tests');
    expect(impl[3]!.t === 'line' && impl[3]!.line.text).toBe('Back in ship-run.');
  });
  it('a message reads by its first paragraph', () => {
    expect(lede('One.\n\nTwo.')).toEqual({ first: 'One.', more: true });
    expect(lede('Only.')).toEqual({ first: 'Only.', more: false });
  });
});

describe("an agent's task, in brief", () => {
  it('a short title from the first clause, the rest as the brief, the files it owns apart', () => {
    const t = taskOf('- T3: Mailbox with prompt priority, one-per-turn ordered delivery, stop hold and discard, with tests for B12 to B14, B18 to B20 (owns: src/hub/mailbox.js, test/mailbox.test.js)');
    expect(t.title).toBe('T3: Mailbox with prompt priority');
    expect(t.brief).toContain('one-per-turn ordered delivery');
    expect(t.owns).toEqual(['src/hub/mailbox.js', 'test/mailbox.test.js']);
    expect(taskOf('Add the theme tokens for dark mode')).toEqual({ title: 'Add the theme tokens for dark mode', owns: [] });
  });
});
