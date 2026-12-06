/**
 * The app as a person uses it: page objects over the web UI. Every action is a click or a key a
 * person could make; every reading is what the screen shows. Nothing here calls the app's HTTP API.
 *
 * The selectors this file relies on are the contract with the web app; SELECTORS lists them so the
 * web side can keep them stable (and test that they exist).
 */
import { join } from 'node:path';
import type { Browser, Context, Locator, Page } from './pw.js';

/** Every hook this suite selects on, by what it is. */
export const SELECTORS = {
  projectSwitcher: '.fb-psw .x-cur',
  projectImport: '.fb-psw input[data-import="new"]',
  projectImportInto: '.fb-psw input[data-import="into"]',
  headPrimary: '.fb-head .x-acts .fb-btn.is-primary',
  canvasBlock: '.fb-block[data-step]',
  launchDialog: '.fb-launch',
  launchFolder: '.fb-launch .x-fwrap[data-folder]',
  launchInput: '.fb-launch textarea',
  launchGo: '.fb-launch footer .fb-btn.is-primary',
  runStatus: '.fb-rmeta .fb-badge',
  runMeta: '.fb-rmeta',
  runStep: '.fb-rtree .x-step[data-key]',
  copyLanes: '.fb-rband [data-copy-lanes]',
  stepRow: '.x-row',
  needsCard: '.fb-needs',
  needsAnswer: '.fb-needs .x-ans',
  needsNote: '.fb-needs .x-note',
  runSummary: '.fb-rband .x-sum',
  runGraph: '[data-run-graph]',
  stepPanel: '.fb-rstat',
  wirePlus: '.react-flow .fb-wplus',
  quickAddHead: 'text=/^Between /',
  canvasFit: 'button[aria-label="Fit the workflow in view"]',
  canvasProblems: '.fb-probs',
  workflowTitle: '.fb-ph h1 .x-tbtn',
  inspector: '.fb-inspector',
} as const;

/** How long a run may take to reach a state the test waits for (mock agents answer at once). */
export const RUN_LIMIT_MS = Number(process.env['FB_UI_RUN_LIMIT_MS'] ?? 120_000);

/** One person in one browser profile (their own local storage), on one stack. */
export class App {
  readonly errors: string[] = [];
  /** Every request this tab made (its page and its dedicated workers), as `METHOD path`. */
  readonly requests: string[] = [];

  private constructor(
    readonly page: Page,
    private readonly ctx: Context,
    readonly base: string,
    private readonly shots: string,
  ) {
    page.on('pageerror', (e) => this.errors.push(String(e)));
    page.on('request', (r) => this.requests.push(`${r.method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`));
    page.on('console', (m) => {
      // a failed request is named with its address below; the console's copy has none
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) this.errors.push(m.text());
    });
    page.on('response', (r) => {
      if (r.status() < 400) return;
      const what = `${r.request().method()} ${r.url().replace(base, '/')} → ${String(r.status())}`;
      // the answer's own words say why; a body that can't be read still leaves the status
      void r.text().then(
        (t) => this.errors.push(`${what}: ${t.slice(0, 300)}`),
        () => this.errors.push(what),
      );
    });
  }

  static async open(browser: Browser, base: string, shots: string, width = 1440, script?: string): Promise<App> {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
    if (script !== undefined) await ctx.addInitScript(script);
    const app = new App(await ctx.newPage(), ctx, base, shots);
    await app.page.goto(base);
    await app.page.locator(SELECTORS.projectSwitcher).waitFor();
    return app;
  }

  /** Another tab of this person's browser (the same profile, so the same connections to the app). */
  async tab(): Promise<App> {
    return new App(await this.ctx.newPage(), this.ctx, this.base, this.shots);
  }

  /** Every request any tab of this browser profile makes, as it is made (a SharedWorker's are not seen). */
  onRequest(f: (url: string, method: string) => void): void {
    this.ctx.on('request', (r) => {
      f(r.url(), r.method());
    });
  }

  async close(): Promise<void> {
    await this.ctx.close();
  }

  async shot(name: string): Promise<void> {
    await this.page.screenshot({ path: join(this.shots, `${name}.png`) });
  }

  /** File › Open a FlowBench .json as a new project; answers the new project's id (from the URL it opens). */
  async importWorkflow(file: string): Promise<string> {
    const before = this.page.url();
    await this.page.locator(SELECTORS.projectSwitcher).click();
    await this.page.locator(SELECTORS.projectImport).setInputFiles(file);
    await this.page.waitForFunction((b) => location.href !== b && /#\/p\/[^/]+/.test(location.hash), before, { timeout: 15_000 });
    const m = /#\/p\/([^/]+)/.exec(this.page.url());
    const id = m?.[1];
    if (id === undefined) throw new Error(`Importing ${file} opened no project (${this.page.url()}).`);
    return id;
  }

  async openWorkflow(project: string, workflow: string): Promise<void> {
    await this.page.goto(`${this.base}#/p/${project}/workflow/${workflow}`);
    await this.page.locator(SELECTORS.canvasBlock).first().waitFor();
  }

  /** Home › New workflow: a draft holding a Trigger and an End, opened on the canvas. */
  async newWorkflow(project: string, name: string): Promise<Editor> {
    await this.page.goto(`${this.base}#/p/${project}`);
    await this.page.locator('button, a').filter({ hasText: /^\s*New workflow\s*$/ }).first().click();
    await this.page.locator('input[placeholder="Workflow name"]').fill(name);
    await this.page.locator('button').filter({ hasText: /^Add$/ }).first().click();
    await this.page.locator(`${SELECTORS.canvasBlock}[data-step="done"]`).waitFor();
    return new Editor(this);
  }

  /** On an open workflow: Run › pick the repository › fill the trigger's inputs › Run (ADR-0048: nothing is written to the repository). */
  async startRun(o: { repo: string; inputs?: readonly string[] }): Promise<RunPage> {
    const run = this.page.locator(SELECTORS.headPrimary);
    await run.waitFor();
    if ((await run.innerText()).trim() !== 'Run') throw new Error(`The workflow's primary action is "${await run.innerText()}", not Run.`);
    await run.click();
    const dlg = this.page.locator(SELECTORS.launchDialog);
    await dlg.waitFor();
    await this.page.locator(`${SELECTORS.launchFolder}[data-folder="${o.repo}"] button[role=radio]`).click();
    const inputs = this.page.locator(SELECTORS.launchInput);
    const texts = o.inputs ?? [];
    for (let i = 0; i < texts.length; i++) await inputs.nth(i).fill(texts[i] ?? '');
    const go = this.page.locator(SELECTORS.launchGo);
    await this.page.waitForFunction((sel) => {
      const b = document.querySelector(sel);
      return b instanceof HTMLButtonElement && !b.disabled && /run/i.test(b.textContent);
    }, SELECTORS.launchGo, { timeout: 60_000 });
    // the plan is for the repository picked: it must still be the one this person picked
    const picked = await this.page.locator(`${SELECTORS.launchFolder}:has(button[aria-checked="true"])`).getAttribute('data-folder');
    if (picked !== o.repo) throw new Error(`The Run dialog has ${picked ?? 'no repository'} picked, not the one picked by the person (${o.repo}).`);
    await go.click();
    // a hash route: no navigation event, so wait on location itself
    try {
      await this.page.waitForFunction(() => /#\/p\/[^/]+\/runs\/[^/?]+/.test(location.hash), undefined, { timeout: 90_000, polling: 250 });
    } catch (e) {
      await this.shot('failed-start');
      const said = (await dlg.count()) > 0 ? await dlg.innerText() : '(the dialog closed)';
      throw new Error(`The run did not open its page. The Run dialog says:\n${said}`, { cause: e });
    }
    const m = /#\/p\/([^/]+)\/runs\/([^/?]+)/.exec(this.page.url());
    const project = m?.[1];
    const id = m?.[2];
    if (project === undefined || id === undefined) throw new Error(`Starting the run opened ${this.page.url()}, not a run page.`);
    const page = new RunPage(this, project, id, o.repo);
    try {
      await this.page.locator(SELECTORS.runStatus).waitFor({ timeout: 30_000 });
    } catch (e) {
      await this.shot('failed-run-page');
      const body = (await this.page.locator('body').innerText()).slice(0, 1500);
      throw new Error(`The run page ${this.page.url()} shows no run status. It says:\n${body}\nPage errors:\n${this.errors.join("\n")}`, { cause: e });
    }
    return page;
  }
}

/** The workflow canvas, edited the way a person does: the + on a wire, the quick-add list, Save version. */
export class Editor {
  constructor(readonly app: App) {}

  private get page(): Page {
    return this.app.page;
  }

  /** The canvas's blocks: their step ids. */
  async blocks(): Promise<string[]> {
    return this.page.locator(SELECTORS.canvasBlock).evaluateAll((els) => els.map((e) => e.getAttribute('data-step') ?? ''));
  }

  /** Puts a block on the wire between the blocks named `from` and `to`: its + › type `pick` › Enter (the first match). */
  async insertOnWire(from: string, to: string, pick: string): Promise<void> {
    await this.page.locator(SELECTORS.canvasFit).click();
    const pluses = this.page.locator(SELECTORS.wirePlus);
    const n = await pluses.count();
    const heads: string[] = [];
    for (let i = 0; i < n; i++) {
      await pluses.nth(i).click();
      const head = (await this.page.locator(SELECTORS.quickAddHead).first().innerText()).trim();
      heads.push(head);
      if (head === `Between "${from}" and "${to}"`) {
        await this.page.keyboard.type(pick);
        await this.page.keyboard.press('Enter');
        return;
      }
      await this.page.keyboard.press('Escape');
    }
    throw new Error(`No wire from "${from}" to "${to}" on the canvas; its wires: ${heads.join('; ')}.`);
  }

  /** Selects block `step` and writes its task in the inspector (an agent step needs one, F32). */
  async writeTask(step: string, text: string): Promise<void> {
    await this.page.locator(`${SELECTORS.canvasBlock}[data-step="${step}"]`).click();
    await this.page.locator(`${SELECTORS.inspector} textarea[aria-label="Task"]`).fill(text);
  }

  /** The canvas's problems pill ("No errors", "2 errors"…). */
  async problems(): Promise<string> {
    return (await this.page.locator(SELECTORS.canvasProblems).innerText()).trim();
  }

  /** Save version, then wait until the header offers Run (the workflow is view-only again). */
  async saveVersion(): Promise<void> {
    await this.page.locator('.fb-head button').filter({ hasText: /^Save version$/ }).click();
    await this.page.waitForFunction((sel) => document.querySelector(sel)?.textContent.trim() === 'Run', SELECTORS.headPrimary, { timeout: 15_000 });
  }
}

/** The states a step row shows (its class `is-<state>`). */
export type StepState = 'done' | 'needs-you' | 'idle' | 'running' | 'failed' | 'halted' | 'stopped' | 'waiting' | 'skipped';

/** One run's page. */
export class RunPage {
  constructor(
    readonly app: App,
    readonly project: string,
    readonly id: string,
    /** The repository it was started on. */
    readonly repo: string,
  ) {}

  private get page(): Page {
    return this.app.page;
  }

  async open(): Promise<void> {
    await this.page.goto(`${this.app.base}#/p/${this.project}/runs/${this.id}`);
    await this.page.locator(SELECTORS.runStatus).waitFor();
  }

  /** The run's badge: "Needs you", "Running", "Done"… */
  async status(): Promise<string> {
    return (await this.page.locator(SELECTORS.runStatus).innerText()).trim();
  }

  /** The run's header line (counter, repo, branch, version, times, tokens). */
  async meta(): Promise<string> {
    return (await this.page.locator(SELECTORS.runMeta).innerText()).replace(/\s+/g, ' ').trim();
  }

  /** Waits until the run's badge matches `re`. */
  async waitForStatus(re: RegExp, timeout = RUN_LIMIT_MS): Promise<void> {
    await this.waitFor(`the run's status to match ${String(re)}`, (a) => {
      const t = document.querySelector(a.sel)?.textContent ?? '';
      return new RegExp(a.src, a.flags).test(t);
    }, { sel: SELECTORS.runStatus, src: re.source, flags: re.flags }, timeout);
  }

  /** Presses the run's own action `label` (Stop, Resume, Retry…): a header button, or an item of its ⋯ menu. */
  async action(label: string): Promise<void> {
    const head = this.page.locator('.fb-phead .x-acts button').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
    if ((await head.count()) > 0) {
      await head.first().click();
    } else {
      await this.page.locator('.fb-phead .x-acts [aria-haspopup="menu"]').first().click();
      const item = this.page.locator('[role="menuitem"]').filter({ hasText: label });
      if ((await item.count()) === 0) {
        const offered = [...(await this.page.locator('.fb-phead .x-acts button').allInnerTexts()), ...(await this.page.locator('[role="menuitem"]').allInnerTexts())];
        throw new Error(`The run offers no "${label}"; it offers: ${offered.map((t) => t.trim()).join(', ')}.`);
      }
      await item.first().click();
    }
    // an action may ask to confirm
    const confirm = this.page.locator('[role="dialog"] .fb-btn.is-primary, [role="alertdialog"] .fb-btn.is-primary');
    if ((await confirm.count()) > 0) await confirm.first().click();
  }

  /** Each step row of the tree: its key (`workflow.step`, with a copy suffix inside copies) and state. */
  async steps(): Promise<{ key: string; state: string; name: string }[]> {
    return this.page.locator(SELECTORS.runStep).evaluateAll((els) =>
      els.map((e) => ({
        key: e.getAttribute('data-key') ?? '',
        state: [...e.classList].find((c) => c.startsWith('is-') && c !== 'is-wf')?.slice(3) ?? '',
        name: e.querySelector(':scope > .x-row .x-n, :scope > .x-wfrow > .x-row .x-n')?.textContent ?? '',
      })),
    );
  }

  /** Waits until the step row `key` shows `state`. */
  async waitForStep(key: string, state: StepState, timeout = RUN_LIMIT_MS): Promise<void> {
    await this.waitFor(`step ${key} to be ${state}`, (a) => {
      const el = document.querySelector(`${a.sel}[data-key="${a.key}"]`);
      return el?.classList.contains(`is-${a.state}`) ?? false;
    }, { sel: SELECTORS.runStep, key, state }, timeout);
  }

  /** Opens a step (its row in the tree). */
  async select(key: string): Promise<void> {
    await this.page.locator(`${SELECTORS.runStep}[data-key="${key}"] > ${SELECTORS.stepRow}, ${SELECTORS.runStep}[data-key="${key}"] > .x-wfrow > ${SELECTORS.stepRow}`).first().click();
  }

  /** The card that needs the person in `key` (a gate, an agent's question, a halt), once it shows. */
  async card(key: string): Promise<Locator> {
    await this.waitFor(`step ${key} to need the person`, (a) => {
      const el = document.querySelector(`${a.sel}[data-key="${a.key}"]`);
      return el !== null && (el.classList.contains('is-needs-you') || el.querySelector('.is-needs') !== null);
    }, { sel: SELECTORS.runStep, key }, RUN_LIMIT_MS);
    await this.select(key);
    const card = this.page.locator(SELECTORS.needsCard).first();
    await card.waitFor();
    return card;
  }

  /** Answers the card of `key` with the button labelled `label` (Approve, Reject, a choice), after an optional note. */
  async decide(key: string, label: string, note?: string): Promise<void> {
    const card = await this.card(key);
    const id = await card.getAttribute('id');
    if (note !== undefined) {
      await card.locator('.x-note').click();
      await card.locator('textarea').fill(note);
    }
    await card.locator('.x-ans').filter({ hasText: label }).first().click();
    await this.answered(key, id);
  }

  /** Answers an agent's question in `key` in words (the card's reply box and its one action, Answer). */
  async answer(key: string, text: string): Promise<void> {
    const card = await this.card(key);
    const id = await card.getAttribute('id');
    await card.locator('textarea').fill(text);
    await card.locator('button').filter({ hasText: /^Answer$/ }).first().click();
    await this.answered(key, id);
  }

  /** Waits until the card `id` has left the page (the run took the answer). */
  private async answered(key: string, id: string | null): Promise<void> {
    if (id === null) throw new Error(`The card in ${key} has no id, so its answer cannot be followed.`);
    await this.waitFor(`the card in ${key} to be answered`, (a) => {
      // an answered card leaves, or folds to one line saying who answered (no buttons, no reply box)
      const el = document.getElementById(a.id);
      return el === null || el.querySelector('.x-ans, textarea') === null;
    }, { id }, 30_000);
  }

  /** The files the step `key` made, as its status panel lists them. */
  async made(key: string): Promise<string[]> {
    await this.select(key);
    const panel = this.page.locator(`${SELECTORS.stepPanel} li.is-made`);
    await panel.first().waitFor();
    return (await panel.allInnerTexts()).map((t) => t.trim());
  }

  /** The copies of the nested-workflow step `key` (its row unfolded): each copy's label (its item) and state. */
  async copies(key: string): Promise<{ label: string; state: string }[]> {
    const row = this.page.locator(`${SELECTORS.runStep}[data-key="${key}"]`);
    const caret = row.locator(':scope > .x-wfrow > .x-car');
    if ((await caret.getAttribute('aria-expanded')) !== 'true') await caret.click();
    await row.locator('.x-copy').first().waitFor().catch(async (e: unknown) => {
      await this.app.shot(`failed-copies-${key}`);
      throw e;
    });
    return row.locator(':scope > .x-copies > .x-copy').evaluateAll((els) =>
      els.map((e) => ({
        label: (e.querySelector(':scope > .x-wfrow > .x-row .x-n')?.textContent ?? '').trim(),
        state: [...e.classList].find((c) => c.startsWith('is-'))?.slice(3) ?? '',
      })),
    );
  }

  /**
   * The copies of the block `key` on one clock, as the band draws them once a copy is open: the
   * head ("3 copies · 2 at once") and each lane (label, state, whether the page follows it).
   */
  async lanes(key: string): Promise<{ head: string; lanes: { label: string; state: string; on: boolean }[] }> {
    await this.copies(key);
    await this.page.locator(`${SELECTORS.runStep}[data-key="${key}"] > .x-copies > .x-copy > .x-wfrow > .x-row`).first().click();
    const box = this.page.locator(`${SELECTORS.copyLanes}[data-copy-lanes="${key}"]`);
    await box.waitFor().catch(async (e: unknown) => {
      await this.app.shot(`failed-lanes-${key}`);
      throw e;
    });
    const head = ((await box.locator('.x-head .x-what').textContent()) ?? '').replace(/\s+/g, ' ').trim();
    const lanes = await box.locator('.x-lane[data-copy]').evaluateAll((els) =>
      els.map((e) => ({
        label: (e.querySelector('.x-n b')?.textContent ?? '').trim(),
        state: [...e.classList].find((c) => c.startsWith('is-') && c !== 'is-on' && c !== 'is-past')?.slice(3) ?? '',
        on: e.getAttribute('aria-current') === 'true',
      })),
    );
    return { head, lanes };
  }

  /** Who works in the step `key`, as its status panel lists them: each agent's name and its line (tools, tokens). */
  async workers(key: string): Promise<{ name: string; line: string }[]> {
    await this.select(key);
    const rows = this.page.locator(`${SELECTORS.stepPanel} .x-who li`);
    await rows.first().waitFor();
    return rows.evaluateAll((els) => els.filter((e) => e.querySelector('.x-an')).map((e) => ({ name: e.querySelector('.x-an')?.textContent ?? '', line: e.textContent.replace(/\s+/g, ' ').trim() })));
  }

  /** A condition on the page, polled by the browser; on the limit, a failure that says what it waited for and what the run shows. */
  private async waitFor<A>(what: string, fn: (a: A) => boolean, arg: A, timeout: number): Promise<void> {
    try {
      await this.page.waitForFunction(fn, arg, { timeout, polling: 250 });
    } catch (e) {
      await this.app.shot(`failed-${what.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 60)}`).catch(() => undefined);
      const steps = await this.steps().catch(() => []);
      const status = await this.status().catch(() => '?');
      throw new Error(`Waited ${timeout / 1000} s for ${what}. The run says ${status}; steps: ${steps.map((s) => `${s.key}=${s.state}`).join(', ')}`, { cause: e });
    }
  }
}

/** Projects › New project: answers the new project's id. */
export async function newProject(ui: App, name: string): Promise<string> {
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
export async function newEntity(page: Page, base: string, project: string, tab: string, name: string): Promise<void> {
  await page.goto(`${base}#/p/${project}/library/${tab}`);
  await page.locator('main button').filter({ hasText: /^\s*(\+\s*)?New / }).first().click();
  await page.locator('input[placeholder$="name"]').first().fill(name);
  await page.locator('button').filter({ hasText: /^Create$/ }).click();
  await page.locator('input[aria-label="Name"]').waitFor();
}
