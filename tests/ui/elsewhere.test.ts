/**
 * FLOW-120, FLOW-121: a tab open before a change in another tab shows the change with no reload.
 * Tab B is open first; tab A makes a project, then saves a version with a new workflow in it. B
 * hears both on the browser's one live stream (the Registry's topic, ADR-0050 amendment 1): the
 * new project opens from a link followed at once (the link reads the list once when B has not
 * heard yet), it is in B's list, and the saved version's workflow is there.
 */
import { describe, expect, it } from 'vitest';
import { SELECTORS, newProject } from './support/app.js';
import { skipReason, unexpected, useSuite } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('elsewhere', { repos: {} });

describe.skipIf(skip !== undefined)('a change made in another tab', () => {
  it('reaches a tab opened before it, with no reload', async () => {
    const ui = await s.person();
    const first = await newProject(ui, 'Open first');
    const b = await ui.tab();
    await b.page.goto(`${ui.base}#/p/${first}`);
    await b.page.locator(SELECTORS.projectSwitcher).waitFor();
    // a mark on B's page: a reload would wipe it
    await b.page.evaluate(() => {
      (globalThis as { fbKept?: boolean }).fbKept = true;
    });

    // FLOW-121: a link to a project A just made opens in B at once, before B may have heard of it
    // (no visit to the list first: the link itself reads the list once), and it is in B's list
    const made = await newProject(ui, 'Made in A');
    await b.page.evaluate((id) => {
      location.hash = `#/p/${id}`;
    }, made);
    await expect.poll(() => b.page.locator(SELECTORS.projectSwitcher).innerText(), { timeout: 15_000 }).toContain('Made in A');
    expect(b.page.url()).toContain(`#/p/${made}`);
    await b.page.evaluate(() => {
      location.hash = '#/projects';
    });
    await expect.poll(() => b.page.locator('.fb-pgrid .x-name').allInnerTexts(), { timeout: 15_000 }).toContain('Made in A');

    // FLOW-120: A saves a version with a new workflow; B, on that project, shows it
    const editor = await ui.newWorkflow(made, 'Second');
    await editor.saveVersion();
    const wf = /\/workflow\/([^/?]+)/.exec(ui.page.url())?.[1];
    if (wf === undefined) throw new Error(`The new workflow opened ${ui.page.url()}, not a workflow.`);
    await expect
      .poll(
        async () => {
          await b.page.evaluate((h) => {
            if (location.hash !== h) location.hash = h;
          }, `#/p/${made}/workflow/${wf}`);
          return b.page.locator(`${SELECTORS.canvasBlock}[data-step="done"]`).count();
        },
        { timeout: 15_000 },
      )
      .toBe(1);
    await b.shot('elsewhere-shown');
    expect(await b.page.evaluate(() => (globalThis as { fbKept?: boolean }).fbKept)).toBe(true);
    expect(unexpected(b.errors)).toEqual([]);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
