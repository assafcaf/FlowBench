/**
 * The Claude panel's conversation: events from the local server reach the chat and the canvas,
 * a whole turn is one undo step, and failures and Stop end the turn cleanly.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { createEditor } from '../../src/store/editor';
import { createChat, toolText } from '../../src/claude/chat';
import { memoryBackend } from '../../src/claude/saved';
import { ndjsonSplitter, type StudioEvent, type TurnRequest } from '../../src/claude/client';
import { exampleDoc } from '../../src/store/persist';

const renamed = (d: WorkflowFile, description: string): WorkflowFile => ({ ...d, harness: { ...d.harness, description } });

describe('ndjsonSplitter', () => {
  it('joins lines split across chunks', () => {
    const got: StudioEvent[] = [];
    const s = ndjsonSplitter((e) => got.push(e));
    s.push('{"type":"text","te');
    s.push('xt":"a"}\n{"type":"session","id":"x"}\n{"type":"done",');
    s.push('"ok":true}');
    s.end();
    expect(got).toEqual([{ type: 'text', text: 'a' }, { type: 'session', id: 'x' }, { type: 'done', ok: true }]);
  });
});

describe('chat', () => {
  it('streams a turn into the chat and the canvas; one Undo takes the whole turn back', async () => {
    const ed = createEditor(exampleDoc());
    const before = ed.getState().doc;
    let sent: TurnRequest | undefined;
    const chat = createChat({
      editorApi: () => ed,
      backend: memoryBackend(),
      runTurn: async (req, on) => {
        sent = req;
        on({ type: 'session', id: 's1', agent: 'claude', cwd: '/tmp', instructions: 'h', resumed: false });
        on({ type: 'tool', id: 't1', name: 'set_harness', ok: true, did: 'Updated the harness.', valid: false, errors: 2 });
        on({ type: 'doc', doc: renamed(req.doc, 'one') });
        on({ type: 'doc', doc: renamed(req.doc, 'two') });
        on({ type: 'text', text: 'Renamed it. ' });
        on({ type: 'done', ok: true });
      },
    });
    ed.getState().select({ kind: 'step', id: 'spec' });
    ed.getState().startDraft();
    await chat.getState().send('rename it');
    expect(sent).toMatchObject({ message: 'rename it', mode: 'edit', context: { workflow: before.root, selection: { kind: 'step', id: 'spec' } } });
    expect(sent!.resume?.sessionId).toBeUndefined();
    expect(ed.getState().doc.harness.description).toBe('two');
    expect(ed.getState().past).toHaveLength(1);
    const s = chat.getState();
    expect(s.sessionId).toBe('s1');
    expect(s.running).toBe(false);
    expect(s.messages.map((m) => m.role)).toEqual(['you', 'claude']);
    expect(s.messages[1]).toMatchObject({ text: 'Renamed it.', changed: true, running: false, tools: [{ text: 'Updated the harness. · 2 errors left' }] });

    ed.getState().undo();
    expect(ed.getState().doc).toBe(before);

    await chat.getState().send('again');
    expect(sent!.resume?.sessionId).toBe('s1'); // the conversation carries on
  });

  it('read-only until Edit: the turn is sent as ask and doc events change nothing', async () => {
    const ed = createEditor(exampleDoc());
    const before = ed.getState().doc;
    let sent: TurnRequest | undefined;
    const chat = createChat({
      editorApi: () => ed,
      backend: memoryBackend(),
      runTurn: async (req, on) => {
        sent = req;
        on({ type: 'doc', doc: renamed(req.doc, 'sneaky') });
        on({ type: 'done', ok: true });
      },
    });
    await chat.getState().send('rename it');
    expect(sent!.mode).toBe('ask');
    expect(ed.getState().doc).toBe(before);
    expect(ed.getState().past).toHaveLength(0);
  });

  it('a failed turn shows the error and changes nothing', async () => {
    const ed = createEditor(exampleDoc());
    const chat = createChat({
      editorApi: () => ed,
      backend: memoryBackend(),
      runTurn: async () => {
        throw new Error('The Claude server answered 500.');
      },
    });
    await chat.getState().send('hi');
    expect(chat.getState().messages[1]).toMatchObject({ error: 'The Claude server answered 500.', running: false });
    expect(ed.getState().past).toHaveLength(0);
    await chat.getState().send('   ');
    expect(chat.getState().messages).toHaveLength(2);
  });

  it('labels tool lines', () => {
    expect(toolText({ type: 'tool', id: 'a', name: 'remove_step', ok: false, error: 'No step "x".' })).toBe('remove step: No step "x".');
    expect(toolText({ type: 'tool', id: 'a', name: 'describe', ok: true, valid: true, warnings: 1 })).toBe('describe · valid, 1 warning');
  });
});
