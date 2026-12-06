/**
 * A person new to FlowBench builds a fan-out workflow from nothing, only on screen, and runs it:
 * New project → two Library agents and an artifact type with items → on the canvas: planner,
 * then a Gate (its input typed by typing the planner's output), then a new sub-workflow put on
 * the wire into Done (it arrives wired) → that wire made a dispatch, once per item, 2 at once →
 * inside, the workflow renamed from its title and a builder put on its wire → Save version →
 * Run → approve → every item built → Done. The stress test of 2026-12-06 found each of these
 * steps broken or out of reach; this keeps them working.
 */
import { describe, expect, it } from 'vitest';
import { Editor, SELECTORS, type App } from './support/app.js';
import { skipReason, unexpected, useSuite } from './support/suite.js';
import type { Page } from './support/pw.js';

const skip = skipReason({ real: false });
const ITEMS = ['Add the refund endpoint', 'Add refund tests', 'Document refunds'];
const s = useSuite('authoring', {
  repos: { svc: { 'README.md': '# Payments\n' } },
  mock: {
    rules: [{ match: 'Writes:\\n- [a-z_]+ \\(tasks', times: 1, turns: [{ write: 'outputs', text: `# Tasks\n\n${ITEMS.map((i) => `- ${i}`).join('\n')}\n`, usage: { inputTokens: 300, outputTokens: 60 } }] }],
    default: [{ write: 'outputs', text: 'Done.\n', usage: { inputTokens: 100, outputTokens: 20 } }],
  },
});

/** Projects › New project: answers the new project's id. */
async function newProject(ui: App, name: string): Promise<string> {
  const page = ui.page;
  await page.goto(`${ui.base}#/projects`);
  await page.locator('input[placeholder="New project name"]').fill(name);
  await page.locator('button').filter({ hasText: /New project/ }).first().click();
  await page.waitForFunction(() => /#\/p\/[^/]+$/.test(location.hash), undefined, { timeout: 15_000 });
  const id = /#\/p\/([^/]+)/.exec(page.url())?.[1];
  if (id === undefined) throw new Error(`New project opened ${page.url()}, not a project.`);
  return id;
}

/** Library › <tab> › New … › its name › Create; answers once the entity's page is open. */
async function newEntity(page: Page, base: string, project: string, tab: string, name: string): Promise<void> {
  await page.goto(`${base}#/p/${project}/library/${tab}`);
  await page.locator('main button').filter({ hasText: /^\s*(\+\s*)?New / }).first().click();
  await page.locator('input[placeholder$="name"]').first().fill(name);
  await page.locator('button').filter({ hasText: /^Create$/ }).click();
  await page.locator('input[aria-label="Name"]').waitFor();
}

/** Types the output `port` of the selected block from its ⋯ menu › Pick a type…. */
async function typeOutput(page: Page, port: string, artifact: string): Promise<void> {
  // its outputs come after its inputs, which may carry the same name
  const menus = page.locator(`${SELECTORS.inspector} button[aria-label="${port}: actions"]`);
  await menus.nth((await menus.count()) - 1).click();
  await page.locator('[role=menuitem]').filter({ hasText: /Pick a type/ }).click();
  await page.keyboard.type(artifact);
  await page.keyboard.press('Enter');
}

const blocksOf = (ed: Editor) => ed.blocks();

describe.skipIf(skip !== undefined)('a new person builds a fan-out workflow on screen', () => {
  it('new project → Library → canvas → sub-workflow on a wire → dispatch per item → save → run → done', async () => {
    const ui = await s.person();
    const page = ui.page;
    const project = await newProject(ui, 'Payments');

    await newEntity(page, ui.base, project, 'agents', 'planner');
    await page.locator('textarea[aria-label="Role prompt"]').fill('You are a tech lead. Split the work into small items.');
    await newEntity(page, ui.base, project, 'agents', 'builder');
    await page.locator('textarea[aria-label="Role prompt"]').fill('You are a senior engineer. Build one item, with tests.');
    await newEntity(page, ui.base, project, 'artifacts', 'tasks');
    await page.locator('textarea[aria-label="Description"]').fill('The work, one list line per item.');

    await ui.openWorkflow(project, 'main');
    const ed = new Editor(ui);
    await ed.insertOnWire('Start', 'Done', 'planner');
    await ed.writeTask('planner', 'List the work as tasks, one per line.');
    await ed.insertOnWire('Planner', 'Done', 'Gate');
    // typing the planner's output carries on to the Gate it alone feeds
    await page.locator('.fb-block[data-step="planner"]').click();
    await typeOutput(page, 'request', 'tasks');
    // the Gate is named after what it decides on, now that it takes tasks (ADR-0052)
    await expect.poll(() => page.locator('.fb-block[data-step="approve"] .x-name').innerText()).toBe('Approve tasks');
    await page.locator('.fb-block[data-step="approve"]').click();
    await expect.poll(() => page.locator(SELECTORS.inspector).innerText()).toMatch(/request\s*tasks/);

    // a new sub-workflow on the wire into Done takes what it carries: it arrives wired
    await ed.insertOnWire('Approve tasks', 'Done', 'Sub-workflow');
    await page.keyboard.type('Build each item');
    await page.keyboard.press('Enter');
    await page.locator('.fb-block[data-step="build-each-item"]').waitFor();
    // the new sub-workflow has no step yet (F31): a to-do, not an error, while it is a draft
    await expect.poll(() => ed.problems()).toBe('No errors');

    // its incoming wire: a dispatch, once per item of what the Gate approves, 2 at once
    await page.locator(`${SELECTORS.inspector} button[aria-label="From Approve tasks approve: open the connection"]`).click();
    await page.locator(`${SELECTORS.inspector} button`).filter({ hasText: /^\s*Hand-off\s*$/ }).click();
    await page.locator('[role=menuitem]').filter({ hasText: /^\s*Dispatch/ }).click();
    await page.locator(`${SELECTORS.inspector} [role=radiogroup][aria-label="Items"] [role=radio]`).filter({ hasText: 'approve' }).click();
    await page.locator(`${SELECTORS.inspector} [aria-label="Runs at once"] button[aria-label="More"]`).click();
    await expect.poll(() => ed.problems()).toBe('No errors');
    await ui.shot('main-built');

    // inside: renamed from its title (the block that runs it follows), a builder on its wire
    await ui.openWorkflow(project, 'build-each-item');
    await page.locator(SELECTORS.workflowTitle).click();
    await page.locator(`${SELECTORS.inspector} input`).first().fill('Build one item');
    await expect.poll(() => page.locator('.fb-ph h1').innerText()).toContain('Build one item');
    await ed.insertOnWire('Start', 'Done', 'builder');
    expect(await blocksOf(ed)).toEqual(['start', 'builder', 'done']);
    await ed.writeTask('builder', 'Build the item you are given, with its tests.');
    await ui.openWorkflow(project, 'main');
    expect(await page.locator('.fb-block[data-step="build-each-item"]').innerText()).toContain('Build one item');
    await expect.poll(() => ed.problems()).toBe('No errors');
    await ed.saveVersion();

    const run = await ui.startRun({ repo: s.repos['svc'] ?? '', inputs: ['Add refunds to the payments API'] });
    await run.decide('main.approve', 'Approve');
    await run.waitForStatus(/done/i);
    const copies = await run.copies('main.build-each-item');
    expect(copies.map((c) => c.state)).toEqual(['done', 'done', 'done']);
    // each copy is labelled by its item (after its number)
    expect(copies.map((c) => c.label.replace(/^\d+\s+/, '')).sort()).toEqual([...ITEMS].sort());
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
