/** Find's "Ask the assistant" on the Assistant service: one `find` conversation, one turn, read to its end, then removed. */
import type { Digest } from '@flowbench/core';
import type { Slug } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { FIND_PROFILE, askAgent, canAsk, turnReader } from '../../src/find/ask';
import { FakeAssistant } from '../claude/fake';

const digest = (key: string, workflow: Slug, name: string): Digest => ({ key, workflow, name, description: `${name} things`, startable: true, inputs: [], steps: [], agents: [], gates: [], loops: 0, parallel: false, traits: [] });
const CANDIDATES = [digest('p1/ship', 'ship', 'Ship'), digest('p1/fix', 'fix', 'Hotfix')];

describe('canAsk', () => {
  it('is true only when the Assistant has the find profile', async () => {
    const f = new FakeAssistant();
    expect(await canAsk(f.port)).toBe(false);
    f.profileList = [...f.profileList, { name: FIND_PROFILE, description: 'Find' }];
    expect(await canAsk(f.port)).toBe(true);
  });
});

describe('askAgent', () => {
  it('sends the candidates in one turn, keeps only real picks, names the agent and removes the conversation', async () => {
    const f = new FakeAssistant();
    f.onSend = (turn, m, conv) => {
      expect(m.text).toContain('[p1/ship] Ship');
      f.push(conv, turn, { type: 'text', text: 'thinking', thought: true });
      f.push(conv, turn, { type: 'text', text: '{"picks":[{"key":"p1/ship","why":"It ships."},', thought: false });
      f.push(conv, turn, { type: 'text', text: '{"key":"p9/made-up","why":"No."}]}', thought: false });
      f.push(conv, turn, { type: 'turn.ended', outcome: 'done', agent: 'Claude Code' });
    };
    const r = await askAgent('ship a feature', CANDIDATES, new AbortController().signal, f.port);
    expect(r).toEqual({ picks: [{ key: 'p1/ship', why: 'It ships.' }], agent: 'Claude Code' });
    const create = f.calls.find((c) => c.call === 'create');
    expect(create?.args[1]).toEqual({ profile: FIND_PROFILE, title: 'Find a workflow' });
    expect(f.calls.filter((c) => c.call === 'remove')).toHaveLength(1);
    expect(f.logs.size).toBe(0);
  });

  it('declines a question the agent asks, and fails with the turn\'s own reason', async () => {
    const f = new FakeAssistant();
    f.onSend = (turn, _m, conv) => {
      f.push(conv, turn, { type: 'question', question: 'q1', title: 'Read a file?', options: [{ id: 'y', label: 'Yes' }] });
      f.onAnswer = () => f.push(conv, turn, { type: 'turn.ended', outcome: 'failed', error: 'The agent is not signed in.' });
    };
    await expect(askAgent('ship', CANDIDATES, new AbortController().signal, f.port)).rejects.toThrow('The agent is not signed in.');
    expect(f.calls.find((c) => c.call === 'answer')?.args[2]).toEqual({ question: 'q1', option: null });
    expect(f.calls.filter((c) => c.call === 'remove')).toHaveLength(1);
  });

  it('stops when the person closes Find, and still removes the conversation', async () => {
    const f = new FakeAssistant();
    const ctl = new AbortController();
    f.onSend = () => queueMicrotask(() => ctl.abort());
    await expect(askAgent('ship', CANDIDATES, ctl.signal, f.port)).rejects.toThrow('The search was stopped.');
    expect(f.calls.filter((c) => c.call === 'remove')).toHaveLength(1);
  });

  it('passes a refusal on in the service\'s words, starting nothing', async () => {
    const f = new FakeAssistant();
    f.refuse.set('create', 'There is no profile "find".');
    await expect(askAgent('ship', CANDIDATES, new AbortController().signal, f.port)).rejects.toThrow('There is no profile "find".');
    expect(f.calls.filter((c) => c.call === 'send')).toHaveLength(0);
  });
});

describe('turnReader', () => {
  it('reads only its own turn, and names a stop', () => {
    const r = turnReader('t1');
    const head = { seq: 1, at: '2026-12-03T10:00:00.000Z', conversation: 'c1' };
    expect(r.take({ ...head, turn: 't0', type: 'text', text: 'old', thought: false })).toEqual({});
    expect(r.take({ ...head, turn: 't1', type: 'turn.ended', outcome: 'stopped' })).toEqual({ ended: { ok: false, error: 'The search was stopped.' } });
  });
});
