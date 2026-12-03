/**
 * join: first (first-wins.json): three copies of a nested workflow start at once (fanOut 3); the
 * first to finish wins, the run goes on at once, and the two still working are cancelled: their
 * agents get an ACP cancel, they show as not finished (never as done), and nothing they would have
 * written appears.
 */
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { maxConcurrentTurns } from './support/facts.js';
import { scenario, skipReason, STACK, UI_WORKFLOWS, unexpected, useSuite } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('first-wins', {
  repos: { scouts: { 'README.md': '# Scouts\n' } },
  mock: {
    rules: [
      { match: 'List exactly three', turns: [{ write: 'outputs', text: '- north\n- south\n- east\n' }] },
      // copy 1 answers after a short wait (so all three are working at once); 2 and 3 never answer until cancelled
      { match: 'copies/1/', turns: [{ delayMs: 1500, write: 'outputs', text: 'North is clear. It is cold. Bring a coat.\n', usage: { inputTokens: 400, outputTokens: 60 } }] },
      { match: 'copies/[23]/', turns: [{ hang: true, context: { used: 900, size: 200000 } }] },
    ],
  },
});

describe.skipIf(skip !== undefined)(`join first on ${STACK}`, () => {
  scenario('first-wins')('the first copy to finish wins; the others are cancelled and the run goes on', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(UI_WORKFLOWS, 'first-wins.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['scouts'] ?? '', inputs: ['Scout three directions'] });

    await run.waitForStep('main.ok', 'needs-you');
    await ui.shot('winner');
    // all three worked at once (fanOut 3), by agent turns
    expect(maxConcurrentTurns(s.mock.records(), /copies\/\d\//)).toBe(3);
    // the losers were told to stop over ACP
    await expect.poll(() => s.mock.records().filter((r) => r.kind === 'cancelled').length, { timeout: 30_000 }).toBe(2);
    const copies = await run.copies('main.each');
    expect(copies.filter((c) => c.state === 'done')).toHaveLength(1);
    expect(copies.filter((c) => c.state !== 'done').every((c) => !/running|needs/.test(c.state))).toBe(true);

    await run.decide('main.ok', 'Approve');
    await run.waitForStatus(/done/i);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
