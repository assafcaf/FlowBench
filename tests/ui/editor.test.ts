/**
 * A person builds a workflow in the editor and runs it, with no file: in a project that has a
 * writer agent, New workflow → the + on the Start–Done wire › writer → the + after it › Gate (the
 * editor wires reject back to the writer) → Save version → Run → reject once → approve → done.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skipReason, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('editor', {
  repos: { drafts: { 'README.md': '# Drafts\n' } },
  mock: { default: [{ write: 'outputs', text: 'A first draft.\n', usage: { inputTokens: 250, outputTokens: 50 } }] },
});

describe.skipIf(skip !== undefined)('build in the editor, then run', () => {
  it('new workflow → agent + gate on wires → save → run → reject → approve', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    const ed = await ui.newWorkflow(project, 'Two drafts');
    expect(await ed.blocks()).toEqual(['start', 'done']);

    await ed.insertOnWire('Start', 'Done', 'writer');
    await ed.writeTask((await ed.blocks()).find((id) => id !== 'start' && id !== 'done') ?? '', 'Write a first draft of what is asked.');
    await ed.insertOnWire('Writer', 'Done', 'Gate');
    expect((await ed.blocks()).length).toBe(4);
    // the pill follows the edits (the task just typed included) as they are checked
    await expect.poll(() => ed.problems()).toBe('No errors');
    await ui.shot('built');
    await ed.saveVersion();

    const run = await ui.startRun({ repo: s.repos['drafts'] ?? '', inputs: ['Draft a welcome line'] });
    // the step list shows a step once it has started: the gate's row comes when the writer is done
    const gateKey = async () => (await run.steps()).find((st) => st.key.endsWith('approve-note'))?.key;
    await expect.poll(gateKey, { timeout: 60_000, interval: 250 }).toBeDefined();
    const gate = await gateKey();
    await run.decide(gate ?? '', 'Reject', 'Shorter, please.');
    await run.decide(gate ?? '', 'Approve');
    await run.waitForStatus(/done/i);
    expect(s.mock.prompts().at(-1)?.prompt).toContain('Shorter, please.');
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
