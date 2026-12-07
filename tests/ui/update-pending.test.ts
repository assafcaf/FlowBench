/**
 * QA P16-1, P16-3 (ADR-0055 amendment 2): while an update waits to be applied, FlowBench shows
 * everything but starts no new work, and says so where you would start it. The Gateway's /readyz
 * names the line (`pending`); here the page is given that answer, so what it does with it is what is
 * tested: the banner shows it, the Run dialog's Check stops with it and Start stays off, and once
 * nothing waits the dialog runs as before.
 */
import { join } from 'node:path';
import { UPDATE_PENDING } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { SELECTORS } from './support/app.js';
import { skipReason, useSuite, WORKFLOWS, unexpected } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('update-pending', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: { default: [{ say: 'Wrote the note.', write: 'outputs' }] },
});

describe.skipIf(skip !== undefined)('an update waiting to be applied', () => {
  it('shows the banner, stops Check with the line and keeps Start off; once applied, Run starts as before', async () => {
    const ui = await s.person();
    let waiting = true;
    await ui.page.route('**/__flowbench/gateway/readyz', async (route) => {
      if (!waiting) return route.continue();
      await route.fulfill({ json: { service: 'gateway', version: '0.1.0', ready: true, checks: [], pending: UPDATE_PENDING } });
    });
    await ui.page.reload();
    await ui.page.locator(SELECTORS.projectSwitcher).waitFor();
    await expect.poll(() => ui.page.locator('.fb-update').innerText()).toBe(UPDATE_PENDING);

    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    await ui.openWorkflow(project, 'main');
    await ui.page.locator(SELECTORS.headPrimary).click();
    await ui.page.locator(SELECTORS.launchDialog).waitFor();
    await ui.page.locator(`${SELECTORS.launchFolder}[data-folder="${s.repos['notes'] ?? ''}"] button[role=radio]`).click();
    const check = ui.page.locator(`${SELECTORS.launchDialog} .x-stage.is-failed`);
    await expect.poll(() => check.innerText()).toContain(UPDATE_PENDING);
    const go = ui.page.locator(SELECTORS.launchGo);
    expect(await go.isDisabled()).toBe(true);
    expect(await go.getAttribute('title')).toBe(UPDATE_PENDING);
    await ui.shot('waiting');

    // applied: the next read finds nothing waiting, and the same dialog runs
    waiting = false;
    await ui.page.reload();
    await ui.page.locator(SELECTORS.projectSwitcher).waitFor();
    expect(await ui.page.locator('.fb-update').count()).toBe(0);
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note'] });
    await run.waitForStep('main.write', 'done');
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
