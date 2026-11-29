/** Locked workflow: the agent asks to open edit mode in the answer; "open" starts the draft first, so its edits land there. */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { createEditor } from '../../src/store/editor';
import { createChat } from '../../src/claude/chat';
import { memoryBackend } from '../../src/claude/saved';
import { exampleDoc } from '../../src/store/persist';

const renamed = (d: WorkflowFile): WorkflowFile => ({ ...d, harness: { ...d.harness, description: 'edited' } });

describe('open edit mode from the answer', () => {
  for (const choice of ['open', 'keep'] as const) {
    it(`"${choice}"`, async () => {
      const ed = createEditor(exampleDoc(), { requireDraft: true });
      let answered: string | undefined;
      const chat = createChat({
        editorApi: () => ed,
        backend: memoryBackend(),
        answerPermission: async (_id, o) => {
          answered = o;
        },
        runTurn: async (req, on) => {
          on({ type: 'permission', id: 't-edit', title: 'change the workflow', kind: 'edit-mode', options: [{ optionId: 'open', name: 'Open edit mode and continue', kind: 'allow_once' }, { optionId: 'keep', name: 'Keep read-only', kind: 'reject_once' }] });
          await chat.getState().answer('t-edit', choice); // the person clicks, mid-turn
          if (answered === 'open') on({ type: 'doc', doc: renamed(req.doc) });
          on({ type: 'done', ok: true });
        },
      });
      expect(ed.getState().draft).toBeNull();
      await chat.getState().send('Rename the harness');
      expect(answered).toBe(choice);
      const m = chat.getState().messages[1]!;
      expect(m.permission).toMatchObject({ kind: 'edit-mode', answer: choice });
      if (choice === 'open') {
        expect(ed.getState().draft).not.toBeNull();
        expect(ed.getState().doc.harness.description).toBe('edited');
      } else {
        expect(ed.getState().draft).toBeNull();
        expect(ed.getState().doc.harness.description).not.toBe('edited');
      }
    });
  }
});
