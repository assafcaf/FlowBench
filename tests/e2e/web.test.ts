/**
 * e2e web (01-goal SC9, SC2): in the built web app, load the example, see 0 errors; delete a gate
 * wire, see the C22 row on the block and Compile off; undo; the preview shows per-line origin
 * chips; the downloaded zip unpacks to the CLI's bytes and FileTree.hash. Screenshots at 1440 and
 * 768 go to tests/e2e/screenshots/.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE, ROOT, fbJson, look, noRuleCodes, registryDoor, tmp, treeHashOf, walk } from './helpers.js';
import { asked, engineRun, gatewayRuns, gatewayState, type EngineRun, type Worker } from './gateway.js';

// Playwright is not a dependency (its types are not either), so the handle is untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PW = any;
let pw: PW | undefined;
try {
  // Playwright is installed globally (NODE_PATH) in CI and dev containers, not as a dependency.
  pw = createRequire(import.meta.url)('playwright') as PW;
} catch {
  console.warn('e2e web: playwright is not installed, so the web flow is skipped. npm i -g playwright && npx playwright install chromium');
}

const SHOTS = join(ROOT, 'tests/e2e/screenshots');
const APP = join(ROOT, 'apps/web');
const ZIP_MODE_EXEC = 0o111;

let server: ChildProcess | undefined;
let base = '';
let cli: { hash: string; dir: string };

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  const dir = join(tmp('web-cli'), 'harness');
  cli = { hash: fbJson<{ hash: string }>('compile', FIXTURE, '--out', dir).json.hash, dir };
  if (!pw) return;
  const fails: string[] = [];
  for (let tryNo = 1; tryNo <= 3; tryNo++) {
    const port = previewPort();
    const r = await startPreview(port);
    if (r.ok) return;
    fails.push(`try ${tryNo}, port ${port}: ${r.why}\n${r.output.trim() || '(vite printed nothing)'}`);
    if (!r.exited) break; // still running but silent for 90 s: another port will not help (and the hook has 180 s)
  }
  throw new Error(`vite preview did not start (${fails.length} ${fails.length === 1 ? 'try' : 'tries'}):\n\n${fails.join('\n\n')}`);
});

/** fetch refuses the "bad ports" of the Fetch standard; 5060 and 5061 (SIP) fall in this range, and
 *  vitest seeds Math.random, so a run could land on one every time and never see vite answer. */
const FETCH_BAD_PORTS = new Set([5060, 5061]);
function previewPort(): number {
  for (;;) {
    const port = 4900 + Math.floor(Math.random() * 400);
    if (!FETCH_BAD_PORTS.has(port)) return port;
  }
}

/** Starts `vite preview` on `port` and waits until it answers. A child that exits early (the
 *  port is taken, the build is missing) ends the wait at once, with what vite printed; the
 *  caller then tries another port. */
async function startPreview(port: number): Promise<{ ok: true } | { ok: false; exited: boolean; why: string; output: string }> {
  // node + vite's own entry: the .bin shim is a shell script on Windows.
  const child = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'], {
    cwd: APP,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (d) => (output += String(d)));
  child.stderr?.on('data', (d) => {
    output += String(d);
    console.error(String(d));
  });
  let exited: string | undefined;
  child.on('exit', (code, signal) => (exited = `vite exited early (${signal ? `signal ${signal}` : `code ${code}`})`));
  child.on('error', (e) => (exited = `vite could not start: ${e.message}`));
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 360; i++) { // up to 90 s: a cold CI runner can be slow to start vite preview
    if (exited) return { ok: false, exited: true, why: exited, output };
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) { // a stuck socket must not hang the wait
        server = child;
        base = url;
        return { ok: true };
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  return { ok: false, exited: false, why: `no answer on ${url} after 90 s`, output };
}

afterAll(() => {
  server?.kill();
});

describe.skipIf(!pw)('SC9 web flow', () => {
  for (const width of [1440, 768]) {
    it(`at ${width} px: example → 0 errors → break a gate wire (C22) → undo → compile → zip = CLI`, async () => {
      const browser = await pw!.chromium.launch();
      const errors: string[] = [];
      try {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1, acceptDownloads: true });
        await registryDoor(ctx);
        await ctx.addInitScript(() => {
          if (!sessionStorage.getItem('e2e')) {
            localStorage.clear();
            sessionStorage.setItem('e2e', '1');
          }
        });
        const p = await ctx.newPage();
        p.on('pageerror', (e: Error) => errors.push(String(e)));
        p.on('console', (m: { type(): string; text(): string }) => m.type() === 'error' && errors.push(m.text()));
        const shot = (name: string) => look(p, { path: join(SHOTS, `${width}-${name}.png`) });

        // load the example (sidebar), then open its root workflow
        await p.goto(base);
        await p.click('.fb-psw .x-cur'); // the project switcher holds the File actions
        await p.click('button[title="Open the PAD-like example as a new project"], button[aria-label="Open the PAD-like example as a new project"]');
        await p.goto(base + '#/workflow/ship');
        await p.waitForSelector('.fb-block[data-step="approve-spec"]');
        await p.click('button:has-text("Fit")'); // the whole workflow in view, at any width
        await p.waitForTimeout(400);
        // status has one home on the canvas (its status button); the header adds no pill there
        const status = p.locator('.fb-probs');
        const compileBtn = p.locator('.fb-head .x-acts button:has-text("Compile")');
        // on a workflow the header's one primary is Run (design-2 §1.1); with no runs server (this
        // static build) it says why it cannot; Compile is in the sidebar
        const runBtn = p.locator('.fb-head .x-acts .fb-btn.is-primary');
        expect(await p.locator('.fb-head .fb-pill').count()).toBe(0);
        expect(await status.textContent()).not.toMatch(/\d+ errors?/); // warnings are the example's real state
        expect(await runBtn.textContent()).toBe('Run');
        await p.waitForFunction(() => document.querySelector('.fb-head .x-acts .fb-btn.is-primary')?.getAttribute('title') === 'The runs service does not answer. Check that FlowBench is running');
        expect(await runBtn.isDisabled()).toBe(true);
        expect(await compileBtn.count()).toBe(0);
        await shot('canvas');

        // the workflow is locked until Edit (a draft); Update at the end saves it
        await p.click('.fb-head .x-edit');
        // break a gate wire: Approve spec's "approve" → Plan, picked on the canvas and deleted
        const pt = await p.evaluate(() => {
          const path = document.querySelector('[data-testid="rf__edge-r3"] path') as SVGPathElement;
          const q = path.getPointAtLength(path.getTotalLength() * 0.3);
          const m = path.getScreenCTM()!;
          const pane = document.querySelector('.react-flow')!.getBoundingClientRect();
          const x = q.x * m.a + m.e;
          const y = q.y * m.d + m.f;
          // the click must reach the wire itself, not a chip or block drawn over that point
          const hit = document.elementFromPoint(x, y);
          const onWire = !!hit && !!hit.closest('[data-testid="rf__edge-r3"]');
          return { x, y, inView: onWire && x > pane.left && x < pane.right && y > pane.top && y < pane.bottom };
        });
        // a click where the wire is drawn; when it is out of view or covered (at 768, or a label on it), the event goes to the wire directly
        if (pt.inView) await p.mouse.click(pt.x, pt.y);
        else await p.locator('[data-testid="rf__edge-r3"]').dispatchEvent('click');
        await p.click('.fb-inspector header [aria-haspopup="menu"]'); // Delete lives in the header's ⋯
        await p.click('.fb-inspector header [role="menuitem"]:has-text("Delete")');
        await p.waitForTimeout(300);
        expect(await status.textContent()).toMatch(/\d+ errors?/);
        // while drafting, the header's one primary is Save version (Compile is in the sidebar)
        expect(await compileBtn.count()).toBe(0);
        await p.click('.fb-block[data-step="approve-spec"] .x-name');
        await p.click('.fb-inspector [role="tab"]:has-text("Problems (")');
        const row = p.locator('li[data-rule="C22"]');
        await row.first().waitFor();
        expect(await row.count()).toBeGreaterThan(0);
        await shot('c22-on-block');

        // fix it (undo), and the file is clean again
        await p.click('button[aria-label="Undo"]');
        await p.waitForTimeout(300);
        expect(await status.textContent()).not.toMatch(/\d+ errors?/); // warnings are the example's real state
        // nothing changed: Save version keeps v1 and the project is view-only again
        await p.click('.fb-head button:has-text("Save version")');
        await p.waitForTimeout(200);
        expect(await runBtn.textContent()).toBe('Run');

        // compile preview: a file with per-line origin chips
        await p.click('.fb-side a[href$="/compile"]');
        await p.waitForSelector('.fb-cp .x-file');
        await p.waitForTimeout(200);
        expect(await p.locator('.fb-cp .x-file .x-oc').count()).toBeGreaterThan(0);
        await shot('compile-preview');

        // download the zip
        await p.click('.fb-side a[href$="/dress"]'); // Compile has no header primary; Dress is in the sidebar
        await p.waitForSelector('.fb-dx');
        await p.waitForTimeout(200);
        await shot('export');
        const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.fb-dx .x-zip')]);
        const zipPath = join(tmp('web-zip'), dl.suggestedFilename());
        await dl.saveAs(zipPath);
        expect(dl.suggestedFilename()).toMatch(/\.zip$/);

        // the zip = the CLI's compile: same paths, bytes, modes and FileTree.hash
        const entries = unzipSync(new Uint8Array(readFileSync(zipPath)));
        const modes = zipModes(readFileSync(zipPath));
        const files = Object.entries(entries)
          .filter(([path]) => !path.endsWith('/'))
          .map(([path, bytes]) => ({ path, bytes, executable: ((modes.get(path) ?? 0) & ZIP_MODE_EXEC) !== 0 }));
        expect(files.map((f) => f.path).sort()).toEqual(walk(cli.dir).sort());
        for (const f of files) expect(Buffer.from(f.bytes).equals(readFileSync(join(cli.dir, f.path))), f.path).toBe(true);
        expect(treeHashOf(files)).toBe(cli.hash);
        await ctx.close();
      } finally {
        await browser.close();
      }
      expect(errors).toEqual([]);
    });
  }
});

/** The example plus Build › Wave › Owner queue, Owner queue also used by Build (a shared child). */
function deepDoc(): string {
  const d = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  const flow = (id: string, name: string) => ({
    id,
    name,
    description: '',
    steps: [
      { id: 'start', kind: 'trigger', name: 'Start', on: 'called', outputs: [] },
      { id: 'done', kind: 'end', name: 'Done', inputs: [] },
    ],
    connections: [],
    layout: { positions: { start: { x: 0, y: 0 }, done: { x: 320, y: 0 } } },
  });
  const wave = flow('wave', 'Wave');
  const queue = flow('owner-queue', 'Owner queue');
  wave.steps.push({ id: 'owner-queue', kind: 'workflow', name: 'Owner queue', workflow: 'owner-queue' } as never);
  const build = d.workflows.find((w: { id: string }) => w.id === 'build');
  build.steps.push({ id: 'wave', kind: 'workflow', name: 'Wave', workflow: 'wave' }, { id: 'owner-queue', kind: 'workflow', name: 'Owner queue', workflow: 'owner-queue' });
  d.workflows.push(wave, queue);
  return JSON.stringify(d);
}

describe.skipIf(!pw)('a saved version that cannot run', () => {
  it("says why on its page, in the Registry's words, beside Open as draft, and its row says Won't run", async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await registryDoor(ctx);
      // v1: only an empty Start → Done (not runnable, F31); v2: the example (runnable)
      const empty = readFileSync(join(ROOT, 'fixtures/invalid/f31-workflow-with-no-step.json'), 'utf8');
      const example = readFileSync(FIXTURE, 'utf8');
      await ctx.addInitScript(([v1, v2]: string[]) => {
        localStorage.clear();
        localStorage.setItem('flowbench.projects.v1', JSON.stringify({ current: 'q1', items: [{ id: 'q1', name: 'Kept', updatedAt: 5 }] }));
        localStorage.setItem('flowbench.doc.v1', v2 ?? '');
        localStorage.setItem('flowbench.history.q1.v1', JSON.stringify([
          { id: 'b', n: 2, at: 2000, note: 'two', doc: JSON.parse(v2 ?? '') },
          { id: 'a', n: 1, at: 1000, note: 'one', doc: JSON.parse(v1 ?? '') },
        ]));
      }, [empty, example]);
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/versions/1');
      const note = p.locator('.fb-ver [data-verdict="not-runnable"]');
      await note.waitFor();
      // the Registry's first problem, in the sentence the Run button says
      expect((await note.textContent())?.trim()).toMatch(/^v1 won't run yet: "Hotfix" has no step between its Trigger and its End/);
      expect(await p.locator('.fb-ver .fb-phead button:has-text("Open as draft")').count()).toBe(1);
      await noRuleCodes(p); // the reason is the sentence alone: its rule stays out of the text
      // the runnable version shows none
      await p.goto(base + '#/versions/2');
      await p.waitForSelector('.fb-ver');
      expect(await p.locator('.fb-ver [data-verdict]').count()).toBe(0);
      // the list marks only v1, with the reason as its tooltip
      await p.goto(base + '#/versions');
      await p.waitForSelector('.fb-vlist');
      const marks = p.locator('.fb-vlist [data-verdict="not-runnable"]');
      expect(await marks.count()).toBe(1);
      expect(await marks.getAttribute('title')).toMatch(/^v1 won't run yet: /);
      await noRuleCodes(p);
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('protected parts (ADR-0066)', () => {
  it('protects a part from the project settings, picked from the project, and stops protecting it', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await registryDoor(ctx);
      await ctx.addInitScript(() => localStorage.clear());
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/project');
      const pick = p.locator('select[aria-label="Protect a part"]');
      await pick.waitFor();
      const options = await pick.locator('option').allTextContents();
      const agent = options.find((o: string) => o.startsWith('Agent '))!;
      const param = options.find((o: string) => o.startsWith('Parameter '));
      await pick.selectOption({ label: agent });
      await p.locator(`.x-parts li:has-text("${agent}")`).waitFor();
      if (param !== undefined) await pick.selectOption({ label: param });
      // a part already protected is not offered again
      expect(await pick.locator('option').allTextContents()).not.toContain(agent);
      await p.locator('.x-protect').scrollIntoViewIfNeeded();
      await p.screenshot({ path: join(SHOTS, 'project-protected.png') });
      await p.click(`button[aria-label="Stop protecting ${agent}"]`);
      await p.locator(`.x-parts li:has-text("${agent}")`).waitFor({ state: 'detached' });
      await noRuleCodes(p);
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('version branches (ADR-0065)', () => {
  it('starts a branch from an earlier version on the Versions page; its version says where it came from', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await registryDoor(ctx);
      const example = readFileSync(FIXTURE, 'utf8');
      await ctx.addInitScript((v: string) => {
        localStorage.clear();
        const d = JSON.parse(v) as { harness: { description?: string } };
        const two = { ...d, harness: { ...d.harness, description: 'two' } };
        localStorage.setItem('flowbench.projects.v1', JSON.stringify({ current: 'q1', items: [{ id: 'q1', name: 'Kept', updatedAt: 5 }] }));
        localStorage.setItem('flowbench.doc.v1', JSON.stringify(two));
        localStorage.setItem('flowbench.history.q1.v1', JSON.stringify([
          { id: 'b', n: 2, at: 2000, note: 'two', doc: two },
          { id: 'a', n: 1, at: 1000, note: 'one', doc: d },
        ]));
      }, example);
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/versions');
      await p.waitForSelector('.fb-vlist');
      const v1 = p.locator('.fb-vlist > li').nth(1);
      await v1.locator('button:has-text("Branch from here")').click();
      await v1.locator('input[aria-label="New branch from v1"]').fill('explore');
      await v1.locator('button:has-text("Start branch")').click();
      await p.locator('text=v1 is open as a draft on the new branch explore').waitFor();
      // Save version lives with the workflow
      await p.click('nav >> text=Spec to tested change');
      await p.waitForSelector('.fb-head button:has-text("Save version")');
      await p.click('.fb-head button:has-text("Save version")');
      await p.goto(base + '#/versions');
      const top = p.locator('.fb-vlist > li').first();
      await top.locator('.x-vn:has-text("v3")').waitFor();
      expect([await top.locator('.x-branch').textContent(), await top.locator('.x-from').textContent()]).toEqual(['explore', 'from v1']);
      await p.screenshot({ path: join(SHOTS, 'versions-branches.png') });
      await p.goto(base + '#/versions/3');
      await p.waitForSelector('.fb-ver');
      expect(await p.locator('.fb-ver .fb-phead').textContent()).toMatch(/on explore.*compared with v1, where it came from/u);
      await noRuleCodes(p);
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('proposals beside the draft (ADR-0067)', () => {
  it('lists an agent’s proposal on the Versions page, draws what it changes, and publishes it as the next version', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      const send = await registryDoor(ctx);
      const example = readFileSync(FIXTURE, 'utf8');
      await ctx.addInitScript((v: string) => {
        localStorage.clear();
        const d = JSON.parse(v) as { harness: { description?: string } };
        const two = { ...d, harness: { ...d.harness, description: 'two' } };
        localStorage.setItem('flowbench.projects.v1', JSON.stringify({ current: 'q1', items: [{ id: 'q1', name: 'Kept', updatedAt: 5 }] }));
        localStorage.setItem('flowbench.doc.v1', JSON.stringify(two));
        localStorage.setItem('flowbench.history.q1.v1', JSON.stringify([
          { id: 'b', n: 2, at: 2000, note: 'two', doc: two },
          { id: 'a', n: 1, at: 1000, note: 'one', doc: d },
        ]));
      }, example);
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/versions');
      await p.waitForSelector('.fb-vlist');
      expect(await p.locator('.fb-props').count()).toBe(0);
      // an agent proposes, through a grant (the Gateway marks it), while the person's tab is open
      const v2 = (await send('version.get', { project: 'q1', version: 2 })) as { doc: { library: { agents: Array<{ description?: string }> } } };
      const doc = structuredClone(v2.doc);
      doc.library.agents[0]!.description = 'A tighter review';
      await send('proposal.open', { project: 'q1', proposal: 'tighter-review', version: 2, via: 'grant' });
      await send('proposal.save', { project: 'q1', proposal: 'tighter-review', expectedRevision: 1, doc, via: 'grant' });
      await send('proposal.open', { project: 'q1', proposal: 'not-this', version: 2, via: 'grant' });
      await p.reload();
      await p.locator('.fb-toast button[aria-label="Dismiss"]').click({ timeout: 5000 }).catch(() => undefined);
      const row = p.locator('.fb-props li[data-proposal="tighter-review"]');
      await row.waitFor();
      expect(await row.textContent()).toMatch(/tighter-review.*by an agent for e2e.*from v2/u);
      await p.screenshot({ path: join(SHOTS, 'versions-proposals.png') });
      await row.locator('a.fb-btn:has-text("Review")').click();
      await p.waitForSelector('.fb-pdecide');
      expect(await p.locator('.fb-ver .fb-phead').textContent()).toMatch(/by an agent for e2e · from v2/u);
      // an unknown proposal says so plainly
      await p.goto(base + '#/versions/proposal/none');
      await p.locator('text=Proposal none is not open: it was published or closed.').waitFor();
      // Close asks first, with the focus on Keep it; Escape keeps it
      await p.goto(base + '#/versions/proposal/not-this');
      await p.click('.fb-pdecide button:has-text("Close proposal")');
      await p.locator('[role="group"][aria-label="Close proposal not-this? Its change is not kept."]').waitFor();
      expect(await p.evaluate(() => document.activeElement?.textContent)).toBe('Keep it');
      await p.keyboard.press('Escape');
      await p.click('.fb-pdecide button:has-text("Close proposal")');
      await p.click('.fb-pdecide button:has-text("Close it")');
      await p.waitForFunction(() => location.hash.endsWith('/versions'));
      await p.locator('.fb-props li[data-proposal="tighter-review"]').waitFor();
      expect(await p.locator('.fb-props li[data-proposal="not-this"]').count()).toBe(0);
      await p.goto(base + '#/versions/proposal/tighter-review');
      await p.waitForSelector('.fb-pdecide');
      await p.locator('#h-dlib').waitFor();
      await p.screenshot({ path: join(SHOTS, 'proposal-page.png') });
      await noRuleCodes(p);
      await p.fill('input[aria-label="What it changes"]', 'A tighter review');
      await p.click('.fb-pdecide button:has-text("Publish as v3")');
      await p.waitForFunction(() => location.hash.endsWith('/versions/3'));
      await p.waitForSelector('.fb-ver');
      // the tab stands on v2 with no draft open: it hears it is behind, with the way to v3
      await p.locator('text=Your draft still starts from v2.').waitFor();
      expect(await p.locator('.fb-ver .fb-phead').textContent()).toMatch(/A tighter review.*compared with v2, where it came from/u);
      await p.goto(base + '#/versions');
      await p.locator('.fb-vlist .x-vn:has-text("v3")').waitFor();
      expect(await p.locator('.fb-props').count()).toBe(0);
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('the editor on a proposal (ADR-0067)', () => {
  it('proposes from a version on the Versions page: the editor names the proposal, and Back to the draft keeps it', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      const send = await registryDoor(ctx);
      const example = readFileSync(FIXTURE, 'utf8');
      await ctx.addInitScript((v: string) => {
        localStorage.clear();
        localStorage.setItem('flowbench.doc.v1', v);
      }, example);
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/versions');
      await p.waitForSelector('.fb-vlist');
      const v1 = p.locator('.fb-vlist > li').first();
      await v1.locator('button:has-text("Propose from here")').click();
      await v1.locator('input[aria-label="New proposal from v1"]').fill('faster-review');
      await v1.locator('button:has-text("Propose")').last().click();
      await p.waitForFunction(() => location.hash.includes('/workflow'));
      const chip = p.locator('.fb-vmenu .x-vbtn');
      await chip.locator('text=Proposal faster-review').waitFor();
      await p.locator('.fb-toast button[aria-label="Dismiss"]').click({ timeout: 5000 }).catch(() => undefined);
      await p.screenshot({ path: join(SHOTS, 'editor-proposal.png') });
      expect(await p.locator('.fb-head button:has-text("Publish proposal")').getAttribute('title')).toMatch(/Publishes proposal faster-review as v2 on main/u);
      await chip.click();
      await p.click('[role="menu"] button:has-text("Back to the draft")');
      await p.locator('text=Proposal faster-review is kept').waitFor();
      await p.locator('.fb-vmenu .x-vbtn:has-text("v1")').waitFor();
      const listed = (await send('proposal.list', { project: 'p1' })) as { items: Array<{ proposal: string }> };
      expect(listed.items.map((x) => x.proposal)).toEqual(['faster-review']);
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('sidebar workflow tree', () => {
  it('open on the canvas, folded on Collapse: one Workflows button whose flyout names every workflow once; the breadcrumb is the full path', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      // the canvas keeps the sidebar as you left it: open, its workflow tree in sight
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await registryDoor(ctx);
      await ctx.addInitScript((doc: string) => {
        localStorage.clear();
        localStorage.setItem('flowbench.doc.v1', doc);
      }, deepDoc());
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/workflow/ship/build/wave/owner-queue');
      await p.waitForSelector('.fb-side:not(.is-rail) .fb-wftree');
      // collapsed, it is the rail: the workflows are one button
      await p.click('.fb-side .x-foot button:has-text("Collapse")');
      await p.waitForSelector('.fb-side.is-rail .fb-wfbtn');
      // one button, not one identical icon per workflow; it names the open workflow's path
      expect(await p.locator('.fb-side .fb-wfbtn').count()).toBe(1);
      expect(await p.locator('.fb-side .fb-wfbtn').getAttribute('aria-label')).toContain('Owner queue');
      // the header's breadcrumb: project › each workflow on the path (monograms left out)
      const crumbs = await p.locator('.fb-ph .x-crumbs .x-c a, .fb-ph .x-crumbs h1').evaluateAll((els: Element[]) =>
        els.map((e) => {
          const c = e.cloneNode(true) as Element;
          c.querySelectorAll('.x-mono').forEach((m) => m.remove());
          return c.textContent!.trim();
        }),
      );
      expect(crumbs).toEqual(['Spec to tested change', 'Build', 'Wave', 'Owner queue']);

      await p.locator('.fb-wfbtn').focus();
      await p.keyboard.press('Enter');
      const pop = p.locator('.fb-wfpop');
      await pop.waitFor();
      // a tree: the workflow people start, its sub-workflows under it, and a sub-workflow used in
      // two places (Owner queue: in Wave and in Build) under each of them
      const rows = await pop.locator('.x-row').evaluateAll((els: Element[]) => els.map((e) => `${(e as HTMLElement).style.paddingLeft || '0px'} ${e.querySelector('.x-t')!.textContent}`));
      expect(rows).toEqual(['0px Spec to tested change', '14px Build', '28px Wave', '42px Owner queue', '28px Owner queue']);
      // the open one is marked where this route reaches it: Spec › Build › Wave › Owner queue
      expect(await pop.locator('a[aria-current="page"]').count()).toBe(1);
      expect(await pop.locator('.x-row:has(a[aria-current="page"])').evaluate((e: Element) => (e as HTMLElement).style.paddingLeft)).toBe('42px');
      expect(await p.evaluate(() => document.activeElement?.closest('.fb-wfpop') !== null)).toBe(true);
      await p.keyboard.press('Escape');
      await pop.waitFor({ state: 'detached' });

      // a breadcrumb segment opens its workflow
      await p.click('.fb-ph .x-crumbs a:has-text("Build")');
      await p.waitForFunction(() => location.hash.endsWith('/workflow/ship/build'));
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

/** Opens a header ⋯ menu; the page may still be settling (the Registry import re-renders it), so it tries again. */
async function openMenu(p: PW, label: string): Promise<void> {
  const btn = p.locator(`.fb-ph button[aria-label="${label}"]`);
  for (let i = 0; i < 5; i++) {
    await btn.click();
    if (await p.getByRole('menu').isVisible().catch(() => false)) return;
    await p.waitForTimeout(300);
  }
  throw new Error(`the ${label} menu did not open`);
}

describe.skipIf(!pw)('delete a workflow from its own page', () => {
  it('⋯ beside Edit: disabled with the reason when it runs as a block; otherwise asks, deletes into the draft, lands on Home with Undo', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await registryDoor(ctx);
      const d = JSON.parse(deepDoc());
      d.workflows.push({
        id: 'spare',
        name: 'Spare',
        description: '',
        steps: [
          { id: 'start', kind: 'trigger', name: 'Start', on: 'called', outputs: [] },
          { id: 'done', kind: 'end', name: 'Done', inputs: [] },
        ],
        connections: [],
        layout: { positions: { start: { x: 0, y: 0 }, done: { x: 320, y: 0 } } },
      });
      await ctx.addInitScript((doc: string) => {
        localStorage.clear();
        localStorage.setItem('flowbench.doc.v1', doc);
      }, JSON.stringify(d));
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      // Wave runs as a block in Build: the item is there, disabled, and says why
      await p.goto(base + '#/workflow/ship/build/wave');
      await openMenu(p, 'Wave: more');
      const item = p.getByRole('menuitem', { name: 'Delete workflow…' });
      expect(await item.isDisabled()).toBe(true);
      expect(await item.getAttribute('title')).toContain('runs as a block in "Build"');
      await p.keyboard.press('Escape');
      // Spare runs nowhere: it asks, then goes, and Home offers Undo
      await p.goto(base + '#/workflow/spare');
      await openMenu(p, 'Spare: more');
      await p.getByRole('menuitem', { name: 'Delete workflow…' }).click();
      await p.getByRole('dialog', { name: 'Delete Spare?' }).getByRole('button', { name: 'Delete workflow' }).click();
      await p.waitForFunction(() => !location.hash.includes('/workflow/'));
      await p.getByText('Deleted Spare').waitFor();
      // gone from the project: the sidebar no longer lists it
      expect(await p.locator('.fb-side .fb-wftree').getByText('Spare', { exact: true }).count()).toBe(0);
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

/** Unix modes from a zip's central directory (external attributes >> 16), by entry name. */
function zipModes(buf: Buffer): Map<string, number> {
  const out = new Map<string, number>();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip: no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory entry');
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const attrs = buf.readUInt32LE(at + 38);
    out.set(buf.toString('utf8', at + 46, at + 46 + nameLen), (attrs >>> 16) & 0o777);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

describe.skipIf(!pw)('harness targets (task 2.3)', () => {
  for (const width of [1440, 768]) {
    it(`at ${width} px: tick Codex and Pi → the preview switches per target, with Shared once and Degrades`, async () => {
      const browser = await pw!.chromium.launch();
      const errors: string[] = [];
      try {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
        await registryDoor(ctx);
        await ctx.addInitScript(() => {
          if (!sessionStorage.getItem('e2e')) {
            localStorage.clear();
            sessionStorage.setItem('e2e', '1');
          }
        });
        const p = await ctx.newPage();
        p.on('pageerror', (e: Error) => errors.push(String(e)));
        p.on('console', (m: { type(): string; text(): string }) => m.type() === 'error' && errors.push(m.text()));
        const shot = (name: string) => look(p, { path: join(SHOTS, `${width}-${name}.png`) });

        await p.goto(base);
        await p.click('.fb-psw .x-cur'); // the project switcher holds the File actions
        await p.click('button[title="Open the PAD-like example as a new project"], button[aria-label="Open the PAD-like example as a new project"]');
        await p.waitForSelector('.fb-toast:has-text("Opened the example")'); // the Registry made it and it is open
        // the targets are the project's settings (Project page), behind ✎ Edit
        await p.goto(base + '#/project');
        await p.click('.fb-head .x-edit');
        const targets = p.locator('.fb-targets');
        await targets.waitFor();
        await targets.locator('label:has-text("Codex") input').check();
        await targets.locator('label:has-text("Pi") input').check();
        // the model map gets a column per exec target
        expect(await p.locator('#model-map thead th').allTextContents()).toEqual(['Agents say', 'Codex', 'Pi']);
        await p.locator('.fb-targets').scrollIntoViewIfNeeded();
        await shot('targets-setting');
        await p.click('.fb-head button:has-text("Save version")');
        await p.waitForTimeout(200);

        // compile preview: All shows Shared + each target; Codex shows Shared + Codex only
        await p.click('.fb-side a[href$="/compile"]'); // Project settings has no header primary
        await p.waitForSelector('.fb-cp .x-tswitch');
        const sections = () => p.locator('.fb-cp .x-tree .x-item.is-sec .x-l').allTextContents();
        expect(await sections()).toEqual(['Shared', 'Claude Code', 'Codex', 'Pi', 'Stays in the harness']);
        await p.click('.fb-cp .x-tswitch button:has-text("Codex")');
        expect(await sections()).toEqual(['Shared', 'Codex', 'Stays in the harness']);
        await p.waitForSelector('.fb-cp .x-degrades');
        expect(await p.locator('.fb-cp .x-degrades .x-dn').allTextContents()).toEqual([expect.stringMatching(/^Codex /)]);
        await p.waitForTimeout(200);
        await shot('compile-targets');

        // targets are set on the Project page only; Compile filters what it shows, and still shows a
        // target that is not enabled (marked so), without opening a draft
        await p.goto(base + '#/project');
        await p.click('.fb-head .x-edit'); // settings are locked until Edit, like every page (round 4)
        await p.locator('.fb-targets label:has-text("Pi") input').uncheck();
        await p.waitForTimeout(200);
        await p.click('.fb-head button:has-text("Save version")');
        await p.goto(base + '#/compile');
        await p.waitForSelector('.fb-cp .x-tswitch');
        expect(await p.locator('.fb-cp .x-tswitch button:has-text("Pi")').textContent()).toContain('not enabled');
        expect(await p.locator('.fb-cp .x-degrades .x-dn').allTextContents()).toEqual([expect.stringMatching(/^Codex /)]);
        await p.click('.fb-cp .x-tswitch button:has-text("Pi")');
        expect(await sections()).toEqual(['Shared', 'Pi', 'Stays in the harness']);
        await shot('compile-target-toggles');

        // the harness identity and its targets are Compile's; Dress names only the zip
        await p.goto(base + '#/export');
        await p.waitForSelector('.fb-dx .x-zip');
        await ctx.close();
      } finally {
        await browser.close();
      }
      expect(errors).toEqual([]);
    });
  }
});

/** The Runs screens (design §4, design-2) against a stubbed runs server: the studio routes under
 *  /__flowbench/claude/runs are answered in the page. Live updates come over the browser's one live
 *  stream (ADR-0050), which these stubs leave silent: the page reads what an action changed again. */
const WEB_SHOTS = join(APP, 'screenshots');
// The run's graph (RunGraph.tsx) is built by its own task of the same design; until it is on this
// branch the run page still shows its step list, and the test checks that instead.
const HAS_GRAPH = existsSync(join(APP, 'src/runs/RunGraph.tsx'));

/** apps/web/screenshots/<name>-light.png and -dark.png of the page as it is now (`clip`: a part of it). */
async function bothThemes(p: PW, name: string, clip?: { x: number; y: number; width: number; height: number }) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await p.emulateMedia({ colorScheme });
    await p.waitForTimeout(150);
    await look(p, { path: join(WEB_SHOTS, `${name}-${colorScheme}.png`), ...(clip ? { clip } : {}) });
  }
  await p.emulateMedia({ colorScheme: 'light' });
}

/** The studio's routes that stay after the cut-over (docs/cutover-spec.md §6): the Run dialog's
 *  repositories, the launch plan and the launch (ADR-0048: nothing writes the repository). Runs
 *  themselves come from the Gateway (gateway.ts). `launched` makes the run the launch starts. */
function runsStub(o: { rid: string; launched: () => Promise<void> }) {
  const st = {
    plans: [] as Array<Record<string, unknown>>,
    launches: [] as Array<Record<string, unknown>>,
    launchFails: 1,
    /** 'clash': a file of the repo conflicts with the harness's until the plan asks to replace it; 'aside': an uncommitted file, a note. */
    dirty: undefined as 'clash' | 'aside' | undefined,
    /** A first run: one repository that can run, none used before, and one that cannot. */
    single: false,
  };
  const { rid } = o;
  const step = (stage: string, state: string, text: string, more: Record<string, unknown> = {}) => ({ stage, state, text, ...more });
  const files = Array.from({ length: 14 }, (_, i) => ({ path: i < 6 ? `.claude/agents/agent-${i + 1}.md` : `.flowbench/jobs/ship/step-${i - 5}.md`, action: i === 0 ? 'merge' : 'create' }));
  const plan = (token: string) => ({
    token,
    folder: '/w/app',
    folderName: 'app',
    branch: 'main',
    harness: { name: 'ship', version: '0.1.0', hash: 'ef3671c8aa11' },
    command: '/ship',
    workflowName: 'Spec to tested change',
    inputs: [{ port: 'request', path: '', label: 'request' }],
    base: 'ef3671c8aa11ef3671c8aa11ef3671c8aa11ef36',
    files,
    steps: [step('compile', 'done', 'v1 compiles (#ef3671c8)'), step('agents', 'done', 'Claude Code is set up and signed in'), step('check', 'done', 'app · main at ef3671c8'), step('start', 'todo', 'Starts /ship on a new branch · the harness laid on its branch (14 files)')],
    ok: true,
  });
  const route = async (r: PW) => {
    const req = r.request();
    const url = new URL(req.url());
    // ADR-0033: the page asks the Gateway (/v1/launch…), which passes the request to the studio's /runs…
    const path = url.pathname.replace(/^.*\/__flowbench\/(claude\/runs|gateway\/v1\/launch)/, '');
    const json = (b: unknown, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    // adding a repo is asked of this machine's own server; the stub offers none
    if (path === '/folders/adding') return json({ ok: true });
    const listed = st.single
      ? [
          { path: '/w/app', name: 'app', dressed: false, commands: [], git: { repo: true, branch: 'main', dirty: 0 } },
          { path: '/w/notes', name: 'notes', dressed: false, commands: [], git: { repo: false, dirty: 0 } },
        ]
      : [
          { path: '/w/app', name: 'app', dressed: false, commands: [], recent: true, git: { repo: true, branch: 'main', dirty: 0 } },
          { path: '/w/site', name: 'site', dressed: true, harness: { name: 'ship', version: '0.0.9', hash: 'old' }, commands: [], git: { repo: true, branch: 'main', dirty: 0 } },
          { path: '/w/notes', name: 'notes', dressed: false, commands: [], git: { repo: false, dirty: 0 } },
          { path: '/w/old', name: 'old', dressed: true, harness: { name: 'ship', version: '0.1.0', hash: 'old' }, commands: [], git: { repo: true, branch: 'flowbench/ship-1', dirty: 0, base: 'main' } },
        ];
    // FLOW-76: the rows come with no git, and each row's git is asked on its own
    if (path === '/folders') return json({ ok: true, folders: url.searchParams.get('git') === 'later' ? listed.map(({ git: _git, ...row }) => row) : listed });
    if (path === '/folders/state') {
      const at = listed.find((x) => x.path === url.searchParams.get('folder'));
      return at ? json({ ok: true, path: at.path, git: at.git }) : json({ ok: false, error: 'Not a folder a run may use.' }, 404);
    }
    if (path === '/launch/plan') {
      const body = JSON.parse(req.postData() ?? '{}');
      st.plans.push(body);
      const pl = plan(`t${st.plans.length}`);
      if (st.dirty === 'clash' && body.replace !== true)
        Object.assign(pl, { ok: false, steps: pl.steps.map((x) => (x.stage === 'check' ? step('check', 'failed', "1 file of app conflicts with the workflow's", { fix: { text: "The run can use the workflow's CLAUDE.md instead; yours stays as it is on main.", act: 'replace' } }) : x)) });
      if (st.dirty === 'clash' && body.replace === true) Object.assign(pl, { replace: true, steps: pl.steps.map((x) => (x.stage === 'check' ? step('check', 'done', 'app · main at ef3671c8', { note: "The run uses the workflow's version of the files that conflicted; yours stay on your branch." }) : x)) });
      if (st.dirty === 'aside')
        Object.assign(pl, { steps: pl.steps.map((x) => (x.stage === 'check' ? step('check', 'done', 'app · main at ef3671c8', { note: "run-dashboard.cmd isn't committed, so this run won't see it." }) : x)) });
      return json({ ok: true, plan: pl });
    }
    if (path === '/launch') {
      const body = JSON.parse(req.postData() ?? '{}');
      st.launches.push(body);
      if (st.launchFails-- > 0)
        return json({ ok: false, error: 'The Gateway does not answer.', steps: [step('compile', 'done', 'v1 compiles (#ef3671c8)'), step('agents', 'done', 'Claude Code is set up and signed in'), step('check', 'done', 'app · main at ef3671c8'), step('start', 'failed', 'The Gateway does not answer.', { fix: { text: 'Check that FlowBench is running.', act: 'look' } })] });
      // the studio started it through the Gateway: the run is the engine's
      await o.launched();
      return json({ ok: true, rid });
    }
    return r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, error: `The studio no longer serves ${path} (docs/cutover-spec.md §6).` }) });
  };
  return { st, route };
}

const RID = 'a1b2c3-feature-20261130-072230';
/** The turn of Plan never ends: a run that answered its first gate stops there, at work. */
const holdPlan: Worker = (i) => (i.kind === 'turn' && i.inst === 'ship:plan' ? 'hold' : undefined);
/** Implement's second and third tasks are at work, the first is done. */
const holdImplement: Worker = (i) => (i.kind === 'turn' && /^ship\/build:implement#[23]$/.test(i.inst) ? 'hold' : undefined);

/** A context with the studio's routes, the Gateway's runs and the Registry; the example loaded as a project. */
async function runsPage(width: number, scheme: 'light' | 'dark', errors: string[]) {
  const browser = await pw!.chromium.launch();
  let project = '';
  const gw = gatewayState();
  const stub = runsStub({ rid: RID, launched: async () => void gw.runs.push(await engineRun({ runId: RID, project, minutesAgo: 1, worker: holdPlan })) });
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
  await registryDoor(ctx);
  await gatewayRuns(ctx, gw);
  await ctx.addInitScript(() => {
    if (!sessionStorage.getItem('e2e')) {
      localStorage.clear();
      sessionStorage.setItem('e2e', '1');
    }
  });
  await ctx.route('**/__flowbench/claude/runs**', stub.route);
  await ctx.route('**/__flowbench/gateway/v1/launch**', stub.route);
  const p = await ctx.newPage();
  p.on('pageerror', (e: Error) => errors.push(String(e)));
  p.on('console', (m: { type(): string; text(): string }) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(base);
  await p.click('.fb-psw .x-cur');
  await p.click('button[title="Open the PAD-like example as a new project"], button[aria-label="Open the PAD-like example as a new project"]');
  await p.waitForSelector('.fb-toast:has-text("Opened the example")'); // the Registry made it and it is open
  await p.waitForSelector('.fb-block');
  project = await p.evaluate(() => localStorage.getItem('flowbench.openProject') ?? '');
  await p.locator('.fb-toast button[aria-label="Dismiss"]').click();
  return { browser, p, stub, gw, project: () => project };
}

describe.skipIf(!pw)('A first run and a first project: a single choice is never a click', () => {
  it('one repository that can run is picked, and the plan goes straight to Check', async () => {
    const errors: string[] = [];
    const { browser, p, stub, project } = await runsPage(1440, 'light', errors);
    try {
      stub.st.single = true;
      await p.goto(`${base}#/p/${project()}/workflow/ship`);
      await p.locator('.fb-head .x-acts .fb-btn.is-primary').click();
      const dlg = p.locator('.fb-launch');
      await dlg.locator('.x-stage.is-done', { hasText: 'Check' }).waitFor();
      expect(stub.st.plans).toHaveLength(1);
      expect(stub.st.plans[0]).toMatchObject({ folder: '/w/app' });
      expect(await dlg.locator('footer .fb-btn.is-primary').textContent()).toBe('Run');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('New project opens the new project name field, focused', async () => {
    const errors: string[] = [];
    const { browser, p, project } = await runsPage(1440, 'light', errors);
    try {
      await p.goto(`${base}#/p/${project()}/workflow/ship`);
      await p.locator('.fb-pswitch button[aria-haspopup="menu"]').click();
      await p.getByRole('menuitem', { name: 'New project', exact: true }).click();
      await p.waitForFunction(() => location.hash === '#/projects/new');
      const field = p.getByRole('textbox', { name: 'New project name' });
      await field.waitFor();
      expect(await field.evaluate((el: Element) => el === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});

describe.skipIf(!pw)('Run dialog: a file that conflicts with the harness', () => {
  it('stops Check with its fix and the button that does it; pressing it plans on the workflow\'s version, and the run goes on', async () => {
    const errors: string[] = [];
    const { browser, p, stub, project } = await runsPage(1440, 'light', errors);
    try {
      stub.st.dirty = 'clash';
      await p.goto(`${base}#/p/${project()}/workflow/ship`);
      await p.locator('.fb-head .x-acts .fb-btn.is-primary').click();
      const dlg = p.locator('.fb-launch');
      const check = dlg.locator('.x-stage', { hasText: 'Check' });
      await check.locator('.x-sfix').waitFor();
      expect(await check.locator('.x-fix').textContent()).toBe("The run can use the workflow's CLAUDE.md instead; yours stays as it is on main.");
      expect(await check.locator('.x-sfix button').allTextContents()).toEqual(["Use the workflow's version"]);
      await bothThemes(p, 'runs-dialog-dirty');
      await check.locator('.x-sfix button').click();
      await check.locator('.x-fix', { hasText: 'yours stay on your branch' }).waitFor();
      expect(stub.st.plans.length).toBe(2);
      expect(stub.st.plans[1]).toMatchObject({ folder: '/w/app', replace: true });
      expect(await check.getAttribute('class')).toContain('is-done');
      expect(await dlg.locator('footer .fb-btn.is-primary').textContent()).toBe('Run');
      await bothThemes(p, 'runs-dialog-dirty-aside');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});

describe.skipIf(!pw || !HAS_GRAPH)('The run as a workspace', () => {
  it('the run\'s own graph on top, steps with their agents at any depth, the selection, its status', async () => {
    const errors: string[] = [];
    const { browser, p, gw, project } = await runsPage(1440, 'light', errors);
    try {
      // a run at work in Build: the spec approved, Implement's first task done, two at work
      const r = await engineRun({ runId: RID, project: project(), minutesAgo: 50, worker: holdImplement });
      await r.run.answer({ item: asked(r, 'gate'), answer: 'approve', by: 'e2e' });
      await r.settle();
      gw.runs.push(r);
      await p.goto(`${base}#/p/${project()}/runs/${RID}`);
      const band = p.locator('[data-run-graph]');
      await band.waitFor();
      // the page follows the work into Build: the band shows Build's own graph, with a path back
      expect(await band.locator('.x-crumbs').textContent()).toBe('Run›Build');
      // the steps list holds what ran and what runs, with Build's own open in place under it;
      // what has not started is on the graph only
      const tree = p.locator('.fb-rtree');
      expect(await tree.locator('> .x-steps > .x-step > .x-row .x-n, > .x-steps > .x-step > .x-wfrow .x-n').allTextContents()).toEqual(['Ship', 'Write spec', 'Approve spec', 'Plan', 'Build']);
      const build = tree.locator('.x-step.is-wf[data-key="ship.build"]');
      expect(await build.locator('.x-car').getAttribute('aria-expanded')).toBe('true');
      expect(await build.locator('.x-steps .x-step > .x-row .x-n').allTextContents()).toEqual(['Start build', 'Write tests', 'Implement']);
      // the graph is the editor's canvas, read only: every block of Build, each in its run state
      expect(await band.locator('.fb-runcanvas .fb-block').count()).toBe(5);
      expect(await band.locator('.fb-runcanvas .fb-block[data-step="implement"]').getAttribute('class')).toContain('rs-running');
      // no page in between: nothing says "runs a workflow of its own"
      expect(await p.locator('.fb-rmid').textContent()).not.toContain('workflow of its own');
      // Implement works: one agent per task, the first done, the two at work named
      // (agents an agent starts itself are not in the engine's log: no subagents here)
      const impl = tree.locator('.x-step[data-key="build.implement"]');
      expect(await impl.locator('.x-lane.is-done .x-n').allTextContents()).toEqual(['owner · 1']);
      expect(await impl.locator('.x-lane.is-running .x-n').allTextContents()).toEqual(['owner · 2', 'owner · 3']);
      await bothThemes(p, 'runs-ws-build');
      await shot(p, 'runs-ws-build');

      // an agent: its conversation, the one box names it
      await impl.locator('.x-lane.is-running').first().locator('.x-row').click();
      const mid = p.locator('.fb-rmid');
      const to = mid.locator('.x-mode button[aria-pressed="true"]');
      expect(await to.textContent()).toBe('To: owner · 2');
      // status: who works here
      const stat = p.locator('.fb-rstat');
      expect(await stat.locator('.x-name').textContent()).toBe('Implement');
      expect(await stat.locator('.x-sec', { hasText: 'Who works here' }).locator('.x-line').textContent()).toBe('3 agents');
      await bothThemes(p, 'runs-ws-agent');
      // (Ask, a side question beside the run, is not connected yet: docs/cutover-spec.md §5)

      // a nested workflow's tile in the band goes inside it, no page in between
      await band.locator('.x-crumbs button', { hasText: 'Run' }).click();
      await band.locator('.fb-runcanvas .fb-block[data-step="build"]').click();
      expect(await band.locator('.x-crumbs').textContent()).toBe('Run›Build');
      expect(await stat.locator('.x-name').textContent()).not.toBe('Build');

      // back to the run: its graph draws every block, the ones not started too; it zooms
      await band.locator('.x-crumbs button', { hasText: 'Run' }).click();
      await band.locator('.fb-runcanvas .fb-block[data-step="approve-change"]').waitFor();
      expect(await band.locator('.fb-runcanvas .fb-block[data-step="approve-change"]').getAttribute('class')).toContain('rs-idle');
      await bothThemes(p, 'runs-ws-root');
      const zoom = band.locator('.fb-runcanvas .x-zoom');
      const before = await zoom.textContent();
      await band.locator('.fb-runcanvas button[aria-label="Zoom in"]').click();
      await p.waitForFunction((b: string | null) => document.querySelector('.fb-runcanvas .x-zoom')?.textContent !== b, before);
      // (a test script's live tally, "236 of 412", is not in the engine's events yet)

      // a question that offers answers: numbered buttons, a suggested one, and your own words. The
      // answers come from its question file; the reply's other list (what comes next) offers none.
      const q1 = await engineRun({
        runId: 'q1-feature',
        project: project(),
        minutesAgo: 5,
        question: 'Settings has no switch row yet. How should the toggle look?\n\n- **A (my suggestion)**: a switch row like Notifications - one tap, fits the page\n- **B**: a select with Light, Dark and System\n- **C**: leave it to the system setting',
        worker: (i) =>
          i.kind === 'turn' && i.inst === 'ship:spec'
            ? { kind: 'turn', stopReason: 'end_turn', last: 'I wrote my question in the question file. After it the spec covers:\n\n- **1 (suggested)**: the toggle\n- **2**: the saved choice', session: 's-q', hashes: Object.fromEntries(i.outputs.map((o) => [o, o.includes('/questions/') ? 'q1' : null])), tokens: { input: 1, output: 1 } }
            : undefined,
      });
      gw.runs.push(q1);
      await p.goto(`${base}#/p/${project()}/runs/q1-feature`);
      await band.waitFor();
      const q = p.locator('.fb-rmid .fb-needs.is-question');
      await q.waitFor();
      expect(await q.locator('.x-head .x-h').textContent()).toBe('spec-writer asks · Write spec');
      expect(await q.locator('.x-choice .x-cl').allTextContents()).toEqual(['A switch row like NotificationsSuggested', 'A select with Light, Dark and System', 'Leave it to the system setting']);
      expect(await q.locator('textarea').count()).toBe(0);
      await bothThemes(p, 'runs-ws-question');
      await q.locator('.fb-btn', { hasText: 'Something else…' }).click();
      expect(await q.locator('textarea').count()).toBe(1);

      // a finished agent hands on: the approval that waits in the next step is offered under its result
      const g1 = await engineRun({ runId: 'g1-feature', project: project(), minutesAgo: 8 });
      gw.runs.push(g1);
      await p.goto(`${base}#/p/${project()}/runs/g1-feature`);
      await band.waitFor();
      await tree.locator('.x-step[data-key="ship.spec"] > .x-row').click();
      await tree.locator('.x-lane', { hasText: 'spec-writer' }).locator('.x-row').first().click();
      const next = p.locator('.fb-rmid .fb-lnext');
      expect(await next.locator('.x-h').textContent()).toBe(' Next: Approve spec needs you');
      await bothThemes(p, 'runs-ws-handoff');
      await next.getByRole('button', { name: 'Review and decide' }).click();
      await p.locator('.fb-rmid section.fb-needs.is-gate').waitFor();
      await p.goto(`${base}#/p/${project()}/runs/${RID}`);
      await band.waitFor();
      await p.setViewportSize({ width: 390, height: 844 });
      await p.waitForTimeout(200);
      await look(p, { path: join(WEB_SHOTS, 'runs-ws-390.png'), fullPage: true });
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('Runs screens', () => {
  for (const width of [1440, 390]) {
    it(`at ${width} px: the workflow's Run → the dialog's plan and confirm → a failed stage → Look again → the run page in the project`, async () => {
      const errors: string[] = [];
      const { browser, p, stub, project } = await runsPage(width, 'light', errors);
      try {
        await p.goto(`${base}#/p/${project()}/workflow/ship`);
        // Run is the header's one primary on a workflow (Compile is in the sidebar)
        const run = p.locator('.fb-head .x-acts .fb-btn.is-primary');
        await run.waitFor();
        expect(await run.textContent()).toBe('Run');
        await p.waitForFunction(() => document.querySelector('.fb-head .x-acts .fb-btn.is-primary')?.getAttribute('title') === 'Runs v1, the saved version');
        if (width === 1440) await bothThemes(p, 'runs-workflow');
        await run.click();

        // the dialog: the recent repo is picked and planned; the rows say their state
        const dlg = p.locator('.fb-launch');
        await dlg.waitFor();
        await dlg.locator('.x-stage').first().waitFor();
        expect(await dlg.locator('h2').textContent()).toMatch(/^Run Spec to tested change\s*v1 · ship 0\.1\.0 · #ef3671c8$/);
        await dlg.locator('.x-stage').first().waitFor();
        expect(stub.st.plans[0]).toMatchObject({ project: project(), workflow: 'ship', version: 1, folder: '/w/app' });
        // ADR-0048: a run never writes the repository, so its harness, its branch and its changes stop nothing
        // FLOW-76: the rows are drawn at once (recent first, then by name) and each fills in as its git answers
        await p.waitForFunction(() => document.querySelectorAll('.fb-launch .x-folder[aria-busy="true"]').length === 0);
        expect(await dlg.locator('.x-folder').allTextContents()).toEqual(['appRecentRuns from main', 'notesNot a git repository', 'oldRuns from flowbench/ship-1', 'siteRuns from main']);
        expect(await dlg.locator('.x-folder', { hasText: 'notes' }).isDisabled()).toBe(true);
        // ADR-0048 item 4: the dialog does not make a folder a repository; the row says why it cannot run
        expect(await dlg.locator('.x-ffix button').count()).toBe(0);
        // its fix says what to do, with the button that does it here (QA P5-4)
        const notes = dlg.locator('.x-fwrap', { hasText: 'notes' });
        expect(await notes.locator('.x-said').textContent()).toContain('git init in that folder');
        expect(await notes.locator('.x-said button').allTextContents()).toEqual(['Look again']);
        expect(await dlg.locator('.x-stage .x-n').allTextContents()).toEqual(['Compile', 'Agents ready', 'Check', 'Start']);
        // nothing is written: no list of files to confirm, the start says where the harness goes
        expect(await dlg.locator('.x-confirm').count()).toBe(0);
        expect(await dlg.locator('.x-stage').nth(3).locator('.x-line').textContent()).toBe('Starts /ship on a new branch · the harness laid on its branch (14 files)');
        const primary = dlg.locator('footer .fb-btn.is-primary');
        expect(await primary.textContent()).toBe('Run');
        await dlg.locator('textarea').fill('Add a dark mode');
        if (width === 1440) {
          await bothThemes(p, 'runs-dialog');
          await shot(p, 'runs-dialog');
        }

        // a failed stage: it shows its fix with the button that does it (QA P5-4); the primary becomes Look again
        await primary.click();
        await dlg.locator('.x-stage.is-failed').waitFor();
        expect(stub.st.launches[0]).toMatchObject({ token: 't1', inputs: { request: 'Add a dark mode' }, command: '/ship' });
        expect(await dlg.locator('.x-stage.is-failed .x-fix').textContent()).toBe('Check that FlowBench is running.');
        expect(await dlg.locator('.x-stage.is-failed .x-sfix button').allTextContents()).toEqual(['Look again']);
        expect(await primary.textContent()).toBe('Look again');
        if (width === 1440) await bothThemes(p, 'runs-dialog-failed');
        await dlg.locator('.x-stage.is-failed .x-sfix button').click();
        await dlg.locator('.x-stage.is-failed').waitFor({ state: 'detached' });
        expect(stub.st.plans.length).toBe(2);
        expect(await primary.textContent()).toBe('Run');
        // picking the same repository again checks it again (QA P9-1)
        await dlg.locator('.x-folder[aria-checked="true"]').click();
        await p.waitForFunction(() => document.querySelector('.fb-launch .x-folder[aria-checked="true"]') !== null);
        await expect.poll(() => stub.st.plans.length).toBe(3);
        await dlg.locator('.x-stage').first().waitFor();
        await primary.click();

        // started: the run page, in the project
        await p.waitForURL(`**#/p/${project()}/runs/${RID}`);
        await p.locator('section.fb-needs.is-gate').waitFor();
        expect(stub.st.launches[1]).toMatchObject({ token: 't3' });
        // the run as a plan at every width: the gate that asks is in its open phase, saying so
        await p.locator('[data-run-graph]').waitFor();
        // the step that asks is selected; the list and the graph say it needs you
        expect(await p.locator('.fb-rtree .x-step[data-key="ship.approve-spec"] .x-tag').textContent()).toBe('you decide');
        expect(await p.locator('.fb-rband .fb-runcanvas .fb-block.rs-needs-you').count()).toBe(1);
      } finally {
        await browser.close();
      }
      expect(errors).toEqual([]);
    });
  }

  it('Runs in the project: an old link lands there, the empty state, the badge, a gate card answered', async () => {
    const errors: string[] = [];
    const { browser, p, gw, project } = await runsPage(1440, 'light', errors);
    try {
      // the old unscoped link means the open project's Runs
      await p.goto(base + '#/runs');
      await p.getByText('No runs yet. Press Run to start one.').waitFor();
      await p.waitForURL(`**#/p/${project()}/runs`);
      // Runs sits in the first group with Home and Library; no row elsewhere; no badge at 0
      expect(await p.locator('.fb-sb .x-group').first().locator('.x-item .x-t').allTextContents()).toEqual(['Home', 'Library', 'Runs']);
      // the Inbox (every project's requests) sits above the project's places; no badge at 0
      expect(await p.locator('.fb-sb .fb-inboxrow .x-t').textContent()).toBe('Inbox');
      expect(await p.locator('.fb-inboxrow .x-badge').count()).toBe(0);
      // one way to start a run: Run in the header (one workflow here, so it opens the dialog), no workflow × repo rows
      expect(await p.locator('.fb-runs .fb-btn.is-primary').allTextContents()).toEqual(['Run']);
      await look(p, { path: join(WEB_SHOTS, 'runs-empty.png') });

      // a run of this project that needs you: the row says it, the Inbox counts it
      const r = await engineRun({ runId: RID, project: project(), minutesAgo: 40, worker: holdPlan });
      gw.runs.push(r);
      await p.reload();
      const row = p.locator('.fb-runrow');
      await row.first().waitFor();
      expect(await row.count()).toBe(1);
      expect(await row.textContent()).toContain('Needs you');
      await p.locator('.fb-inboxrow .x-badge').waitFor();
      expect(await p.locator('.fb-inboxrow .x-badge').textContent()).toBe('1');
      expect(await row.first().getAttribute('href')).toBe(`#/p/${project()}/runs/${RID}`);
      await bothThemes(p, 'runs-list');
      await bothThemes(p, 'runs-sidebar', { x: 0, y: 0, width: 280, height: 360 });
      await shot(p, 'runs-list');

      // the Inbox: project › run › request; a request opens its own card on the run page, focused
      await p.locator('.fb-inboxrow > button').click();
      const inbox = p.locator('.fb-inbox');
      await inbox.waitFor();
      expect(await inbox.locator('.x-req .x-head').allTextContents()).toEqual(['Approve spec · you decide']);
      await shot(p, 'runs-inbox');
      await inbox.locator('.x-req', { hasText: 'Approve spec' }).click();
      await p.waitForURL(new RegExp(`/runs/${RID}/item/`));
      await inbox.waitFor({ state: 'detached' });
      await p.waitForFunction(() => document.activeElement?.matches('section.fb-needs.is-gate'));
      await p.goBack();

      // the run page: the gate card, one primary on the view
      await row.first().click();
      const card = p.locator('section.fb-needs.is-gate');
      await card.waitFor();
      expect(await p.locator('section.fb-needs').count()).toBe(1);
      expect(await p.locator('.fb-btn.is-primary').locator('.x-bl').allTextContents()).toEqual(['Approve']);
      await shot(p, 'runs-gate');

      // answer it: it goes to the engine as its answer command, and the card collapses to one line with the outcome
      const item = asked(r, 'gate');
      await card.getByRole('button', { name: 'Approve' }).click();
      // The collapsed line shows only while the gate is still the selected step: the engine here
      // answers Plan's work at once, so the run can move the selection on before that line is ever
      // drawn. Wait for what lasts (the command, the open card gone), then select the gate again.
      await expect.poll(() => gw.commands).toEqual([{ runId: RID, type: 'answer', body: { item, answer: 'approve' } }]);
      // the run moves on to Plan; the gate, selected again, keeps its one line
      await p.locator('section.fb-needs').waitFor({ state: 'detached' });
      await p.locator('.fb-rtree .x-step[data-key="ship.approve-spec"] > .x-row').click();
      const done = p.locator('.fb-needs.is-done');
      await done.waitFor();
      expect(await done.textContent()).toContain('Approved by you');
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('Run history', () => {
  /** Six runs over 40 days, in each state the engine gives; #n is not on the engine's runs yet (docs/cutover-spec.md §5). */
  const history = async (project: string, now: number): Promise<EngineRun[]> => {
    const ago = (min: number) => (Date.now() - now) / 60_000 + min;
    const ended: Worker = () => undefined;
    const runs: EngineRun[] = [];
    const R = async (id: string, title: string, min: number, worker?: Worker, more: { restartOf?: string } = {}) => {
      const r = await engineRun({ runId: id, project, minutesAgo: ago(min), inputs: { request: title }, ...(worker ? { worker } : {}), ...more });
      runs.push(r);
      return r;
    };
    await R('h-6', 'Add dark mode to Settings', 30);
    const five = await R('h-5', 'Export reports as CSV', 90, holdPlan, { restartOf: 'h-3' });
    await five.run.answer({ item: asked(five, 'gate'), answer: 'approve', by: 'e2e' });
    await five.settle();
    for (const [id, title, min] of [['h-4', 'Fix the login redirect loop', 60 * 5], ['h-1', 'Rename the billing module', 60 * 24 * 40]] as const) {
      const r = await R(id, title, min, ended);
      await r.run.answer({ item: asked(r, 'gate'), answer: 'approve', by: 'e2e' });
      await r.settle();
      await r.run.answer({ item: asked(r, 'gate'), answer: 'approve', by: 'e2e' });
      await r.settle();
    }
    const three = await R('h-3', 'Export reports as CSV', 60 * 26);
    await three.run.abandon({ why: 'Restarted from scratch', by: 'e2e' });
    await three.settle();
    const two = await R('h-2', 'Paginate the audit log', 60 * 30);
    await two.run.abandon({ why: 'Tests pass? failed: 2 of 412 tests', by: 'e2e' });
    await two.settle();
    return runs;
  };

  for (const width of [1440, 390]) {
    it(`at ${width} px: grouped by day, named by title, searched by state and words, restarted`, async () => {
      const errors: string[] = [];
      const { browser, p, gw, project } = await runsPage(width, 'light', errors);
      // the day groups follow the clock: just after midnight, runs from 90 min ago are yesterday's,
      // so before 08:00 the fixture's "now" is 08:00 today (every run still lands where it should)
      const morning = new Date();
      morning.setHours(8, 0, 0, 0);
      const now = Math.max(Date.now(), morning.getTime());
      try {
        gw.runs.push(...(await history(project(), now)));
        gw.onStart = (body) => engineRun({ runId: 'h-7', project: project(), minutesAgo: 0, restartOf: String(body['restartOf']), worker: holdPlan });
        await p.goto(`${base}#/p/${project()}/runs`);
        const rows = p.locator('.fb-runrow');
        await rows.first().waitFor();
        // needs you first, then the day groups
        const days = await p.locator('.fb-rhist .x-day').allTextContents();
        expect(days.slice(0, 2)).toEqual(['Needs you', 'Today']);
        expect(days).toContain('Yesterday');
        expect(await rows.first().locator('.x-t').textContent()).toBe('Add dark mode to Settings');
        expect(await p.locator('.fb-runrow', { hasText: 'Fix the login' }).first().locator('.x-sub').textContent()).toBe('Spec to tested changeapp');
        if (width === 1440) {
          await bothThemes(p, 'runs-history');
          await shot(p, 'runs-history');
        } else await look(p, { path: join(WEB_SHOTS, 'runs-history-390.png') });

        // the state filter and the words: searched over the runs the page holds (docs/cutover-spec.md §5)
        // (the State switch has no Abandoned; the box's own is: words reach that state)
        await p.locator('.fb-rfind input').fill('is:abandoned audit');
        await p.locator('.fb-rcount', { hasText: '1 run' }).waitFor();
        expect(await rows.count()).toBe(1);
        expect(await rows.first().locator('.x-t').textContent()).toBe('Paginate the audit log');
        if (width === 1440) await bothThemes(p, 'runs-search');
        await p.locator('.fb-rfind input').fill('nothing like it');
        await p.getByText('No run matches.').waitFor();
        await p.getByRole('button', { name: 'Clear the search' }).click();
        await p.locator('.fb-runrow', { hasText: 'Rename the billing' }).waitFor();
        // Delete an ended run: the dialog says what goes, the branch stays unless ticked, then it leaves the list
        const li1 = p.locator('.fb-runli', { hasText: 'Rename the billing module' });
        await li1.hover();
        await li1.getByRole('button', { name: /More for/ }).click();
        await p.getByRole('menuitem', { name: 'Delete…' }).click();
        const del = p.locator('.fb-rdlg', { has: p.locator('h2', { hasText: /^Delete / }) });
        await del.getByRole('button', { name: 'Delete run' }).click();
        await li1.waitFor({ state: 'detached', timeout: 15_000 });
        expect(gw.runs.some((r) => r.runId === 'h-1')).toBe(false);

        // Restart from scratch: one confirm, then the new run opens; it starts the same version and inputs again, linked
        const li2 = p.locator('.fb-runli', { hasText: 'Paginate the audit log' });
        await li2.hover();
        await li2.getByRole('button', { name: /More for/ }).click();
        await p.getByRole('menuitem', { name: 'Restart from scratch…' }).click();
        await p.locator('.fb-rdlg h2', { hasText: 'Restart from scratch?' }).waitFor();
        if (width === 1440) await shot(p, 'runs-restart');
        await p.locator('.fb-rdlg').getByRole('button', { name: 'Restart' }).click();
        await p.waitForURL(`**#/p/${project()}/runs/h-7`);
        expect(gw.starts).toEqual([expect.objectContaining({ project: project(), version: 1, restartOf: 'h-2', inputs: { request: 'Paginate the audit log' } })]);
      } finally {
        await browser.close();
      }
      expect(errors).toEqual([]);
    });
  }
});

const shot = (p: PW, name: string) => look(p, { path: join(SHOTS, `1440-${name}.png`) });
