/**
 * A nested workflow inside a nested workflow, in parallel copies (nested-polish.json, S34): a
 * lister writes two topics; one copy of "One note" per topic runs at once; inside each, the writer
 * drafts and a nested "Polish" workflow edits until its check passes (one failing try, then a pass).
 * Every level shows on the run page, each copy finishes, and the gate then ends the run.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skipReason, STACK, UI_WORKFLOWS, unexpected, useSuite } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('nested', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: {
    rules: [
      { match: 'List exactly three', turns: [{ write: 'outputs', text: '- red\n- blue\n' }] },
      { match: 'Write a short note', turns: [{ write: 'outputs', text: 'Draft\n', usage: { inputTokens: 100, outputTokens: 10 } }] },
      // the polish loop: the check's report comes back on the second try
      { match: 'needs at least three|note-check failed', turns: [{ write: 'outputs', text: 'One. Two. Three.\n', usage: { inputTokens: 200, outputTokens: 20 } }] },
      { match: 'Edit the draft note', turns: [{ write: 'outputs', text: 'Still a draft\n', usage: { inputTokens: 150, outputTokens: 15 } }] },
    ],
  },
});

describe.skipIf(skip !== undefined)(`nested in nested, in copies, on ${STACK}`, () => {
  it('two copies, each with a nested polish loop, then the gate', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(UI_WORKFLOWS, 'nested-polish.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['Colours'] });

    await run.waitForStep('main.ok', 'needs-you');
    await ui.shot('gate');
    const copies = await run.copies('main.each');
    expect(copies).toHaveLength(2);
    expect(copies.map((c) => c.state)).toEqual(['done', 'done']);
    const p = s.mock.prompts().map((x) => x.prompt);
    expect(p.filter((x) => x.includes('Write a short note'))).toHaveLength(2);
    // each copy: a failing edit, then a passing one
    const retry = /needs at least three|note-check failed/;
    expect(p.filter((x) => x.includes('Edit the draft note') && !retry.test(x))).toHaveLength(2);
    expect(p.filter((x) => retry.test(x))).toHaveLength(2);

    await run.decide('main.ok', 'Approve');
    await run.waitForStatus(/done/i);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
