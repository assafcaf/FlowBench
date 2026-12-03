/**
 * Review, as a person uses it after a run (docs/run-view-spec.md §Review): a run whose gate sent
 * the writer back twice ends; Review says it ran as written, notes the loop with its last feedback,
 * lists each step; Show opens that step in the run; Talk it through opens a conversation with the
 * Assistant's own agent, which gets the review and a record of the run and answers. Nothing of the
 * review reaches the run's own agent.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUN_LIMIT_MS } from './support/app.js';
import { STACK, skipReason, useSuite, WORKFLOWS, unexpected } from './support/suite.js';

const ANSWER = 'The gate sent the note back twice; its last feedback asked for the moon.';
const skip = skipReason({ real: false }) ?? (STACK === 'legacy' ? 'Review reads the engine log through the Gateway: the services stack only' : undefined);
const s = useSuite('review', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: {
    rules: [{ match: 'Look back at this run', turns: [{ say: ANSWER, usage: { inputTokens: 50, outputTokens: 20 } }] }],
    default: [{ write: 'outputs', text: 'A note.\n', usage: { inputTokens: 500, outputTokens: 100 } }],
  },
});

describe.skipIf(skip !== undefined)(`review a run on ${STACK}`, () => {
  it('a finished run: ran as written, the loop worth a look, the steps; Show; Talk it through', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note about the sky'] });
    const page = ui.page;
    const review = page.locator('.fb-phead .x-acts button').filter({ hasText: /^\s*Review\s*$/ });

    // no Review while the run goes on
    await run.waitForStep('main.ok', 'needs-you');
    expect(await review.count()).toBe(0);
    await run.decide('main.ok', 'Reject', 'Make it about the moon.');
    await run.waitForStep('main.ok', 'needs-you');
    await run.decide('main.ok', 'Reject', 'Shorter, and about the moon.');
    await run.waitForStep('main.ok', 'needs-you');
    await run.decide('main.ok', 'Approve');
    await run.waitForStatus(/done/i);

    await review.click();
    await page.waitForURL(/\/review$/);
    const look = page.locator('[data-review]');
    await look.waitFor({ timeout: RUN_LIMIT_MS });
    await page.locator('[data-checks="held"]').waitFor();
    expect(await page.locator('.fb-rvcard .x-verdict').innerText()).toMatch(/The platform ran it as written · 5 checks held/);
    const loop = page.locator('[data-note="loop"]');
    expect(await loop.innerText()).toMatch(/Approve note sent Write note back twice \(it allows 2\)/);
    expect(await loop.innerText()).toMatch(/Last feedback: Shorter, and about the moon\./);
    const write = page.locator('.fb-rvsteps tr[data-step="write"]');
    expect((await write.innerText()).replace(/\s+/g, ' ')).toMatch(/Write note .*3 times/);
    await ui.shot('review');

    // Show opens the step in the run
    await loop.locator('.x-show').first().click();
    await page.waitForURL((u) => !u.hash.endsWith('/review'));
    await page.locator('.fb-rtree .x-step[data-key="main.write"] > .x-row[aria-current="true"]').waitFor();

    // Talk it through: the Assistant's own agent gets the review and answers
    await review.click();
    await page.locator('[data-review]').waitFor();
    await page.locator('.fb-rvtalk button').filter({ hasText: 'Talk it through' }).click();
    const talk = page.locator('[data-review-talk]');
    await talk.getByText(ANSWER).waitFor({ timeout: RUN_LIMIT_MS });
    await ui.shot('talk');

    const prompts = s.mock.prompts().map((p) => p.prompt);
    const reviewing = prompts.filter((p) => p.includes('Look back at this run'));
    expect(reviewing).toHaveLength(1);
    expect(reviewing[0]).toContain('Ran as defined');
    expect(reviewing[0]).toContain('Record of a run of Mini');
    expect(reviewing[0]).toContain('Change nothing');
    // the run's own agent never saw any of it
    expect(prompts.filter((p) => !p.includes('Look back at this run')).some((p) => p.includes('Ran as defined'))).toBe(false);
    // a page opened again finds the same talk
    await page.reload();
    await page.locator('[data-review-talk]').getByText(ANSWER).waitFor({ timeout: RUN_LIMIT_MS });
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
