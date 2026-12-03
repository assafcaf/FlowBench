/**
 * The panel's chat on the Assistant service (a fake one): a turn goes out with the context line,
 * attachments and mode; its events fold into messages; a flowbench edit shows the Registry draft
 * as one undo step; "open edit mode" opens the draft first; Stop, New chat, History and resume.
 */
import { describe, expect, it } from 'vitest';
import type { SendMessageInput } from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import { createEditor } from '../../src/store/editor';
import { createChat, titleOf } from '../../src/claude/chat';
import { exampleDoc } from '../../src/store/persist';
import { FakeAssistant } from './fake';

const described = (d: WorkflowFile, description: string): WorkflowFile => ({ ...d, harness: { ...d.harness, description } });

function setup(o: { a?: FakeAssistant; requireDraft?: boolean; project?: string } = {}) {
  const a = o.a ?? new FakeAssistant();
  const ed = createEditor(exampleDoc(), { requireDraft: o.requireDraft ?? false });
  const shown: string[] = [];
  /** What the Registry's draft holds; the fake agent's edits write here. */
  const registry = { doc: ed.getState().doc, revision: 1, seen: 1 };
  let flushed = 0;
  const chat = createChat({
    editorApi: () => ed,
    assistant: a.port,
    project: () => o.project ?? 'p1',
    flush: async () => {
      flushed++;
    },
    wait: async () => undefined,
    // As store/projects.ts does: read the draft, show it when it changed and a draft is open.
    showDraft: async (turn) => {
      shown.push(turn);
      if (registry.revision === registry.seen || !ed.getState().draft) return false;
      registry.seen = registry.revision;
      ed.getState().applyAgent(registry.doc, turn);
      return true;
    },
  });
  const agentEdits = (description: string) => {
    registry.doc = described(registry.doc, description);
    registry.revision++;
  };
  const sent = () => a.calls.filter((c) => c.call === 'send').map((c) => c.args[2] as SendMessageInput);
  return { a, ed, chat, shown, agentEdits, sent, flushes: () => flushed };
}

describe('a turn', () => {
  it('sends the context line, attachments and mode; the answer streams in; flowbench edits show the draft as one undo step', async () => {
    const { a, ed, chat, shown, agentEdits, sent, flushes } = setup();
    a.onSend = (turn, _m, conv) => {
      a.delta(conv, turn, 'Renaming', false);
      a.push(conv, turn, { type: 'tool', call: 'k1', title: 'describe', status: 'completed', server: 'flowbench', tool: 'describe', result: '{"ok":true,"valid":true}' });
      agentEdits('one');
      a.push(conv, turn, { type: 'tool', call: 'k2', title: 'set_harness', status: 'running', server: 'flowbench', tool: 'set_harness' });
      a.push(conv, turn, { type: 'tool', call: 'k2', title: 'set_harness', status: 'completed', server: 'flowbench', tool: 'set_harness', result: '{"ok":true,"did":"Updated the harness.","valid":false,"errors":2}' });
      agentEdits('two');
      a.push(conv, turn, { type: 'tool', call: 'k3', title: 'set_harness', status: 'completed', server: 'flowbench', tool: 'set_harness', result: '{"ok":true,"did":"Updated again.","valid":true}' });
      a.push(conv, turn, { type: 'text', text: 'Renamed it. ', thought: false });
      a.push(conv, turn, { type: 'turn.ended', outcome: 'done' });
    };
    const before = ed.getState().doc;
    ed.getState().select({ kind: 'step', id: 'spec' });
    ed.getState().startDraft();
    await chat.getState().send('  rename it ', [{ kind: 'file', name: 'brief.pdf', data: 'AAAA', size: 3 }]);
    expect(flushes()).toBe(1);
    expect(a.calls.find((c) => c.call === 'create')?.args[1]).toEqual({ profile: 'editor', ref: 'p1', title: 'rename it' });
    expect(sent()[0]).toEqual({
      text: `[Editor: the canvas shows workflow "${before.root}"; the selected block is "spec"; Edit is on: you may change the workflow (a draft until they press Update).]\n\nrename it`,
      attachments: [{ kind: 'file', name: 'brief.pdf', data: 'AAAA' }],
      mode: 'edit',
    });
    // Only the calls that change the draft read it again: not describe, not a running call.
    expect(shown).toEqual(['t2', 't2']);
    expect(ed.getState().doc.harness.description).toBe('two');
    expect(ed.getState().past).toHaveLength(1);
    const s = chat.getState();
    expect([s.running, s.chatId, s.project]).toEqual([false, 'c1', 'p1']);
    expect(s.messages.map((m) => [m.role, m.text])).toEqual([
      ['you', 'rename it'],
      ['claude', 'Renamed it.'],
    ]);
    expect(s.messages[0]?.files).toEqual(['brief.pdf']);
    expect(s.messages[1]).toMatchObject({ changed: true, running: false });
    expect(s.messages[1]?.tools.map((t) => t.text)).toEqual(['describe · valid', 'Updated the harness. · 2 errors left', 'Updated again. · valid']);
    expect(s.history.map((h) => h.title)).toEqual(['rename it']);

    ed.getState().undo();
    expect(ed.getState().doc).toBe(before);

    // The next message goes on in the same conversation.
    await chat.getState().send('again');
    expect(a.calls.filter((c) => c.call === 'create')).toHaveLength(1);
    expect(a.calls.filter((c) => c.call === 'send').map((c) => c.args[1])).toEqual(['c1', 'c1']);
    expect(chat.getState().messages).toHaveLength(4);
  });

  it('read-only until Edit: the turn is sent as ask, and nothing is shown or flushed', async () => {
    const { a, ed, chat, shown, sent, flushes } = setup({ requireDraft: true });
    a.onSend = (turn, _m, conv) => {
      a.push(conv, turn, { type: 'tool', call: 'k1', title: 'add_step', status: 'failed', server: 'flowbench', tool: 'add_step', error: 'refused' });
      a.push(conv, turn, { type: 'turn.ended', outcome: 'done' });
    };
    const before = ed.getState().doc;
    await chat.getState().send('rename it');
    expect(sent()[0]?.mode).toBe('ask');
    expect(sent()[0]?.text).toMatch(/the workflow is locked/);
    expect([shown, flushes(), ed.getState().doc === before]).toEqual([[], 0, true]);
    expect(chat.getState().messages[1]?.tools[0]).toMatchObject({ ok: false, text: 'add step: refused' });
  });

  it('a refusal or a broken stream ends the turn with the reason; empty messages and a second send while running are ignored', async () => {
    const { a, chat } = setup();
    a.refuse.set('create', 'The Assistant is down.');
    await chat.getState().send('hi');
    expect(chat.getState().messages[1]).toMatchObject({ error: 'The Assistant is down.', running: false });
    expect(chat.getState().running).toBe(false);
    await chat.getState().send('   ');
    expect(chat.getState().messages).toHaveLength(2);

    a.onSend = () => undefined;
    a.refuse.set('stream', 'The stream broke.');
    await chat.getState().send('hello');
    expect(chat.getState().messages[3]).toMatchObject({ error: 'The stream broke.', running: false });

    const none = setup({ project: '' });
    await none.chat.getState().send('hi');
    expect(none.chat.getState().messages[1]?.error).toMatch(/Open a project first/);
  });

  it('Stop asks the service; the turn ends as stopped. A Stop that fails frees the panel and says why', async () => {
    const { a, chat } = setup();
    let release = (): void => undefined;
    a.onSend = (turn, _m, conv) => {
      a.push(conv, turn, { type: 'text', text: 'Working', thought: false });
      release = () => a.push(conv, turn, { type: 'turn.ended', outcome: 'done' });
    };
    await chat.getState().stop(); // nothing to stop yet
    const sending = chat.getState().send('long job');
    await until(() => chat.getState().messages[1]?.text === 'Working');
    expect(chat.getState().running).toBe(true);
    await chat.getState().send('another'); // refused while running
    await chat.getState().stop();
    await sending;
    expect(a.calls.filter((c) => c.call === 'stop')).toHaveLength(1);
    expect(chat.getState().messages[1]).toMatchObject({ error: 'Stopped.', running: false });
    expect(chat.getState().messages).toHaveLength(2);

    const next = chat.getState().send('again');
    await until(() => chat.getState().messages[3]?.text === 'Working');
    a.refuse.set('stop', 'Not reachable.');
    await chat.getState().stop();
    await next;
    expect(chat.getState()).toMatchObject({ running: false });
    expect(chat.getState().messages[3]?.error).toBe('Not stopped: Not reachable.');
    release();
  });
});

describe('questions', () => {
  for (const choice of ['open', 'keep'] as const) {
    it(`edit mode asked mid-turn, "${choice}": "open" starts the draft first, then answers; the change lands in it`, async () => {
      const { a, ed, chat, agentEdits } = setup({ requireDraft: true });
      a.onSend = (turn, _m, conv) => {
        a.push(conv, turn, { type: 'question', question: 'q1', title: 'change the workflow', kind: 'edit-mode', options: [{ id: 'open', label: 'Open edit mode and continue', kind: 'allow_once' }, { id: 'keep', label: 'Keep read-only', kind: 'reject_once' }] });
        a.onAnswer = (ans) => {
          // The draft is open by the time the answer arrives.
          expect(ed.getState().draft === null).toBe(ans.option !== 'open');
          a.push(conv, turn, { type: 'answered', question: 'q1', option: ans.option, by: 'person' });
          if (ans.option === 'open') {
            a.push(conv, turn, { type: 'mode', mode: 'edit' });
            agentEdits('edited');
            a.push(conv, turn, { type: 'tool', call: 'k1', title: 'add_step', status: 'completed', server: 'flowbench', tool: 'add_step', result: '{"ok":true}' });
          }
          a.push(conv, turn, { type: 'turn.ended', outcome: 'done' });
        };
      };
      const sending = chat.getState().send('Rename the harness');
      await until(() => !!chat.getState().messages[1]?.asks?.length);
      expect(chat.getState().messages[1]?.asks?.[0]).toMatchObject({ kind: 'edit-mode' });
      expect(chat.getState().messages[1]?.asks?.[0]?.answer).toBeUndefined();
      await chat.getState().answer('q1', choice);
      await sending;
      expect(a.calls.find((c) => c.call === 'answer')?.args[2]).toEqual({ question: 'q1', option: choice });
      expect(chat.getState().messages[1]?.asks?.[0]?.answer).toBe(choice);
      if (choice === 'open') {
        expect(ed.getState().draft).not.toBeNull();
        expect(ed.getState().doc.harness.description).toBe('edited');
        expect(chat.getState().messages[1]?.changed).toBe(true);
      } else {
        expect(ed.getState().draft).toBeNull();
        expect(ed.getState().doc.harness.description).not.toBe('edited');
      }
    });
  }

  it('a read question carries its folder; a cancel sends no option; a mode event opens the draft when answered elsewhere', async () => {
    const { a, ed, chat } = setup({ requireDraft: true });
    a.onSend = (turn, _m, conv) => {
      a.push(conv, turn, { type: 'question', question: 'r1', title: 'read /x/a.md', kind: 'read', detail: '/x/a.md', folder: '/x', options: [{ id: 'once', label: 'Allow this time' }, { id: 'always', label: 'Always allow this folder' }, { id: 'deny', label: 'Deny' }] });
      a.onAnswer = (ans) => {
        a.push(conv, turn, { type: 'answered', question: ans.question, option: ans.option, by: 'person' });
        a.push(conv, turn, { type: 'mode', mode: 'edit' });
        a.push(conv, turn, { type: 'turn.ended', outcome: 'done' });
      };
    };
    const sending = chat.getState().send('Read my notes');
    await until(() => !!chat.getState().messages[1]?.asks?.length);
    expect(chat.getState().messages[1]?.asks?.[0]).toMatchObject({ kind: 'read', folder: '/x', detail: '/x/a.md' });
    await chat.getState().answer('r1', undefined);
    await sending;
    expect(a.calls.find((c) => c.call === 'answer')?.args[2]).toEqual({ question: 'r1', option: null });
    expect(chat.getState().messages[1]?.asks?.[0]?.answer).toBe('(cancelled)');
    expect(ed.getState().draft).not.toBeNull();
  });

  it('an answer that does not go through is a note; answering with no chat does nothing', async () => {
    const { a, chat } = setup();
    await chat.getState().answer('q0', 'yes');
    expect(a.calls.filter((c) => c.call === 'answer')).toHaveLength(0);
    a.onSend = (turn, _m, conv) => {
      a.push(conv, turn, { type: 'question', question: 'q1', title: 'Run npm test', options: [{ id: 'yes', label: 'Allow' }] });
      a.onAnswer = () => a.push(conv, turn, { type: 'turn.ended', outcome: 'done' });
    };
    const sending = chat.getState().send('test it');
    await until(() => !!chat.getState().messages[1]?.asks?.length);
    a.refuse.set('answer', 'Gone.');
    await chat.getState().answer('q1', 'yes');
    expect(chat.getState().messages[1]?.notices).toEqual(['The answer did not reach the assistant. Gone.']);
    await chat.getState().answer('q1', 'yes');
    await sending;
    expect(chat.getState().messages[1]?.running).toBe(false);
  });
});

describe('saved chats', () => {
  it("restores the project's newest chat, page by page; History lists its chats, newest first; one reopens", async () => {
    const a = new FakeAssistant();
    a.conversation('old', 'First chat', '2026-12-01T10:00:00.000Z');
    a.push('old', 'o1', { type: 'turn.started', by: 'me', text: '[Editor: x.]\n\nFirst chat', attachments: [] });
    a.push('old', 'o1', { type: 'text', text: 'First answer', thought: false });
    a.push('old', 'o1', { type: 'turn.ended', outcome: 'done' });
    a.conversation('new', 'Second chat', '2026-12-02T10:00:00.000Z');
    a.push('new', 'n1', { type: 'turn.started', by: 'me', text: 'Second chat', attachments: [] });
    a.push('new', 'n1', { type: 'turn.ended', outcome: 'done' });
    const other = a.conversation('elsewhere', 'Another project', '2026-12-03T10:00:00.000Z');
    a.logs.set('elsewhere', { c: { ...other, ref: 'p2' }, items: [], seq: 0 });

    const { chat } = setup({ a });
    await chat.getState().restore();
    expect(a.calls.find((c) => c.call === 'conversations')?.args[0]).toEqual({ profile: 'editor', ref: 'p1', limit: 50 });
    expect(chat.getState().history.map((h) => [h.id, h.title])).toEqual([
      ['new', 'Second chat'],
      ['old', 'First chat'],
    ]);
    expect(chat.getState().chatId).toBe('new');
    expect(chat.getState().messages.map((m) => m.text)).toEqual(['Second chat', '']);

    await chat.getState().openChat('old');
    expect(chat.getState().chatId).toBe('old');
    expect(chat.getState().messages.map((m) => [m.role, m.text, m.running])).toEqual([
      ['you', 'First chat', undefined],
      ['claude', 'First answer', false],
    ]);
    // It goes on where it was: the next message is a turn of the same conversation.
    await chat.getState().send('More');
    expect(a.calls.filter((c) => c.call === 'send').map((c) => c.args[1])).toEqual(['old']);
  });

  it('a restored chat still in a turn is followed to its end; a project with no chat restores empty', async () => {
    const a = new FakeAssistant();
    a.conversation('busy', 'Busy');
    a.push('busy', 'b1', { type: 'turn.started', by: 'me', text: 'Long job', attachments: [] });
    const { chat } = setup({ a });
    await chat.getState().restore();
    await until(() => chat.getState().running);
    a.push('busy', 'b1', { type: 'text', text: 'Done.', thought: false });
    a.push('busy', 'b1', { type: 'turn.ended', outcome: 'done' });
    await until(() => !chat.getState().running);
    expect(chat.getState().messages[1]).toMatchObject({ text: 'Done.', running: false });

    const empty = setup({ project: 'p9' });
    await empty.chat.getState().restore();
    expect(empty.chat.getState()).toMatchObject({ chatId: undefined, messages: [], history: [], project: 'p9' });
    const none = setup({ project: '' });
    await none.chat.getState().restore();
    expect(none.a.calls).toEqual([]);
  });

  it('New chat: the next message starts a new conversation; the old one stays in History', async () => {
    const { a, chat } = setup();
    await chat.getState().send('First chat');
    chat.getState().reset();
    expect(chat.getState()).toMatchObject({ messages: [], chatId: undefined, running: false });
    await chat.getState().send('Second chat');
    expect(a.calls.filter((c) => c.call === 'create').map((c) => (c.args[1] as { title: string }).title)).toEqual(['First chat', 'Second chat']);
    expect(chat.getState().chatId).toBe('c3');
    await until(() => chat.getState().history.length === 2);
    expect(chat.getState().history.map((h) => h.title)).toEqual(['Second chat', 'First chat']);
  });

  it('titles a chat by the start of its first message', () => {
    expect(titleOf('  a\n b  ')).toBe('a b');
    expect(titleOf('x'.repeat(200))).toHaveLength(80);
    expect(titleOf('   ')).toBe('New chat');
  });
});

/** Lets the store's promises run until `ok` holds (no timers: microtasks only). */
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (ok()) return;
    await Promise.resolve();
  }
  throw new Error('never happened');
}
