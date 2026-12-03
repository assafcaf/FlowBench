/** A conversation's events fold into the panel's messages: words once, tools as lines, questions, endings. */
import { describe, expect, it } from 'vitest';
import type { AssistantEvent } from '@flowbench/contracts';
import { Fold, readResult, tokenCount, toolLine, toolSummary, toolText, type ToolLine } from '../../src/claude/fold';
import { AT, type EventBody } from './fake';

let seq = 0;
const ev = (body: EventBody, turn = 't1'): AssistantEvent => ({ ...body, seq: ++seq, at: AT, conversation: 'c1', turn }) as AssistantEvent;
const started = (text: string, turn = 't1'): AssistantEvent => ev({ type: 'turn.started', by: 'me', text, attachments: [{ name: 'a.md', kind: 'text', chars: 3 }], mode: 'ask' }, turn);
const tool = (o: Partial<Extract<AssistantEvent, { type: 'tool' }>>): AssistantEvent => ev({ type: 'tool', call: 'k1', title: 'flowbench: add_step', status: 'completed', ...o } as EventBody);

describe('folding events into messages', () => {
  it("your message without the editor's context line, then the answer's words: live, then stored, never twice; thoughts hidden", () => {
    seq = 0;
    const f = new Fold([started('[Editor: the canvas shows workflow "main"; Edit is on: you may change the workflow (a draft until they press Update).]\n\nAdd a gate')]);
    expect(f.messages()).toEqual([
      { id: 't1:you', role: 'you', text: 'Add a gate', files: ['a.md'], tools: [] },
      { id: 't1:claude', role: 'claude', text: '', tools: [], running: true },
    ]);
    expect(f.running).toBe(true);
    f.delta({ conversation: 'c1', turn: 't1', text: 'Hmm', thought: true });
    f.delta({ conversation: 'c1', turn: 't1', text: 'Sub', thought: false, parent: 'p' });
    f.delta({ conversation: 'c1', turn: 't9', text: 'elsewhere', thought: false });
    f.delta({ conversation: 'c1', turn: 't1', text: 'Adding ', thought: false });
    f.delta({ conversation: 'c1', turn: 't1', text: 'the gate', thought: false });
    expect(f.messages()[1]?.text).toBe('Adding the gate');
    f.push(ev({ type: 'text', text: 'Adding ', thought: false }));
    expect(f.messages()[1]?.text).toBe('Adding the gate');
    f.push(ev({ type: 'text', text: 'thinking', thought: true }));
    f.push(ev({ type: 'text', text: 'sub', thought: false, parent: 'p' }));
    f.push(ev({ type: 'text', text: 'the gate. ', thought: false }));
    expect(f.messages()[1]?.text).toBe('Adding the gate. ');
    // A delta the stored text does not start with is dropped: the stored words count.
    f.delta({ conversation: 'c1', turn: 't1', text: 'Done', thought: false });
    f.push(ev({ type: 'text', text: 'Finished.', thought: false }));
    f.push(ev({ type: 'session', session: 's', resumed: false }));
    f.push(ev({ type: 'plan', entries: [] }));
    f.push(ev({ type: 'mode', mode: 'edit' }));
    f.push(ev({ type: 'turn.ended', outcome: 'done', tokens: { input: 1200, output: 80, cacheRead: 900 }, agent: 'Claude Code', model: 'opus' }));
    expect(f.messages()[1]).toEqual({ id: 't1:claude', role: 'claude', text: 'Adding the gate. Finished.', tools: [], running: false, tokens: { input: 1200, output: 80 }, agent: 'Claude Code', model: 'opus' });
    expect(f.running).toBe(false);
    // An event already folded, or of an unknown turn, changes nothing.
    const again = f.messages();
    f.push({ ...ev({ type: 'notice', text: 'old' }), seq: 1 });
    f.push(ev({ type: 'notice', text: 'stray' }, 't9'));
    expect(f.messages()).toEqual(again);
  });

  it('tools by call (running, then done), questions and their answers, notices, and how a turn ended', () => {
    seq = 0;
    const f = new Fold();
    f.push(started('x'));
    f.push(tool({ status: 'running', server: 'flowbench', tool: 'add_step' }));
    expect(f.messages()[1]?.tools).toEqual([{ id: 'k1', name: 'add_step', ok: true, text: 'add step', kind: 'edit', running: true }]);
    f.push(tool({ server: 'flowbench', tool: 'add_step', result: JSON.stringify({ ok: true, did: 'Added step "gate".', valid: false, errors: ['a', 'b'] }) }));
    f.push(tool({ call: 'k2', title: 'Read notes.md', kind: 'read' }));
    f.push(tool({ call: 'k3', title: 'Run npm test', kind: 'execute', status: 'failed', error: 'exit 1' }));
    f.push(ev({ type: 'question', question: 'q1', title: 'read /x/y.md', kind: 'read', detail: '/x/y.md', folder: '/x', options: [{ id: 'once', label: 'Allow this time', kind: 'allow_once' }, { id: 'always', label: 'Always allow this folder' }, { id: 'deny', label: 'Deny' }] }));
    f.push(ev({ type: 'question', question: 'q2', title: 'Run npm test', options: [{ id: 'yes', label: 'Allow' }] }));
    f.push(ev({ type: 'question', question: 'q3', title: 'Change it', kind: 'edit-mode', options: [{ id: 'open', label: 'Open' }, { id: 'keep', label: 'Keep' }] }));
    f.answer('q1', 'always');
    f.answer('q1', 'deny'); // the first answer stands
    f.push(ev({ type: 'answered', question: 'q1', option: 'always', by: 'person' }));
    f.push(ev({ type: 'answered', question: 'q2', option: null, by: 'person' }));
    f.push(ev({ type: 'answered', question: 'q3', option: null, by: 'turn-ended' }));
    f.push(ev({ type: 'answered', question: 'q9', option: null, by: 'turn-ended' }));
    f.push(ev({ type: 'notice', text: 'A bound was reached.' }));
    f.markChanged('t1');
    f.markChanged('t9');
    f.push(ev({ type: 'turn.ended', outcome: 'failed', error: 'The agent quit.' }));
    const m = f.messages()[1];
    expect(m?.tools.map((t) => [t.name, t.ok, t.text, t.kind, t.errors, t.running])).toEqual([
      ['add_step', true, 'Added step "gate". · 2 errors left', 'edit', 2, undefined],
      ['Read notes.md', true, 'Read notes.md', 'read', undefined, undefined],
      ['Run npm test', false, 'Run npm test: exit 1', 'look', undefined, undefined],
    ]);
    expect(m?.asks?.map((a) => [a.id, a.kind, a.folder, a.answer])).toEqual([
      ['q1', 'read', '/x', 'always'],
      ['q2', 'permission', undefined, '(cancelled)'],
      ['q3', 'edit-mode', undefined, '(not answered)'],
    ]);
    expect(m?.asks?.[0]?.options[0]).toEqual({ optionId: 'once', name: 'Allow this time', kind: 'allow_once' });
    expect(f.ask('q2')?.title).toBe('Run npm test');
    expect(f.ask('nope')).toBeUndefined();
    expect([m?.notices, m?.changed, m?.error, m?.running]).toEqual([['A bound was reached.'], true, 'The agent quit.', false]);

    for (const [outcome, error] of [['stopped', 'Stopped.'], ['interrupted', 'The Assistant stopped while it answered.'], ['failed', 'The assistant stopped.']] as const) {
      const g = new Fold([started('y', 't2'), ev({ type: 'tool', call: 'k', title: 'T', status: 'running' }, 't2'), ev({ type: 'turn.ended', outcome }, 't2')]);
      expect(g.messages()[1]).toMatchObject({ error, running: false, tools: [{ name: 'T', ok: true }] });
      expect(g.messages()[1]?.tools[0]?.running).toBeFalsy();
    }
  });

  it("shows your message before the turn starts, takes the turn's id when it does, and says why one failed", () => {
    seq = 0;
    const f = new Fold();
    f.fail('nothing to fail');
    f.note('nothing to note');
    expect(f.messages()).toEqual([]);
    f.pending('Hello', ['shot.png']);
    expect(f.messages().map((m) => [m.id, m.text, m.files, m.running])).toEqual([
      ['pending:you', 'Hello', ['shot.png'], undefined],
      ['pending:claude', '', undefined, true],
    ]);
    f.push(started('[Editor: x.]\n\nHello'));
    expect(f.messages().map((m) => [m.id, m.text])).toEqual([
      ['t1:you', 'Hello'],
      ['t1:claude', ''],
    ]);
    f.note('The answer did not reach the assistant.');
    f.fail('The stream broke.');
    expect(f.messages()[1]).toMatchObject({ error: 'The stream broke.', running: false, notices: ['The answer did not reach the assistant.'] });
    f.pending('Again');
    f.fail('Open a project first.');
    expect(f.messages()[3]).toMatchObject({ id: 'pending:claude', error: 'Open a project first.', running: false });
  });
});

describe('tool lines', () => {
  it("reads a flowbench tool's answer defensively: JSON, cut at 2000 characters, or nothing", () => {
    expect(readResult(undefined)).toEqual({});
    expect(readResult('[1]')).toEqual({});
    expect(readResult('null')).toEqual({});
    expect(readResult('{"ok":true,"did":"x","errors":2,"warnings":["w"],"valid":false}')).toEqual({ ok: true, did: 'x', errors: 2, warnings: 1, valid: false });
    expect(readResult('{"ok": false, "error": "No step \\"x\\".", "errors": 3, "warnings": 1, "valid": true, "doc": {"cut')).toEqual({ ok: false, error: 'No step "x".', errors: 3, warnings: 1, valid: true });
    expect(readResult('{"did":"Added.","errors":[{"a":1},{"b')).toEqual({ did: 'Added.' });
    expect(readResult('plain words')).toEqual({});
  });

  it('labels a call from its answer, or its title and kind', () => {
    expect(toolText('remove_step', false, { error: 'No step "x".' })).toBe('remove step: No step "x".');
    expect(toolText('remove_step', false, {})).toBe('remove step: refused');
    expect(toolText('describe', true, { valid: true, warnings: 1 })).toBe('describe · valid, 1 warning');
    expect(toolText('validate', true, { valid: true, warnings: 2 })).toBe('validate · valid, 2 warnings');
    expect(toolText('validate', true, { valid: true })).toBe('validate · valid');
    expect(toolText('connect', true, { did: 'Connected.', valid: false, errors: 1 })).toBe('Connected. · 1 error left');
    expect(toolText('connect', true, { valid: false })).toBe('connect · 0 errors left');
    const base = { seq: 1, at: AT, conversation: 'c1', turn: 't1', type: 'tool' as const, call: 'k', title: 'flowbench: x' };
    expect(toolLine({ ...base, status: 'failed', server: 'flowbench', tool: 'add_step', error: 'refused: locked' })).toMatchObject({ ok: false, text: 'add step: refused: locked' });
    expect(toolLine({ ...base, status: 'completed', server: 'flowbench', tool: 'validate', result: '{"ok":true,"valid":true}' })).toMatchObject({ ok: true, kind: 'look', errors: 0, text: 'validate · valid' });
    expect(toolLine({ ...base, status: 'completed', server: 'flowbench', tool: 'add_step', result: '{"ok":false,"error":"No such workflow."}' })).toMatchObject({ ok: false, text: 'add step: No such workflow.' });
    expect(toolLine({ ...base, status: 'completed', server: 'other', tool: 'add_step', title: 'Search', kind: 'search' })).toMatchObject({ name: 'Search', kind: 'read' });
    expect(toolLine({ ...base, status: 'failed', title: 'Fetch' })).toMatchObject({ ok: false, text: 'Fetch: failed', kind: 'look' });
  });

  it('folds a turn into one line', () => {
    const t = (name: string, ok = true, errors?: number, kind?: ToolLine['kind']): ToolLine => ({ id: name, name, ok, text: name, ...(errors !== undefined ? { errors } : {}), ...(kind ? { kind } : {}) });
    expect(toolSummary([t('describe'), t('add_step', true, 3), t('connect', true, 0), t('Read'), t('remove_step', false)])).toBe('✎ 2 edits · 1 read · 1 refused call · 0 errors left');
    expect(toolSummary([t('describe'), t('validate', true, 1)])).toBe('2 checks · 1 error left');
    expect(toolSummary([t('Read notes', true, undefined, 'read')])).toBe('1 read');
    expect(toolSummary([{ ...t('add_step'), running: true }])).toBe('1 tool call');
  });
});

describe('tokenCount', () => {
  it('reads at a glance', () => {
    expect([950, 1000, 1280, 34_400, 1_000_000, 1_540_000].map(tokenCount)).toEqual(['950', '1k', '1.3k', '34k', '1M', '1.5M']);
  });
});
