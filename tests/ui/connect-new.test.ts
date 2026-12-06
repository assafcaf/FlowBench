/**
 * "Connect to… › New block…" (authoring #21): from a port's Connect to…, the list of blocks ends
 * with New block…, which opens the quick-add for a block that arrives wired to that port.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SELECTORS } from './support/app.js';
import { skipReason, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('connect-new', { repos: {} });

describe.skipIf(skip !== undefined)('connect to a new block', () => {
  it('Connect to… › New block… adds a block wired to that output', async () => {
    const ui = await s.person();
    const page = ui.page;
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    const ed = await ui.newWorkflow(project, 'Fresh');
    expect(await ed.blocks()).toEqual(['start', 'done']);

    await page.locator(`${SELECTORS.canvasBlock}[data-step="start"]`).click();
    await page.locator(`${SELECTORS.inspector} button[aria-label="request: actions"]`).last().click();
    await page.locator('[role=menuitem]').filter({ hasText: /^Connect to/ }).click();
    await page.locator('button').filter({ hasText: /^\s*New block…$/ }).click();
    await page.locator('text=/^After "Start"/').waitFor();
    await page.keyboard.type('writer');
    await page.keyboard.press('Enter');

    await expect.poll(() => ed.blocks()).toHaveLength(3);
    const added = (await ed.blocks()).find((id) => id !== 'start' && id !== 'done') ?? '';
    await page.locator(`${SELECTORS.canvasBlock}[data-step="${added}"]`).click();
    await expect.poll(() => page.locator(`${SELECTORS.inspector} [aria-label="Connections into request"]`).innerText()).toMatch(/Start/);
    await ui.shot('wired');
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
