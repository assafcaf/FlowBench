/**
 * Chats survive a reload: they are saved per workflow and restored, the Agent SDK session id
 * comes back so the next message resumes it, New chat starts a fresh one that leaves the old
 * one in History, and a workflow rename moves the chat. Tool calls fold into one summary.
 */
import { describe, expect, it } from 'vitest';
import { createEditor } from '../../src/store/editor';
import { createChat, toolSummary, type ToolLine } from '../../src/claude/chat';
import { memoryBackend } from '../../src/claude/saved';
import type { TurnRequest } from '../../src/claude/client';
import { exampleDoc } from '../../src/store/persist';

function setup(backend = memoryBackend(), ed = createEditor(exampleDoc())) {
  const sent: TurnRequest[] = [];
  const chat = createChat({
    editorApi: () => ed,
    backend,
    runTurn: async (req, on) => {
      sent.push(req);
      on({ type: 'session', id: req.resume?.sessionId ?? `s${sent.length}`, agent: 'claude', cwd: '/tmp', instructions: 'h', resumed: !!req.resume });
      on({ type: 'tool', id: 't1', name: 'describe', ok: true, valid: true });
      on({ type: 'tool', id: 't2', name: 'add_step', ok: true, did: 'Added step "x".', valid: false, errors: 2 });
      on({ type: 'tool', id: 't3', name: 'connect', ok: true, did: 'Connected.', valid: true });
      on({ type: 'text', text: `Answer ${sent.length}` });
      on({ type: 'done', ok: true, costUsd: 0.1 });
    },
  });
  return { chat, backend, ed, sent };
}

describe('saved chats', () => {
  it('a reload restores the transcript and resumes the same session', async () => {
    const a = setup();
    await a.chat.getState().send('Add a gate');
    const key = a.ed.getState().doc.harness.name;
    const saved = a.backend.files.get(key)!;
    expect(saved.current).toBe(a.chat.getState().chatId);
    expect(saved.chats[0]).toMatchObject({ title: 'Add a gate', sessionId: 's1' });

    // A full page reload: a new store over the same saved chats.
    const b = setup(a.backend, a.ed);
    await b.chat.getState().restore();
    const s = b.chat.getState();
    expect(s.messages.map((m) => [m.role, m.text])).toEqual([['you', 'Add a gate'], ['claude', 'Answer 1']]);
    expect(s.messages.every((m) => !m.running)).toBe(true);
    expect(s.sessionId).toBe('s1');
    await b.chat.getState().send('And another');
    expect(b.sent[0]!.resume?.sessionId).toBe('s1');
    expect(b.chat.getState().messages).toHaveLength(4);
    expect(b.chat.getState().messages.map((m) => m.id)).toEqual([1, 2, 3, 4]); // ids continue
  });

  it('New chat starts fresh; the old chat stays in History and reopens', async () => {
    const a = setup();
    await a.chat.getState().send('First chat');
    const first = a.chat.getState().chatId!;
    await a.chat.getState().reset();
    expect(a.chat.getState()).toMatchObject({ messages: [], sessionId: undefined, chatId: undefined });

    const reloaded = setup(a.backend, a.ed);
    await reloaded.chat.getState().restore();
    expect(reloaded.chat.getState().messages).toEqual([]); // New chat survives a reload too

    await a.chat.getState().send('Second chat');
    expect(a.sent.at(-1)!.resume?.sessionId).toBeUndefined();
    expect(a.chat.getState().history.map((h) => h.title)).toEqual(['Second chat', 'First chat']);
    await a.chat.getState().openChat(first);
    expect(a.chat.getState()).toMatchObject({ chatId: first, sessionId: 's1' });
    expect(a.chat.getState().messages[0]!.text).toBe('First chat');
  });

  it('moves the chat when Claude renames the workflow', async () => {
    const ed = createEditor(exampleDoc());
    const backend = memoryBackend();
    const chat = createChat({
      editorApi: () => ed,
      backend,
      runTurn: async (req, on) => {
        on({ type: 'session', id: 's1', agent: 'claude', cwd: '/tmp', instructions: 'h', resumed: false });
        on({ type: 'doc', doc: { ...req.doc, harness: { ...req.doc.harness, name: 'pad' } } });
        on({ type: 'done', ok: true });
      },
    });
    const before = ed.getState().doc.harness.name;
    ed.getState().startDraft();
    await chat.getState().send('Replace it with PAD');
    expect(backend.files.get('pad')!.chats).toHaveLength(1);
    expect(backend.files.get(before)!.chats).toHaveLength(0);
  });
});

describe('tool summary', () => {
  const t = (name: string, ok = true, errors?: number): ToolLine => ({ id: name, name, ok, text: name, ...(errors !== undefined ? { errors } : {}) });
  it('folds a turn into one line', () => {
    expect(toolSummary([t('describe'), t('add_step', true, 3), t('connect', true, 0), t('Read'), t('remove_step', false)])).toBe('✎ 2 edits · 1 read · 1 refused call · 0 errors left');
    expect(toolSummary([t('describe'), t('validate', true, 1)])).toBe('2 checks · 1 error left');
  });
  it('is what a turn stores', async () => {
    const a = setup();
    await a.chat.getState().send('x');
    expect(toolSummary(a.chat.getState().messages[1]!.tools)).toBe('✎ 2 edits · 0 errors left');
  });
});
