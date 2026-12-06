/**
 * Renaming a project to a name another project uses (QA phase 6): the field keeps what was typed,
 * says why under it, and offers the free name; taking it renames the project.
 */
import { describe, expect, it } from 'vitest';
import { newProject } from './support/app.js';
import { skipReason, unexpected, useSuite } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('project-name', { repos: {} });

describe.skipIf(skip !== undefined)('a project name in use', () => {
  it('stays typed in the field, with why and a free name under it', async () => {
    const ui = await s.person();
    const page = ui.page;
    await newProject(ui, 'Alpha');
    const beta = await newProject(ui, 'Beta');
    await page.goto(`${ui.base}#/p/${beta}/settings`);
    const field = page.locator('form[aria-label="Project name"] input');
    await field.fill('alpha');
    await page.locator('form[aria-label="Project name"] button').filter({ hasText: /^Rename$/ }).click();
    const why = page.locator('#fb-projname-why');
    await expect.poll(() => why.innerText()).toMatch(/^Not renamed\. .*"alpha".*Use “alpha 2”$/s);
    expect(await field.inputValue()).toBe('alpha');
    expect(await field.getAttribute('aria-invalid')).toBe('true');
    await ui.shot('refused');

    await why.locator('button').filter({ hasText: 'Use “alpha 2”' }).click();
    await expect.poll(() => field.inputValue()).toBe('alpha 2');
    await expect.poll(() => why.count()).toBe(0);
    await page.goto(`${ui.base}#/projects`);
    await expect.poll(() => page.locator('.fb-pgrid .x-name').allInnerTexts()).toEqual(expect.arrayContaining(['Alpha', 'alpha 2']));
    expect(await page.locator('.fb-shared-name').count()).toBe(0);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
