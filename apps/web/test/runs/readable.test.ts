/** The transcript in a person's words: milestones from the run script, folded tool calls. */
import { describe, expect, it } from 'vitest';
import type { TranscriptLine } from '../../src/runs/api';
import { actionOf, actionsWords, milestonesOf, readable, shellParts } from '../../src/runs/readable';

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
