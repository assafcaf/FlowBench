/**
 * A project name another project uses, in the one name field that makes and renames projects
 * (QA phase 6, P8-3): the field keeps what was typed, says why under it, offers the free name, and
 * its button stays off until the name changes; taking the free name does it.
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

  it('making one: the field keeps the taken name with why under it, and New project waits for another name', async () => {
    const ui = await s.person();
    const page = ui.page;
    await newProject(ui, 'Gamma');
    await page.goto(`${ui.base}#/projects`);
    const field = page.locator('form[aria-label="New project name"] input');
    const make = page.locator('form[aria-label="New project name"] button').filter({ hasText: /New project/ });
    await field.fill('gamma');
    await make.click();
    const why = page.locator('#fb-newproj-why');
    await expect.poll(() => why.innerText()).toMatch(/^The project was not made\. .*"gamma".*Use “gamma 2”$/s);
    expect(await field.inputValue()).toBe('gamma');
    expect(await make.isDisabled()).toBe(true);
    await ui.shot('create-refused');

    await field.fill('gamma two');
    expect(await why.count()).toBe(0);
    expect(await make.isDisabled()).toBe(false);
    await field.fill('gamma');
    await page.locator('form[aria-label="New project name"] input').press('Enter');
    await expect.poll(() => why.innerText()).toContain('Use “gamma 2”');
    await why.locator('button').filter({ hasText: 'Use “gamma 2”' }).click();
    await page.waitForFunction(() => /#\/p\/[^/]+$/.test(location.hash), undefined, { timeout: 15_000 });
    await page.goto(`${ui.base}#/projects`);
    await expect.poll(() => page.locator('.fb-pgrid .x-name').allInnerTexts()).toEqual(expect.arrayContaining(['Gamma', 'gamma 2']));
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
