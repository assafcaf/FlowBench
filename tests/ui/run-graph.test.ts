/**
 * The run's graph as a person reads it: drag its bottom edge down to see more of the workflow (and
 * with the arrow keys), the height kept after a reload; a click on a block opens that block's panel
 * over the graph, read only, as on the editor's canvas; Escape closes it.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SELECTORS } from './support/app.js';
import { skipReason, useSuite, WORKFLOWS, unexpected } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('run-graph', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: { default: [{ say: 'Wrote the note.', write: 'outputs' }] },
});

const graph = `${SELECTORS.runGraph} .x-graph`;
const grip = `${SELECTORS.runGraph} .x-grip`;

describe.skipIf(skip !== undefined)('the run graph', () => {
  it('stretches taller by its edge and opens a block read only', async () => {
    const ui = await s.person(1440);
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note about the run graph'] });
    await run.waitForStep('main.ok', 'needs-you');
    const page = ui.page;
    const height = async () => Math.round((await page.locator(graph).boundingBox())?.height ?? 0);

    // Drag the edge 200 px down: the graph grows by as much.
    const before = await height();
    const g = await page.locator(grip).boundingBox();
    if (!g) throw new Error('The run graph has no bottom edge to drag.');
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 100, { steps: 4 });
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 200, { steps: 4 });
    await page.mouse.up();
    expect(Math.abs((await height()) - (before + 200))).toBeLessThanOrEqual(2);

    // The keyboard: the edge is a separator that reports the height; ↑ takes 32 px back.
    await page.locator(grip).focus();
    await page.keyboard.press('ArrowUp');
    expect(Math.abs((await height()) - (before + 168))).toBeLessThanOrEqual(2);
    expect(Number(await page.locator(grip).getAttribute('aria-valuenow'))).toBe(await height());

    // Kept after a reload; a double click gives back the usual height.
    const kept = await height();
    await page.reload();
    await page.locator(SELECTORS.runGraph).waitFor();
    expect(await height()).toBe(kept);
    await ui.shot('taller');

    // A click on a block opens its panel (the pointer at the block, as a person clicks: a locator's
    // click scrolls the page to the block first on its own), read only (no fields to type in); Escape closes it.
    const top = await page.locator(SELECTORS.runGraph).boundingBox();
    const nb = await page.locator(`${SELECTORS.runGraph} .react-flow__node[data-id="write"]`).boundingBox();
    if (!nb) throw new Error('The Write note block is not on the run graph.');
    await page.mouse.click(nb.x + nb.width / 2, nb.y + nb.height / 2);
    const panel = page.locator(`${SELECTORS.runGraph} .fb-rinsp`);
    await panel.waitFor();
    expect(await panel.locator('h2').innerText()).toBeTruthy();
    expect(await panel.locator('input, textarea').count()).toBe(0);
    // The page stays where it was under the pointer.
    expect((await page.locator(SELECTORS.runGraph).boundingBox())?.y).toBe(top?.y);
    await page.waitForFunction((sel) => document.querySelector(sel)?.getAnimations().length === 0, `${SELECTORS.runGraph} .fb-rinsp`);
    await ui.shot('block-panel');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });

    await page.locator(grip).dblclick();
    expect(Math.abs((await height()) - before)).toBeLessThanOrEqual(2);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
