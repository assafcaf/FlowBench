/** Reading agents without asking them for a shape (docs/runs-workspace.md, "Reading agents"). */
import { describe, expect, it } from 'vitest';
import type { TranscriptLine } from '../../src/runs/api';
import { actOf, changedFiles, choicesOf, cleanText, lastMessage, naturally } from '../../src/runs/present';

const L = (kind: TranscriptLine['kind'], text: string, more: Partial<TranscriptLine> = {}): TranscriptLine => ({ at: '2026-12-01T09:00:00Z', kind, text, ...more });

describe('choices an agent offers, read from its words', () => {
  it('lettered options in a quoted list, the suggested one marked', () => {
    const q = 'The spec writer has a question:\n\n> Which sources should count as "all the shows":\n> - **(A, my suggestion)** a fixed list of ticket sites: Eventim, Leaan, Zappa\n> - **(B)** also venue sites\n> - **(C)** anything you can find';
    const c = choicesOf(q)!;
    expect(c.choices.map((x) => [x.label, !!x.suggested])).toEqual([
      ['A fixed list of ticket sites', true],
      ['Also venue sites', false],
      ['Anything you can find', false],
    ]);
    expect(c.choices[0]!.detail).toBe('Eventim, Leaan, Zappa');
    expect(c.choices[1]!.reply).toBe('B: also venue sites');
    expect(c.lead).toContain('Which sources');
  });

  it('a plain list right after a question; numbered ones', () => {
    expect(choicesOf('Warm or formal?\n- Warm\n- Formal')!.choices.map((x) => x.label)).toEqual(['Warm', 'Formal']);
    expect(choicesOf('Pick one:\n1. Keep the old API\n2. Break it now')!.choices.map((x) => x.reply)).toEqual(['Keep the old API', 'Break it now']);
  });

  it('no choices: a list that only reports, words after the list, or a lone item', () => {
    expect(choicesOf('I did:\n\nsome things\n- wrote a.md\n- wrote b.md\n\nAll good.')).toBeUndefined();
    expect(choicesOf('Warm or formal?')).toBeUndefined();
    expect(choicesOf('Which?\n- only one')).toBeUndefined();
  });
});

describe('an agent\'s words and acts', () => {
  it('drops the engine\'s protocol lines', () => {
    expect(cleanText('Wrote it.\nREPORT writer DONE')).toBe('Wrote it.');
    expect(cleanText('`REPORT w ASK Warm?`')).toBe('');
  });

  it('its last message, and the files it changed from its edit calls', () => {
    const ls = [L('text', 'Starting.'), L('tool', 'Edit a.ts', { act: 'edit', paths: ['/r/a.ts'], ok: true }), L('tool', 'Write b.ts', { tool: 'Write', paths: ['/r/b.ts'], ok: true }), L('tool', 'Edit c.ts', { act: 'edit', paths: ['/r/c.ts'], ok: false }), L('text', 'All done.\nREPORT x DONE')];
    expect(lastMessage(ls)).toBe('All done.');
    expect(changedFiles(ls)).toEqual(['/r/a.ts', '/r/b.ts']);
    expect(lastMessage([...ls, L('you', 'and?')])).toBeUndefined();
    expect(actOf({ act: 'execute', text: '' })).toBe('run');
    expect(['10.diff', '2.diff', '1.diff'].sort(naturally)).toEqual(['1.diff', '2.diff', '10.diff']);
  });
});

describe('the run page reads what any harness sends', () => {
  it('a stopped run keeps its time; a running one counts on', async () => {
    const { runEnd } = await import('../../src/runs/words');
    expect(runEnd({ state: 'stopped', lastEventAt: '2026-12-01T10:00:00Z' })).toBe('2026-12-01T10:00:00Z');
    expect(runEnd({ state: 'running', lastEventAt: '2026-12-01T10:00:00Z' })).toBeUndefined();
    expect(runEnd({ state: 'done', endedAt: 'x', lastEventAt: 'y' })).toBe('x');
  });
  it('an action reads its kind from the protocol before the tool name', async () => {
    const { actionOf } = await import('../../src/runs/readable');
    const line = (act: string, tool?: string) => ({ kind: 'tool' as const, at: '', text: 'apply_patch src/a.ts', act, ...(tool ? { tool } : {}) });
    expect(actionOf(line('edit', 'apply_patch')).kind).toBe('edit');
    expect(actionOf(line('read')).kind).toBe('read');
    expect(actionOf(line('execute')).kind).toBe('run');
  });
});

describe('a text with more than one list', () => {
  it('takes the list the question offers, not a later list of topics with one marked suggested', () => {
    const q = 'Which unit should the log use?\n\n- **A**: kilograms\n- **B**: pounds\n- **C**: both, picked per user\n\nOnce that is settled I will cover:\n\n1. Rest timers (suggested next)\n2. Plate maths\n3. Export';
    const c = choicesOf(q)!;
    expect(c.choices.map((x) => x.reply)).toEqual(['A: kilograms', 'B: pounds', 'C: both, picked per user']);
    expect(c.choices.some((x) => x.suggested)).toBe(false);
    expect(c.lead).toContain('Rest timers');
  });
  it('a marked list wins over a plain one under a question; among equals the last', () => {
    expect(choicesOf('Where to?\n- Here\n- There\n\nOr pick:\n- **A**: up\n- **B**: down')!.choices.map((x) => x.label)).toEqual(['Up', 'Down']);
    expect(choicesOf('Which?\n- **A**: one\n- **B**: two\n\nThen I cover:\n- **1 (suggested)**: timers\n- **2**: export')!.choices.map((x) => x.label)).toEqual(['One', 'Two']);
    expect(choicesOf('First?\n- **A**: one\n- **B**: two\n\nSecond?\n- **A**: three\n- **B**: four')!.choices.map((x) => x.label)).toEqual(['Three', 'Four']);
  });
});

describe('choices written in other common shapes', () => {
  it('reads "**A (my suggestion)**: …" and "B - …"', () => {
    const c = choicesOf('How should it look?\n\n- **A (my suggestion)**: a switch row - one tap\n- **B**: a select\n- C - leave it')!;
    expect(c.choices.map((x) => [x.label, !!x.suggested])).toEqual([['A switch row', true], ['A select', false], ['Leave it', false]]);
    expect(c.choices[0]!.reply).toBe('A: a switch row - one tap');
  });
});

describe('tool calls as any harness titles them', () => {
  it('a shell call titled with its command, or with nothing, and long absolute paths', async () => {
    const { actionOf } = await import('../../src/runs/readable');
    const line = (text: string, act: string) => ({ kind: 'tool' as const, at: '', text, act });
    expect(actionOf(line('`python -m pytest -q`', 'execute')).text).toBe('Ran python -m pytest -q');
    expect(actionOf(line('Terminal', 'execute')).text).toBe('Ran a command');
    expect(actionOf(line('Run the unit tests', 'execute')).text).toBe('Run the unit tests');
    expect(actionOf(line('Read D:/programing/FlowBench/TLV/.work/runs/ship-1/spec.md', 'read')).text).toBe('Read …/ship-1/spec.md');
  });
});

describe('reading older records too', () => {
  it('a bare command, escaped marks, a long script; the useful error line; merged reads; edited files from titles', async () => {
    const { actionOf, errorLine, groupActions } = await import('../../src/runs/readable');
    const t = (text: string, act: string, more: Partial<TranscriptLine> = {}): TranscriptLine => ({ kind: 'tool', at: '', text, act, ...more });
    expect(actionOf(t('cd D:/programing/FlowBench/TLV &amp;&amp; bash run.sh', 'execute')).text).toBe('Ran bash run.sh');
    expect(actionOf(t('python - <<EOF\nprint(1)\nEOF', 'execute')).text).toBe('Ran python - <<EOF …');
    expect(errorLine("  x = f()\n      ~~~~^^^^\nUnicodeEncodeError: 'charmap' codec can't encode\n```")).toBe("UnicodeEncodeError: 'charmap' codec can't encode");
    const g = groupActions(['Read a/spec.md', 'Read a/tasks.md', 'Ran ls'].map((x) => actionOf(t(x, x.startsWith('Read') ? 'read' : 'execute'))));
    expect(g.map((x) => x.text)).toEqual(['Read spec.md, tasks.md', 'Ran ls']);
    expect(changedFiles([t('Write src/a.ts', 'edit'), t('Edit src/b.ts', 'edit', { paths: ['/r/src/b.ts'] })])).toEqual(['src/a.ts', '/r/src/b.ts']);
  });
});

describe('a task cut short in an older record', () => {
  it('says so and leaves out a file name cut short', async () => {
    const { taskOf } = await import('../../src/runs/readable');
    const old = `T5: Add the TickChak source with a parser for its event pages, dates in Israel time, and fixtures from saved pages (owns: src/sources/tickchak.js, test/sources/tickchak…`;
    const t = taskOf(old.padStart(150, ' '));
    expect(t.cut).toBe(true);
    expect(t.owns).toEqual(['src/sources/tickchak.js']);
    const whole = taskOf('T1: Scaffold Node project and week logic with tests (owns: package.json, src/week.js)');
    expect(whole.cut).toBeUndefined();
    expect(whole.owns).toEqual(['package.json', 'src/week.js']);
  });
});
