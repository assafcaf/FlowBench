/**
 * Import workflow into this project (authoring QA 9), as a person does it: a project made from a
 * .json, then a second .json whose agent has the same name and another role imported into it. The
 * dialog asks which agent the imported blocks use (the one here unless you pick theirs); with "Add theirs" both stay in the Library, the
 * imported workflow opens, and Save version keeps it.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SELECTORS } from './support/app.js';
import { skipReason, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('import-into', { repos: {} });

describe.skipIf(skip !== undefined)('import a workflow into the open project', () => {
  it('asks on a real clash, adds theirs under a free name, and opens the imported workflow', async () => {
    const ui = await s.person();
    const page = ui.page;
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    const theirs: unknown = JSON.parse(readFileSync(join(WORKFLOWS, 'mini.json'), 'utf8'));
    const file = join(mkdtempSync(join(tmpdir(), 'fb-ui-into-')), 'other.json');
    writeFileSync(file, JSON.stringify(theirs).replace(/"system":"[^"]*"/, '"system":"Another role, same name."'));

    await page.goto(`${ui.base}#/p/${project}/workflow/main`);
    await page.locator(SELECTORS.projectSwitcher).click();
    await page.locator(SELECTORS.projectImportInto).setInputFiles(file);
    const dialog = page.locator('dialog[open]').filter({ hasText: 'Import other.json into this project' });
    await dialog.waitFor();
    const go = dialog.locator('button').filter({ hasText: /^Import$/ });
    // each clash starts on "Keep the one here" (QA phase 6), so Import is ready at once
    expect(await dialog.locator('label').filter({ hasText: 'Keep the one here' }).locator('input').isChecked()).toBe(true);
    expect(await go.isDisabled()).toBe(false);
    await dialog.locator('label').filter({ hasText: 'Add theirs as writer-2' }).click();
    await ui.shot('ask');
    await go.click();

    await page.waitForFunction(() => /\/workflow\/main-2$/.test(location.hash), undefined, { timeout: 15_000 });
    await expect.poll(() => page.locator('.fb-toast, [role=status]').allInnerTexts().then((t) => t.join(' '))).toMatch(/Imported other\.json into this project: 1 workflow, 1 Library entry added, 2 already here, 1 renamed\./);
    await page.goto(`${ui.base}#/p/${project}/library/agents`);
    await expect.poll(() => page.locator('main').innerText()).toMatch(/writer-2/);
    await ui.shot('imported');
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
