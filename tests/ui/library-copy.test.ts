/**
 * A project's copy of a Library entity knows where it came from (ADR-0015 provenance, the tech
 * lead on authoring QA): saved to the Library it is "Up to date"; changed here it is "Copy of
 * Library v1 · changed here", with Publish and Take; taking the newest brings it back.
 */
import { describe, expect, it } from 'vitest';
import { newEntity, newProject } from './support/app.js';
import { skipReason, useSuite } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('library-copy', { repos: {}, mock: { default: [{ write: 'outputs', text: 'Done.\n' }] } });

describe.skipIf(skip !== undefined)('a Library copy and where it came from', () => {
  it('save → change here → "Copy of Library v1 · changed here" → take the newest', async () => {
    const ui = await s.person();
    const page = ui.page;
    const project = await newProject(ui, 'Shared reviewers');
    await newEntity(page, ui.base, project, 'agents', 'reviewer');
    const prompt = page.locator('textarea[aria-label="Role prompt"]');
    await prompt.fill('You review changes for correctness.');
    const standing = page.locator('[data-standing]');
    await expect.poll(() => standing.getAttribute('data-standing')).toBe('new');
    await standing.locator('button').filter({ hasText: /^Save to the Library$/ }).click();
    await expect.poll(() => standing.getAttribute('data-standing')).toBe('current');

    await prompt.fill('You review changes for correctness and for tests.');
    await expect.poll(() => standing.innerText(), { timeout: 15_000 }).toMatch(/Copy of Library v1 · changed here/);
    expect(await standing.locator('button').filter({ hasText: /^Publish to the Library as v2$/ }).count()).toBe(1);
    await ui.shot('changed-here');

    await standing.locator('button').filter({ hasText: /^Take Library's newest \(v1\)$/ }).click();
    await expect.poll(() => standing.getAttribute('data-standing')).toBe('current');
    expect(await prompt.inputValue()).toBe('You review changes for correctness.');
  });
});
