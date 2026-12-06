import { describe, expect, it } from 'vitest';
import { Story, TEXT_LIMIT, callName, detailOf, fillJson, fillParams, fillVars, modelChoices, modelOf, modelsOf, MODELS_LIMIT, ranOn, textOf, tokensOf } from '../src/index.js';

const said = (text: string, nested = false) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...(nested ? { _meta: { claudeCode: { parentToolUseId: 'p' } } } : {}) });
const thought = (text: string, nested = false) => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text }, ...(nested ? { _meta: { claudeCode: { parentToolUseId: 'p' } } } : {}) });

describe('the story of a turn', () => {
  it('gathers text into whole pieces, thinking apart from talking, and keeps the last message', () => {
    const s = new Story();
    expect(s.take(said('Hel'))).toEqual([]);
    expect(s.take(said('lo.'))).toEqual([]);
    expect(s.take(thought('Hmm.'))).toEqual([{ kind: 'text', text: 'Hello.' }]);
    expect(s.take(said('Ok.'))).toEqual([{ kind: 'text', text: 'Hmm.', thought: true }]);
    expect(s.end()).toEqual([{ kind: 'text', text: 'Ok.' }]);
    expect(s.last()).toBe('Hello.Ok.');
    expect(s.end()).toEqual([]);
  });

  it('leaves out what a subagent says and thinks, empty chunks and updates it does not know', () => {
    const s = new Story();
    for (const u of [said('inner', true), thought('inner', true), said(''), thought(''), { sessionUpdate: 'mystery' }, null, 'x', { sessionUpdate: 'usage_update' }]) expect(s.take(u)).toEqual([]);
    expect(s.end()).toEqual([]);
  });

  it('reports a tool call when it starts and whenever what it shows changes, then once when it ends (ADR-0051)', () => {
    const s = new Story();
    s.take(said('Before.'));
    expect(s.take({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Terminal', kind: 'execute', status: 'in_progress' })).toEqual([
      { kind: 'text', text: 'Before.' },
      { kind: 'tool', name: 'Terminal', call: 't1', status: 'running', act: 'execute' },
    ]);
    expect(s.take({ sessionUpdate: 'tool_call_update', toolCallId: 't1', rawInput: { command: 'npm test' }, _meta: { claudeCode: { toolName: 'Bash' } }, locations: [{ path: 'a.ts' }, { path: 'a.ts' }, { nope: 1 }] })).toEqual([
      { kind: 'tool', name: 'Ran npm test', call: 't1', status: 'running', tool: 'Bash', act: 'execute', paths: ['a.ts'] },
    ]);
    // an update that changes nothing shown is not a line, nor is a status ACP does not know
    expect(s.take({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'mystery', content: [] })).toEqual([]);
    const lines = 'one\ntwo\nthree\nfour';
    expect(s.take({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: lines } }, { type: 'diff' }] })).toEqual([
      { kind: 'tool', name: 'Ran npm test', call: 't1', status: 'failed', ok: false, tool: 'Bash', act: 'execute', paths: ['a.ts'], error: 'two\nthree\nfour' },
    ]);
    // a late repeat of its end is not a second line
    expect(s.take({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })).toEqual([]);
    expect(s.take({ sessionUpdate: 'tool_call', toolCallId: 't2', status: 'failed' })).toEqual([{ kind: 'tool', name: 'Tool', call: 't2', status: 'failed', ok: false, error: 'failed' }]);
    expect(s.take({ sessionUpdate: 'tool_call', toolCallId: 't5' })).toEqual([{ kind: 'tool', name: 'Tool', call: 't5', status: 'pending' }]);
    expect(s.take({ sessionUpdate: 'tool_call_update', toolCallId: 't5', status: 'completed' })).toEqual([{ kind: 'tool', name: 'Tool', call: 't5', status: 'completed', ok: true }]);
    expect(s.take({ sessionUpdate: 'tool_call', status: 'completed' })).toEqual([]);
    const long = 'x'.repeat(400);
    expect(s.take({ sessionUpdate: 'tool_call', toolCallId: 't3', title: 'Write', kind: 'edit', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: long } }] })).toEqual([
      { kind: 'tool', name: 'Write', call: 't3', status: 'failed', ok: false, act: 'edit', error: `…${'x'.repeat(299)}` },
    ]);
    // a subagent's calls make no line of their own
    expect(s.take({ sessionUpdate: 'tool_call', toolCallId: 't4', status: 'in_progress', _meta: { claudeCode: { parentToolUseId: 'p' } } })).toEqual([]);
    expect(s.take({ sessionUpdate: 'tool_call', toolCallId: 't4', status: 'completed', _meta: { claudeCode: { parentToolUseId: 'p' } } })).toEqual([]);
    expect(s.last()).toBe('');
  });

  it('reports plans and context use as the agent gives them', () => {
    const s = new Story();
    expect(s.take({ sessionUpdate: 'plan', entries: [{ content: 'Read', status: 'completed' }, { content: 1 }, 'x'] })).toEqual([{ kind: 'plan', entries: [{ content: 'Read', status: 'completed' }] }]);
    expect(s.take({ sessionUpdate: 'plan' })).toEqual([{ kind: 'plan', entries: [] }]);
    expect(s.take({ sessionUpdate: 'usage_update', used: 5 })).toEqual([{ kind: 'usage', used: 5 }]);
    expect(s.take({ sessionUpdate: 'usage_update', size: 9, used: -1 })).toEqual([{ kind: 'usage', size: 9 }]);
  });

  it('keeps a piece of text within its bound, its end kept', () => {
    const s = new Story();
    s.take(said('a'.repeat(TEXT_LIMIT)));
    s.take(said('END'));
    const [t] = s.end();
    expect(t).toMatchObject({ kind: 'text' });
    const text = t?.kind === 'text' ? t.text : '';
    expect(text.length).toBe(TEXT_LIMIT);
    expect(text.startsWith('…')).toBe(true);
    expect(text.endsWith('END')).toBe(true);
  });
});

describe('the words of a tool call', () => {
  it('uses the agent\'s title, else what it ran or touched, else its tool or kind', () => {
    expect(callName({ title: 'Read a.md' })).toBe('Read a.md');
    expect(callName({ title: 'Terminal', kind: 'execute', detail: 'ls' })).toBe('Ran ls');
    expect(callName({ kind: 'read', detail: 'a.md' })).toBe('Read a.md');
    expect(callName({ kind: 'other', detail: 'a.md' })).toBe('Tool a.md');
    expect(callName({ tool: 'TodoWrite' })).toBe('TodoWrite');
    expect(callName({ kind: 'fetch' })).toBe('Fetch');
    expect(detailOf({ file_path: 'b.md' })).toBe('b.md');
    expect(detailOf({ path: '' })).toBeUndefined();
    expect(detailOf('x')).toBeUndefined();
    expect(textOf({ type: 'image' })).toBe('');
  });
});

describe('what a turn ends with', () => {
  it('reads tokens and the model only as the agent reports them, never a guessed zero', () => {
    expect(tokensOf({ inputTokens: 1, outputTokens: 2, cachedWriteTokens: 3 })).toEqual({ input: 1, output: 2, cacheWrite: 3 });
    expect(tokensOf({ inputTokens: 1 })).toBeUndefined();
    expect(tokensOf(null)).toBeUndefined();
    expect(modelOf([{ category: 'mode', currentValue: 'x' }, { category: 'model', currentValue: 'big' }])).toBe('big');
    expect(modelOf([{ category: 'model', currentValue: '' }, 'x'])).toBeUndefined();
    expect(modelOf(undefined)).toBeUndefined();
  });

  it('reads every model the turn ran on from the harness\'s own accounting, and picks the one that did most', () => {
    const meta = { quota: { model_usage: [{ model: 'a', token_count: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 50, cachedWriteTokens: 2 } }, { model: 'b', token_count: { inputTokens: 40, outputTokens: 1 } }, { model: 'c' }, { model: '' }, 'x'] } };
    const models = modelsOf(meta);
    expect(models).toEqual([{ model: 'a', tokens: { input: 1, output: 1, cacheRead: 50, cacheWrite: 2 } }, { model: 'b', tokens: { input: 40, output: 1 } }, { model: 'c' }]);
    // cache reads count as work done: a counts 54, b 41
    expect(ranOn(models, 'named', [{ category: 'model', currentValue: 'opt' }], true)).toBe('a');
    expect(ranOn([], 'named', [{ category: 'model', currentValue: 'opt' }], true)).toBe('named');
    expect(ranOn([], undefined, [{ category: 'model', currentValue: 'opt' }], true)).toBe('opt');
    expect(ranOn([], undefined, [{ category: 'model', currentValue: 'default' }], false)).toBeUndefined();
    expect(modelsOf({ quota: { model_usage: Array.from({ length: MODELS_LIMIT + 4 }, (_, i) => ({ model: `m${String(i)}` })) } })).toHaveLength(MODELS_LIMIT);
    for (const m of [undefined, {}, { quota: 1 }, { quota: { model_usage: 'x' } }]) expect(modelsOf(m)).toEqual([]);
  });

  it('remembers the model the harness named on its last usage report', () => {
    const s = new Story();
    expect(s.model()).toBeUndefined();
    s.take({ sessionUpdate: 'usage_update', used: 1, _meta: { '_claude/model': 'x' } });
    s.take({ sessionUpdate: 'usage_update', used: 2, _meta: { other: 1 } });
    s.take({ sessionUpdate: 'usage_update', used: 2, _meta: 'odd' });
    expect(s.model()).toBe('x');
  });

  it('lists the models an agent offers, groups flattened, names falling back to the value', () => {
    const offered = [
      { category: 'mode', type: 'select', id: 'mode', currentValue: 'ask', options: [] },
      {
        category: 'model',
        type: 'select',
        id: 'model',
        currentValue: 'big',
        options: [
          { value: 'big', name: 'Big', description: 'The careful one' },
          { group: 'fast', name: 'Fast', options: [{ value: 'small', name: '' }, { value: '' }, 'x'] },
          { value: 'mid', name: 'Mid', description: '' },
        ],
      },
    ];
    expect(modelChoices(offered)).toEqual({
      id: 'model',
      current: 'big',
      options: [
        { value: 'big', name: 'Big', description: 'The careful one' },
        { value: 'small', name: 'small' },
        { value: 'mid', name: 'Mid' },
      ],
    });
    expect(modelChoices([{ category: 'model', type: 'boolean', id: 'm', currentValue: 'a', options: [] }])).toBeUndefined();
    expect(modelChoices([{ category: 'model', type: 'select', id: 'm', currentValue: 'a' }])).toBeUndefined();
    expect(modelChoices('nope')).toBeUndefined();
  });
});

describe('placeholders', () => {
  const v = { agent: 'writer', cwd: '/w', roleFile: '/w/r.md' };
  it('fills the turn\'s own names in strings and JSON, and secrets by param', () => {
    expect(fillVars('{agent}@{cwd}:{roleFile} {other}', v)).toBe('writer@/w:/w/r.md {other}');
    expect(fillJson({ a: ['{agent}', 1, true, null, { b: '{cwd}' }] }, v)).toEqual({ a: ['writer', 1, true, null, { b: '/w' }] });
    expect(fillParams('{param:t} {param:u}', new Map([['t', 'T']]), false)).toBe('T {param:u}');
    expect(() => fillParams('{param:u}', new Map(), true)).toThrow('needs the secret param "u"');
  });
});
