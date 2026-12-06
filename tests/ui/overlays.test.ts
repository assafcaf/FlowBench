/**
 * ADR-0053: menus, popovers and dialogs open in the browser's top layer, so none opens under a
 * panel and each stays clickable when another overlay is open. On a workflow's canvas with the
 * Problems drawer and the inspector open (the two panels that covered menus before): the ⋯ menu
 * and its Keys card open over the drawer (authoring bug 14), the right-click menu opens over the
 * drawer and over the inspector, the quick-add opens over the drawer from the context menu, a
 * sidebar menu opens while the canvas menu is open, Find opens over the inbox, and Escape closes
 * only the topmost.
 *
 * "On top" is read the way a person meets it: at points spread over the overlay, the element the
 * browser hits is the overlay's own; and the overlay is clicked like a person clicks it
 * (Playwright refuses a click that something else would take).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Locator, Page } from './support/pw.js';
import { SELECTORS, type App } from './support/app.js';
import { skipReason, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('overlays', { repos: {} });

type Rect = { x: number; y: number; width: number; height: number };
const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function rect(l: Locator): Promise<Rect> {
  const r = await l.boundingBox();
  if (!r) throw new Error('The element is not on the screen.');
  return r;
}

/** True when the overlay is in the top layer and the browser hits it at nine points over it. */
async function onTop(l: Locator): Promise<{ topLayer: boolean; covered: string[] }> {
  return l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const covered: string[] = [];
    for (const fx of [0.1, 0.5, 0.9])
      for (const fy of [0.1, 0.5, 0.9]) {
        const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
        if (!hit || !el.contains(hit)) covered.push(hit ? `${hit.tagName.toLowerCase()}.${hit.className}` : 'nothing');
      }
    return { topLayer: el.matches(':popover-open, dialog:modal'), covered };
  }, null);
}

async function expectOnTop(l: Locator): Promise<void> {
  await l.waitFor();
  expect(await onTop(l)).toEqual({ topLayer: true, covered: [] });
}

const drawer = (p: Page): Locator => p.locator('.fb-drawer');

/** One person on one project with a new workflow open: a second import would be refused while the draft is open. */
let person: { ui: App; project: string } | undefined;
async function me(): Promise<{ ui: App; project: string }> {
  if (person) return person;
  const ui = await s.person();
  const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
  await ui.newWorkflow(project, 'Layers');
  person = { ui, project };
  return person;
}

describe.skipIf(skip !== undefined)('overlays in the top layer', () => {
  it('menus, cards and dialogs open above the Problems drawer and the inspector, and stay clickable', async () => {
    const { ui } = await me();
    const p = ui.page;
    await p.locator(SELECTORS.canvasProblems).click();
    await drawer(p).waitFor();

    // the ⋯ menu opens above its button, where the drawer is: over it, not under it (bug 14)
    await p.locator('.fb-ctools button[aria-label="More"]').click();
    const menu = p.locator('[role="menu"][aria-label="Canvas"]');
    await expectOnTop(menu);
    expect(overlap(await rect(menu), await rect(drawer(p)))).toBe(true);
    await ui.shot('menu-over-drawer');
    await menu.locator('[role="menuitem"]').filter({ hasText: 'Keys' }).click();
    const keys = p.locator('[role="dialog"][aria-label="Canvas keys"]');
    await expectOnTop(keys);
    expect(overlap(await rect(keys), await rect(drawer(p)))).toBe(true);
    await ui.shot('keys-over-drawer');
    await p.keyboard.press('Escape');
    await keys.waitFor({ state: 'detached' });

    // right-click on the canvas just above the drawer: the menu opens down over it
    const d = await rect(drawer(p));
    await p.mouse.click(d.x + d.width / 2, d.y - 12, { button: 'right' });
    const ctx = p.locator('[role="menu"][aria-label="Canvas actions"]');
    await expectOnTop(ctx);
    expect(overlap(await rect(ctx), d)).toBe(true);
    // a menu item opens a dialog: the quick-add, over the drawer too
    await ctx.locator('[role="menuitem"]').filter({ hasText: 'Add a block here' }).click();
    const quick = p.locator('dialog.fb-qa');
    await expectOnTop(quick);
    await ui.shot('quick-add-over-drawer');
    await p.keyboard.press('Escape');
    await quick.waitFor({ state: 'detached' });

    // the inspector: a right-click beside it opens a menu over it
    await p.locator(`${SELECTORS.canvasBlock}[data-step="done"]`).click();
    const ins = p.locator(SELECTORS.inspector);
    await ins.waitFor();
    const i = await rect(ins);
    const pane = p.locator('.react-flow__pane');
    const pr = await rect(pane);
    await p.mouse.click(i.x - 24, pr.y + 80, { button: 'right' });
    await expectOnTop(ctx);
    expect(overlap(await rect(ctx), i)).toBe(true);
    await ui.shot('menu-over-inspector');
    await ctx.locator('[role="menuitem"]').filter({ hasText: 'Fit the workflow in view' }).click();
    await ctx.waitFor({ state: 'detached' });
  });

  it('a second overlay opened while one is open is on top and takes clicks; Escape closes only the topmost', async () => {
    const { ui } = await me();
    const p = ui.page;

    // the canvas menu is open; the sidebar's Preferences opens over the page and takes the click
    await p.locator('.fb-ctools button[aria-label="More"]').click();
    await p.locator('[role="menu"][aria-label="Canvas"]').waitFor();
    await p.locator('.fb-smenu > button').click();
    const prefs = p.locator('[role="menu"][aria-label="Preferences"]');
    await expectOnTop(prefs);
    await prefs.locator('[role="menuitemradio"]').filter({ hasText: 'Dark' }).click();
    expect(await p.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark');
    await p.keyboard.press('Escape');
    await prefs.waitFor({ state: 'detached' });

    // the inbox flyout is open; Find (a dialog) opens over it; Escape closes Find, then the inbox
    await p.locator('.fb-inboxrow > button').click();
    const inbox = p.locator('[role="dialog"][aria-label="Inbox"]');
    await expectOnTop(inbox);
    await p.keyboard.press('Control+k');
    const find = p.locator('dialog.fb-find');
    await expectOnTop(find);
    expect(overlap(await rect(find), await rect(inbox))).toBe(true);
    await ui.shot('find-over-inbox');
    await p.keyboard.press('Escape');
    await find.waitFor({ state: 'detached' });
    expect(await inbox.isVisible()).toBe(true);
    await p.keyboard.press('Escape');
    await inbox.waitFor({ state: 'detached' });
    await ui.shot('after');
    expect(unexpected(ui.errors)).toEqual([]);
  });

  it('on a phone-width window a menu stays inside the window and on top; a rail tooltip shows beside its icon', async () => {
    const ui = await s.person(390);
    const p = ui.page;
    await p.locator(SELECTORS.projectSwitcher).click();
    const menu = p.locator('[role="menu"][aria-label="Projects"]');
    await expectOnTop(menu);
    const r = await rect(menu);
    expect(r.x >= 0 && r.x + r.width <= 390).toBe(true);
    await ui.shot('phone-projects');
    await p.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    // the sidebar is the icon rail here: hovering an icon names it in a tooltip beside it
    const inbox = p.locator('.fb-inboxrow > button');
    await inbox.hover();
    const tip = p.locator('[role="tooltip"]');
    await tip.waitFor();
    expect(await tip.evaluate((el) => el.matches(':popover-open'), null)).toBe(true);
    const [t, b] = [await rect(tip), await rect(inbox)];
    expect(t.x).toBeGreaterThanOrEqual(b.x + b.width);
    expect(Math.abs(t.y + t.height / 2 - (b.y + b.height / 2))).toBeLessThan(2);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
