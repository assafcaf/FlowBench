/**
 * A gate's reject loops back with the person's note (S01, S02): the note reaches the agent word for
 * word on its next try, the try counter on the card moves, and Approve then ends the run.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skipReason, STACK, useSuite, WORKFLOWS, unexpected } from './support/suite.js';

const NOTE = 'Make it about the moon, and say "lunar" once.';
const skip = skipReason({ real: false });
const s = useSuite('gate-loop', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: { default: [{ write: 'outputs', text: 'A note.\n', usage: { inputTokens: 500, outputTokens: 100 } }] },
});

describe.skipIf(skip !== undefined)(`gate reject loop on ${STACK}`, () => {
  it('reject with a note → the writer gets the note → approve → done', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note about the sky'] });

    const card = await run.card('main.ok');
    expect(await card.innerText()).toMatch(/try 1 of 2/);
    await run.decide('main.ok', 'Reject', NOTE);

    // the writer works again, then the gate asks again
    await run.waitForStep('main.ok', 'needs-you');
    const again = await run.card('main.ok');
    expect(await again.innerText()).toMatch(/try 2 of 2|last try|no tries left/i);
    const prompts = s.mock.prompts().map((p) => p.prompt);
    expect(prompts.length).toBeGreaterThanOrEqual(2);
    expect(prompts.at(-1)).toContain(NOTE);
    await ui.shot('second-ask');

    await run.decide('main.ok', 'Approve');
    await run.waitForStatus(/done/i);
    // both tries' tokens add up in the run's total (S19)
    expect(await run.meta()).toMatch(/1k tokens in · 200 out|1\.0k tokens in · 200 out/);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
