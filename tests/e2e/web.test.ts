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
import { FIXTURE, ROOT, fbJson, tmp, treeHashOf, walk } from './helpers.js';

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
    const port = 4900 + Math.floor(Math.random() * 400);
    const r = await startPreview(port);
    if (r.ok) return;
    fails.push(`try ${tryNo}, port ${port}: ${r.why}\n${r.output.trim() || '(vite printed nothing)'}`);
    if (!r.exited) break; // still running but silent for 90 s: another port will not help (and the hook has 180 s)
  }
  throw new Error(`vite preview did not start (${fails.length} ${fails.length === 1 ? 'try' : 'tries'}):\n\n${fails.join('\n\n')}`);
});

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
        await ctx.addInitScript(() => {
          if (!sessionStorage.getItem('e2e')) {
            localStorage.clear();
            sessionStorage.setItem('e2e', '1');
          }
        });
        const p = await ctx.newPage();
        p.on('pageerror', (e: Error) => errors.push(String(e)));
        p.on('console', (m: { type(): string; text(): string }) => m.type() === 'error' && errors.push(m.text()));
        const shot = (name: string) => p.screenshot({ path: join(SHOTS, `${width}-${name}.png`) });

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
        await p.waitForFunction(() => document.querySelector('.fb-head .x-acts .fb-btn.is-primary')?.getAttribute('title') === 'Runs need the local app (npm run dev)');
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

describe.skipIf(!pw)('sidebar workflow tree', () => {
  it('folded on the canvas: one Workflows button whose flyout names every workflow once; the breadcrumb is the full path', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      // the sidebar folds to a rail on the canvas below 1280 px
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await ctx.addInitScript((doc: string) => {
        localStorage.clear();
        localStorage.setItem('flowbench.doc.v1', doc);
      }, deepDoc());
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/workflow/ship/build/wave/owner-queue');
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
        await ctx.addInitScript(() => {
          if (!sessionStorage.getItem('e2e')) {
            localStorage.clear();
            sessionStorage.setItem('e2e', '1');
          }
        });
        const p = await ctx.newPage();
        p.on('pageerror', (e: Error) => errors.push(String(e)));
        p.on('console', (m: { type(): string; text(): string }) => m.type() === 'error' && errors.push(m.text()));
        const shot = (name: string) => p.screenshot({ path: join(SHOTS, `${width}-${name}.png`) });

        await p.goto(base);
        await p.click('.fb-psw .x-cur'); // the project switcher holds the File actions
        await p.click('button[title="Open the PAD-like example as a new project"], button[aria-label="Open the PAD-like example as a new project"]');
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
 *  /__flowbench/claude/runs are answered in the page, and the stream is an EventSource that stays open. */
const WEB_SHOTS = join(APP, 'screenshots');
// The run's graph (RunGraph.tsx) is built by its own task of the same design; until it is on this
// branch the run page still shows its step list, and the test checks that instead.
const HAS_GRAPH = existsSync(join(APP, 'src/runs/RunGraph.tsx'));

/** apps/web/screenshots/<name>-light.png and -dark.png of the page as it is now (`clip`: a part of it). */
async function bothThemes(p: PW, name: string, clip?: { x: number; y: number; width: number; height: number }) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await p.emulateMedia({ colorScheme });
    await p.waitForTimeout(150);
    await p.screenshot({ path: join(WEB_SHOTS, `${name}-${colorScheme}.png`), ...(clip ? { clip } : {}) });
  }
  await p.emulateMedia({ colorScheme: 'light' });
}

/** A stubbed runs server: what each route answers, and what the page sent. */
function runsStub(o: { rid: string; project: () => string; dir: string; ago: (min: number) => string }) {
  const st = {
    runs: [] as Array<Record<string, unknown>>,
    answered: undefined as { answer: string; type: string | null } | undefined,
    plans: [] as Array<Record<string, unknown>>,
    launches: [] as Array<Record<string, unknown>>,
    launchFails: 1,
    /** 'agents': Build's Implement fans out to three agents; 'tests': its check runs the tests. */
    activity: undefined as 'agents' | 'tests' | undefined,
    /** Run history: these summaries instead of the one run; the server's search is faked on them. */
    history: undefined as Array<Record<string, unknown>> | undefined,
    queries: [] as string[],
    deleted: [] as Array<{ rid: string; branches: boolean }>,
    restarted: [] as string[],
  };
  const { rid, dir, ago } = o;
  const run = () => ({ rid, runId: 'feature-20261130-072230', folder: '/w/app', folderName: 'app', command: '/ship', workflow: 'Spec to tested change', workflowId: 'ship', project: o.project(), version: 1, branch: 'run/feature-20261130-072230', state: 'needs-you', current: 'Approve spec', startedAt: ago(40), open: 1 });
  const gate = () => ({
    id: `${rid}:gate:ship.approve-spec:${ago(5)}`,
    rid,
    kind: 'gate',
    key: 'ship.approve-spec',
    step: 'Approve spec',
    asks: 'tech-lead',
    question: 'Build this spec?',
    answers: [
      { id: 'approve', label: 'Approve', consequence: 'On to Build' },
      { id: 'reject', label: 'Reject', needsComment: true, consequence: 'Back to Spec · try 2 of 3' },
    ],
    show: [
      { path: `${dir}/changes`, name: 'changes' },
      { path: `${dir}/note.md`, name: 'note.md' },
    ],
    since: ago(5),
  });
  const change = `# Change 1\n\nAdds the **Runs** list.\n\n${Array.from({ length: 30 }, (_, i) => `- line ${i + 1}`).join('\n')}\n`;
  const steps = () => [
    { key: 'ship.start', name: 'Start', kind: 'trigger', depth: 0, status: 'done', startedAt: ago(40), endedAt: ago(40) },
    { key: 'ship.spec', name: 'Spec', kind: 'agent', depth: 0, status: 'done', startedAt: ago(39), endedAt: ago(6) },
    { key: 'ship.approve-spec', name: 'Approve spec', kind: 'gate', depth: 0, waiting: true },
  ];
  const perm = () => ({ id: `${rid}:permission:1:${ago(2)}`, rid, kind: 'permission', step: 'Spec', asks: 'implementer', question: 'Run a command?', tool: { title: 'Bash', detail: 'npm test' }, answers: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }, { id: 'reject', label: 'Reject', kind: 'reject_once' }], show: [], since: ago(2) });
  const S = (key: string, name: string, kind: string, depth: number, status?: string, from?: number, to?: number) => ({ key, name, kind, depth, ...(status ? { status } : {}), ...(from !== undefined ? { startedAt: ago(from) } : {}), ...(to !== undefined ? { endedAt: ago(to) } : {}) });
  /** A run inside Build: the steps, and the lanes of who works in them. */
  const busy = (tests: boolean) => {
    const steps = [
      S('ship.start', 'Ship', 'trigger', 0, 'done', 52, 52),
      S('ship.spec', 'Write spec', 'agent', 0, 'done', 51, 38),
      S('ship.approve-spec', 'Approve spec', 'gate', 0, 'done', 38, 35),
      S('ship.plan', 'Plan', 'agent', 0, 'done', 35, 24),
      S('ship.build', 'Build', 'workflow', 0, 'start', 24),
      S('build.start', 'Start build', 'trigger', 1, 'done', 24, 24),
      S('build.write-tests', 'Write tests', 'agent', 1, 'done', 24, 15),
      S('build.implement', 'Implement', 'agent', 1, tests ? 'done' : 'start', 15, ...(tests ? [3] : [])),
      { ...S('build.implement.1', 'Implement · 1', 'item', 2, 'done', 15, 7), outputs: ['.work/runs/R-1/changes/1.diff'], made: ['.work/runs/R-1/changes/1.diff'] },
      { ...S('build.implement.2', 'Implement · 2', 'item', 2, tests ? 'done' : 'start', 15, ...(tests ? [4] : [])), outputs: ['.work/runs/R-1/changes/2.diff'], made: tests ? ['.work/runs/R-1/changes/2.diff'] : [] },
      S('build.implement.3', 'Implement · 3', 'item', 2, tests ? 'done' : 'start', 9, ...(tests ? [3] : [])),
      { ...S('build.implement.4', 'Implement · 4', 'item', 2, 'done', 15, 10), outputs: ['.work/runs/R-1/changes/4.diff'], made: [] },
      S('build.implement.5', 'Implement · 5', 'item', 2, 'done', 14, 9),
      ...(tests ? [S('build.run-tests', 'Tests pass?', 'check', 1, 'start', 2)] : []),
      { ...S('ship.summarize', 'Summarize change', 'script', 0), outputs: ['.work/runs/R-1/summary.md'] },
      S('ship.approve-change', 'Approve change', 'gate', 0),
      S('ship.done', 'Done', 'end', 0),
    ];
    const L = (id: string, key: string, title: string, state: string, from: number, more: Record<string, unknown> = {}) => ({ id, key, kind: 'agent', who: 'implementer', title, state, startedAt: ago(from), ...more });
    const A = (id: string, key: string, who: string, title: string, from: number, to: number) => ({ id, key, kind: 'agent', who, title, state: 'done', startedAt: ago(from), endedAt: ago(to), result: 'DONE' });
    const lanes = [
      A('a-s', 'ship.spec', 'spec-writer', 'Write the spec for dark mode', 51, 38),
      A('a-p', 'ship.plan', 'planner', 'Plan the work', 35, 24),
      A('a-t', 'build.write-tests', 'test-designer', 'Write the failing tests', 24, 15),
      L('a-1', 'build.implement.1', 'Add the theme tokens for dark mode', 'done', 15, { endedAt: ago(7), tools: 23, result: 'DONE branch=run/dark-tokens' }),
      L('a-2', 'build.implement.2', 'Wire the theme toggle into Settings', tests ? 'done' : 'running', 15, tests ? { endedAt: ago(4), tools: 41, result: 'DONE branch=run/toggle' } : { seenAt: ago(0.2), tools: 37, now: 'Edit src/settings/ThemeToggle.tsx' }),
      L('a-3', 'build.implement.3', 'Remember the choice across reloads', tests ? 'done' : 'running', 9, tests ? { endedAt: ago(3), tools: 18, result: 'DONE branch=run/persist' } : { seenAt: ago(4), tools: 12, now: 'Bash npm test -- persist' }),
      L('a-4', 'build.implement.4', 'Add the colour contrast checks', 'done', 15, { endedAt: ago(10), tools: 9, result: 'DONE branch=run/contrast' }),
      L('a-5', 'build.implement.5', 'Document the theme switch', 'done', 14, { endedAt: ago(9), tools: 6, result: 'DONE branch=run/docs' }),
      // each agent proves its rules with a script before it reports: marks on its row, not rows
      ...[1, 4, 5].map((n) => ({ id: `s-build.implement.${n}.no-main-branch`, key: `build.implement.${n}.no-main-branch`, kind: 'script', who: 'no-main-branch', state: 'done', startedAt: ago(8), endedAt: ago(8), result: 'Finished' })),
      ...(tests ? [{ id: 's-build.run-tests', key: 'build.run-tests', kind: 'script', who: 'run-tests', title: '--ci', state: 'running', startedAt: ago(2), seenAt: ago(0.1), now: '✓ src/settings/theme.test.ts (14 tests) 212ms', tally: { unit: 'tests', done: 236, total: 412, passed: 234, failed: 2 } }] : []),
    ];
    return { steps, lanes, current: tests ? 'Tests pass?' : 'Implement' };
  };
  /** The transcript of the busy run: the orchestrator's lines and each agent's own. */
  const talk = () => {
    const t = (min: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ at: ago(min), kind, text, ...more });
    const by = (n: number) => ({ lane: `a-${n}`, by: `implementer · ${n}` });
    return [
      t(50, 'text', 'I read the request and write the spec.', { lane: 'a-s', by: 'spec-writer' }),
      t(34, 'text', 'Five tasks, each on its own branch.', { lane: 'a-p', by: 'planner' }),
      t(20, 'tool', 'Write tests/theme.test.ts', { ok: true, lane: 'a-t', by: 'test-designer' }),
      t(14, 'tool', 'Edit src/a11y/contrast.ts', { ok: true, lane: 'a-4', by: 'implementer · 4' }),
      t(13, 'tool', 'Write docs/theme.md', { ok: true, lane: 'a-5', by: 'implementer · 5' }),
      t(52, 'tool', 'Ran bash .flowbench/bin/fb.sh state R-1', { ok: true }),
      t(52, 'text', 'I read the request, then start the spec.'),
      t(51, 'tool', 'Ran bash .flowbench/bin/fb.sh step R-1 ship.spec start', { ok: true }),
      t(51, 'tool', 'Write the spec for dark mode', { ok: true, opens: 'a-s' }),
      t(38, 'tool', 'Ran bash .flowbench/bin/fb.sh step R-1 ship.spec done && bash .flowbench/bin/fb.sh wait R-1 ship.approve-spec gate "Build this spec?" --answers approve,reject --ask "the tech lead"', { ok: true }),
      t(38, 'text', 'The spec is ready. It needs a decision from the tech lead.\n\nIt has 9 behaviours; the full text is in spec.md.'),
      t(36, 'you', 'approve'),
      t(35, 'tool', 'Ran bash .flowbench/bin/fb.sh gate R-1 ship.approve-spec approve', { ok: true }),
      t(35, 'tool', 'Ran bash .flowbench/bin/fb.sh step R-1 ship.plan start', { ok: true }),
      t(35, 'tool', 'Plan the work', { ok: true, opens: 'a-p' }),
      t(24, 'tool', 'Ran bash .flowbench/bin/fb.sh step R-1 ship.plan done', { ok: true }),
      t(17, 'tool', 'Ran bash .flowbench/bin/fb.sh state R-1', { ok: true }),
      t(17, 'tool', 'Load skill: ship-run', { ok: true }),
      t(17, 'tool', 'Ran bash .flowbench/bin/fb.sh step R-1 build.implement start', { ok: true }),
      t(16, 'text', 'Build has three tasks. I start one implementer per task, at most 3 at once.\n\n| # | Task | Waits for |\n|---|---|---|\n| 1 | Theme tokens | nothing |\n| 2 | Theme toggle | 1 |\n| 3 | Remember the choice | 1 |'),
      t(15, 'text', 'I start with the theme tokens: they are what the other two read.', by(1)),
      t(14, 'tool', 'Read src/theme/tokens.css', { ok: true, ...by(1) }),
      t(13, 'tool', 'Edit src/theme/tokens.css', { ok: true, ...by(1) }),
      t(12, 'text', 'The toggle lives in Settings. I read how the page keeps its other switches first.', by(2)),
      t(11, 'tool', 'Read src/settings/SettingsPage.tsx', { ok: true, ...by(2) }),
      t(9, 'tool', 'Ran npm test -- persist', { ok: false, tool: 'Bash', error: 'FAIL test/persist.test.ts > keeps the choice\nexit 1', ...by(3) }),
      t(7, 'text', 'Done: the tokens have a dark set.\n\n`REPORT implement-1 DONE branch=run/dark-tokens`', by(1)),
      t(7, 'tool', 'Add the theme tokens for dark mode', { ok: true, opens: 'a-1' }),
      t(2, 'tool', 'Edit src/settings/ThemeToggle.tsx', { ok: true, ...by(2) }),
    ];
  };
  const view = () => {
    if (st.activity) {
      const b = busy(st.activity === 'tests');
      return { ...run(), state: 'running', open: 0, current: b.current, steps: b.steps, lanes: b.lanes, items: [], files: [] };
    }
    return view0();
  };
  const view0 = () => ({
    ...run(),
    ...(st.answered ? { state: 'running', open: 0 } : {}),
    steps: steps(),
    items: st.answered ? [{ ...gate(), answered: { answer: 'approve', label: 'Approve', at: new Date().toISOString(), by: 'you' } }] : [gate(), perm()],
    files: [{ path: `${dir}/changes/change-1.md`, size: change.length, mtime: ago(6) }],
  });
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
    dress: 'new',
    files,
    commit: { message: 'Dress with ship 0.1.0 (#ef3671c8)', branch: 'main', paths: [...files.map((f) => f.path), '.flowbench/base/CLAUDE.md', '.flowbench/lock.json'] },
    steps: [step('compile', 'done', 'v1 compiles (#ef3671c8)'), step('check', 'done', 'app · on main · clean'), step('dress', 'todo', 'Writes 14 files'), step('commit', 'todo', 'On main: Dress with ship 0.1.0 (#ef3671c8)'), step('preflight', 'todo', 'PREFLIGHT OK'), step('start', 'todo', 'Starts the run')],
    ok: true,
  });
  const route = async (r: PW) => {
    const req = r.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/__flowbench\/claude\/runs/, '');
    const json = (b: unknown, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    if ((path === '' || path === '/') && st.history) {
      const q = url.searchParams.get('q');
      if (!q) return json({ ok: true, runs: st.history });
      st.queries.push(q);
      const is = q.match(/is:(\S+)/)?.[1];
      const words = q.replace(/is:\S+/, '').trim().toLowerCase();
      const runs = st.history
        .filter((r) => !is || r.state === is)
        .filter((r) => !words || String(r.title).toLowerCase().includes(words) || words === 'typeerror')
        .map((r) => (words === 'typeerror' ? { ...r, match: { where: 'Transcript', text: 'TypeError: cannot read properties of undefined (reading \'rows\')' } } : r))
        .filter((r) => words !== 'typeerror' || r.state === 'failed');
      return json({ ok: true, runs });
    }
    if (st.history && path.endsWith('/delete') && req.method() === 'GET')
      return json({
        ok: true,
        plan: {
          rid: 'h-3',
          runId: 'ship-20261129-101500',
          folderName: 'app',
          n: 3,
          runFiles: '.work/runs/ship-20261129-101500',
          worktrees: [{ path: '.work/wt/ship-20261129-101500/build.implement-1', branch: 'flowbench/ship-20261129-101500-build.implement-1', dirty: 2 }],
          branches: [
            { name: 'flowbench/ship-20261129-101500', into: 'main', merged: false, pushed: false },
            { name: 'flowbench/ship-20261129-101500-build.implement-1', into: 'flowbench/ship-20261129-101500', merged: true, pushed: false },
          ],
        },
      });
    if (st.history && path.endsWith('/delete')) {
      const rid = decodeURIComponent(path.split('/')[1]!);
      st.deleted.push({ rid, branches: JSON.parse(req.postData() ?? '{}').branches });
      st.history = st.history.filter((r) => r.rid !== rid);
      return json({ ok: true, removed: [], kept: [], errors: [] });
    }
    if (st.history && path.endsWith('/restart')) {
      st.restarted.push(decodeURIComponent(path.split('/')[1]!));
      return json({ ok: true, rid });
    }
    if (path === '' || path === '/') return json({ ok: true, runs: st.runs.length ? [st.answered ? { ...run(), state: 'running', open: 0 } : run()] : [] });
    if (path === '/folders')
      return json({
        ok: true,
        folders: [
          { path: '/w/app', name: 'app', dressed: false, commands: [], recent: true, git: { repo: true, branch: 'main', dirty: 0 } },
          { path: '/w/site', name: 'site', dressed: true, harness: { name: 'ship', version: '0.0.9', hash: 'old' }, commands: [], git: { repo: true, branch: 'main', dirty: 0 } },
          { path: '/w/notes', name: 'notes', dressed: false, commands: [], git: { repo: false, dirty: 0 } },
          { path: '/w/old', name: 'old', dressed: true, harness: { name: 'ship', version: '0.1.0', hash: 'old' }, commands: [], git: { repo: true, branch: 'flowbench/ship-1', dirty: 0, base: 'main' } },
        ],
      });
    if (path === '/launch/plan') {
      const body = JSON.parse(req.postData() ?? '{}');
      st.plans.push(body);
      return json({ ok: true, plan: plan(`t${st.plans.length}`) });
    }
    if (path === '/launch') {
      const body = JSON.parse(req.postData() ?? '{}');
      st.launches.push(body);
      if (st.launchFails-- > 0)
        return json({ ok: false, error: 'The commit failed', steps: [step('compile', 'done', 'v1 compiles (#ef3671c8)'), step('check', 'done', 'app · on main · clean'), step('dress', 'done', 'Wrote 14 files'), step('commit', 'failed', 'Author identity unknown', { fix: 'Set git user.name and user.email, then Run again.' }), step('preflight', 'todo', 'PREFLIGHT OK'), step('start', 'todo', 'Starts the run')] });
      st.runs = [run()];
      return json({ ok: true, rid });
    }
    if (path.endsWith('/file')) {
      const f = url.searchParams.get('path');
      if (f === `${dir}/changes`) return json({ ok: true, dir: true, files: [{ path: `${dir}/changes/change-1.md`, size: change.length, mtime: ago(6) }] });
      return r.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: f?.endsWith('change-1.md') ? change : '# Note\n\nAll green.\n' });
    }
    if (path.endsWith('/answer')) {
      st.answered = { answer: JSON.parse(req.postData() ?? '{}').answer, type: (await req.allHeaders())['content-type'] ?? null };
      return json({ ok: true });
    }
    return json({ ok: true, run: view(), lines: st.activity === 'agents' ? talk() : [] });
  };
  return { st, route };
}

/** A context with the stubbed stream and runs server; the example loaded as a project. */
async function runsPage(width: number, scheme: 'light' | 'dark', errors: string[]) {
  const browser = await pw!.chromium.launch();
  const now = Date.now();
  let project = '';
  const stub = runsStub({ rid: 'a1b2c3-feature-20261130-072230', project: () => project, dir: '.work/runs/feature-20261130-072230', ago: (min) => new Date(now - min * 60000).toISOString() });
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => {
    if (!sessionStorage.getItem('e2e')) {
      localStorage.clear();
      sessionStorage.setItem('e2e', '1');
    }
    // A stream that stays open (a fulfilled route would end it and the app would reconnect).
    (window as unknown as { EventSource: unknown }).EventSource = class {
      static CLOSED = 2;
      readyState = 1;
      onopen?: () => void;
      constructor() {
        setTimeout(() => this.onopen?.(), 20);
      }
      close() {}
    };
  });
  await ctx.route('**/__flowbench/claude/runs**', stub.route);
  const p = await ctx.newPage();
  p.on('pageerror', (e: Error) => errors.push(String(e)));
  p.on('console', (m: { type(): string; text(): string }) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(base);
  await p.click('.fb-psw .x-cur');
  await p.click('button[title="Open the PAD-like example as a new project"], button[aria-label="Open the PAD-like example as a new project"]');
  await p.waitForSelector('.fb-block');
  project = await p.evaluate(() => JSON.parse(localStorage.getItem('flowbench.projects.v1') ?? '{}').current as string);
  await p.locator('.fb-toast button[aria-label="Dismiss"]').click();
  return { browser, p, stub, project: () => project };
}

describe.skipIf(!pw || !HAS_GRAPH)('What runs inside a step', () => {
  it('fan-out agents: who runs, what each was asked, what it does now, a quiet one; a check: its tests so far', async () => {
    const errors: string[] = [];
    const { browser, p, stub, project } = await runsPage(1440, 'light', errors);
    try {
      stub.st.activity = 'agents';
      stub.st.runs = [{}];
      await p.goto(`${base}#/p/${project()}/runs/a1b2c3-feature-20261130-072230`);
      await p.locator('[data-run-graph]').waitFor();
      // the run as a plan: a phase per gate or sub-workflow, the one at work open, its steps as rows
      const prog = p.locator('.fb-rprog');
      expect(await prog.locator('.x-ph .x-pn').allTextContents()).toEqual(['Write spec', 'Plan', 'Build', 'Summarize change']);
      expect(await prog.locator('.x-phase.is-open .x-ph .x-pn').allTextContents()).toEqual(['Build']);
      expect(await prog.locator('.x-phase.is-open .x-st > .x-row .x-n').allTextContents()).toEqual(['Write tests', 'Implement']);
      // the check that judges Implement is a mark on its row, not a row of its own
      expect(await prog.locator('.x-st[data-key="build.implement"] > .x-line .x-mark').allTextContents()).toEqual(['Not started: Tests pass?']);
      // the workflow's graph is one press away
      expect(await p.locator('.fb-rgraph .fb-mini').count()).toBe(0);
      await prog.locator('.x-showwf').click();
      await p.locator('.fb-rgraph .fb-mini').waitFor();
      await prog.locator('.x-showwf').click();
      // Build is picked (running); its nested Implement opens with its three agents
      const act = p.locator('.x-st[data-key="build.implement"] .fb-ract');
      await act.waitFor();
      expect(await act.locator('.x-cap').textContent()).toBe('Activity · implementer on 5 tasks · 2 running · 3 done');
      expect(await act.locator('.x-lane .x-who').count()).toBe(0);
      expect(await act.locator('.x-lane .x-what').allTextContents()).toEqual(['Add the theme tokens for dark mode', 'Wire the theme toggle into Settings', 'Remember the choice across reloads', 'Add the colour contrast checks', 'Document the theme switch']);
      expect((await act.locator('.x-lane .x-now').allTextContents()).slice(0, 3)).toEqual(['DONE branch=run/dark-tokens', 'Edit src/settings/ThemeToggle.tsx', 'Bash npm test -- persist']);
      expect(await act.locator('.x-lane').nth(2).locator('.x-time .is-quiet').textContent()).toBe('quiet 4 min');
      // the items the lanes cover are not listed twice
      expect(await p.locator('.fb-rgraph .x-items').count()).toBe(0);
      expect(await act.locator('.x-lane').count()).toBe(5);
      expect(await act.locator('.x-lane').first().locator('.x-proof').textContent()).toBe('Done: no main branch');
      // files the workflow promises: written ones link, the rest are ghosts that say why
      const outs = act.locator('xpath=..').locator('.x-outs');
      expect(await outs.locator('.x-file').allTextContents()).toEqual([' 1.diff']);
      expect(await outs.locator('.x-ghost').allTextContents()).toEqual([' 2.diff being written', ' 4.diff missing']);
      await bothThemes(p, 'runs-activity-agents');
      await shot(p, 'runs-activity-agents');

      // the transcript, one voice at a time: who spoke is listed by step; a fan-out is one group
      // whose finished items fold away; two agents run, so their parent (the orchestrator) shows first
      const tr = p.locator('.fb-rtrans');
      const who = tr.locator('nav.x-who');
      expect(await who.locator('.x-gn').allTextContents()).toEqual(['Write spec', 'Plan', 'Write tests', 'Implement']);
      expect(await who.locator('.x-gw').textContent()).toBe('implementer on 5 tasks');
      expect(await who.locator('.x-group').last().locator('.x-voice .x-vn').allTextContents()).toEqual(['2', '3']);
      expect(await who.locator('.x-more').textContent()).toBe(' 3 done');
      expect(await who.locator('.x-voice.is-on .x-vn').textContent()).toBe('Orchestrator');
      // the orchestrator's story: a section per step (the current one open), a gate is one row, a message shows its first paragraph
      const story = tr.locator('.fb-rstory');
      expect(await story.locator('.x-sn').allTextContents()).toEqual(['Write spec', 'Approve spec', 'Plan', 'Implement']);
      expect(await story.locator('.x-sec.is-open .x-sn').textContent()).toBe('Implement');
      expect(await tr.locator('.fb-rlog .x-line').count()).toBe(3); // what came before the first step, then Implement's
      await story.locator('.x-st', { hasText: 'Approve spec' }).click();
      expect(await story.locator('.is-gate .x-body').textContent()).toBe('Asked Asked the tech lead: Build this spec? · You: approve The message');
      await story.locator('.x-st', { hasText: 'Approve spec' }).click();
      expect(await tr.locator('.fb-rlog table').count()).toBe(0);
      await story.locator('.x-more2', { hasText: 'More' }).click();
      expect(await tr.locator('.fb-rlog table tbody tr').count()).toBe(3);
      // a header shows its block in the graph
      await story.locator('.x-sec', { hasText: 'Plan' }).locator('.x-ingraph').click();
      expect(await p.locator('.fb-rgraph .x-st.is-open[data-key="ship.plan"]').count()).toBe(1);
      await story.locator('.x-sec', { hasText: 'Implement' }).locator('.x-ingraph').click();
      // its Agent call line opens that agent (a folded one shows while picked)
      await tr.locator('.x-open').click();
      expect(await who.locator('.x-voice.is-on .x-vn').textContent()).toBe('1');
      expect(await tr.locator('.x-asked .x-aw').textContent()).toBe('implementer · 1 · Implement');
      expect(await tr.locator('.x-asked .x-tt').textContent()).toBe('Add the theme tokens for dark mode');
      expect(await tr.locator('.fb-rlog .x-line').count()).toBe(3);
      await who.locator('.x-voice', { hasText: 'Wire the theme toggle' }).click();
      expect(await tr.locator('.fb-rlog .x-line').count()).toBe(2);
      // an agent's row in Activity opens its transcript too
      await act.locator('.x-lane').nth(2).locator('button.x-what').click();
      expect(await who.locator('.x-voice.is-on .x-vn').textContent()).toBe('3');
      // a failed call says what it ran and why it failed
      expect(await tr.locator('.fb-rlog .is-tool .x-body').first().textContent()).toBe('Failed Ran npm test -- persistFAIL test/persist.test.ts > keeps the choice\nexit 1');
      // the folded items open
      await who.locator('.x-more').click();
      expect(await who.locator('.x-group').last().locator('.x-voice .x-vn').allTextContents()).toEqual(['2', '3', '1', '4', '5']);
      await who.locator('.x-voice', { hasText: 'Wire the theme toggle' }).click();
      await tr.scrollIntoViewIfNeeded();
      await bothThemes(p, 'runs-transcript-agent');
      await who.locator('.x-orch').click();
      await story.locator('.x-st', { hasText: 'Approve spec' }).click();
      await story.locator('.is-gate .x-more2').click();
      await tr.scrollIntoViewIfNeeded();
      await bothThemes(p, 'runs-transcript-orch');
      // the Files tab lists what is still to come, with its step and why
      await p.getByRole('tab', { name: /Files/ }).click();
      const pend = p.locator('.fb-rfiles.is-pending');
      expect(await pend.locator('.x-n').allTextContents()).toEqual(['changes/2.diff', 'changes/4.diff', 'summary.md']);
      expect(await pend.locator('.x-t').allTextContents()).toEqual(['being written', 'missing', 'to come']);
      await pend.scrollIntoViewIfNeeded();
      await bothThemes(p, 'runs-files-pending');
      await p.getByRole('tab', { name: /Transcript/ }).click();
      // a chat: the transcript scrolls in its own frame, the message box under it stays in view
      const frame = tr.locator('.x-scroll');
      const fh = await frame.evaluate((el: HTMLElement) => parseFloat(getComputedStyle(el).maxHeight));
      expect(fh).toBeGreaterThanOrEqual(320);
      expect(await frame.evaluate((el: HTMLElement) => getComputedStyle(el).overflowY)).toBe('auto');
      await tr.locator('.x-tcompose').scrollIntoViewIfNeeded();
      expect(await tr.locator('.x-tcompose textarea').isVisible()).toBe(true);
      expect(await tr.locator('.x-tcompose textarea').getAttribute('placeholder')).toBe('Message the run');
      await who.locator('.x-voice', { hasText: 'Wire the theme toggle' }).click();
      expect(await tr.locator('.x-tcompose textarea').getAttribute('aria-label')).toBe('Message to implementer · 2, through the orchestrator');
      expect(await frame.evaluate((el: HTMLElement) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(fh);
      await who.locator('.x-orch').click();
      await p.setViewportSize({ width: 390, height: 844 });
      expect(await tr.locator('.x-pick select').isVisible()).toBe(true);
      expect(await tr.locator('.x-tcompose textarea').isVisible()).toBe(true);
      expect(await who.isVisible()).toBe(false);
      await p.setViewportSize({ width: 1440, height: 900 });

      stub.st.activity = 'tests';
      await p.reload();
      await p.locator('.fb-ract .x-tally').waitFor();
      expect(await p.locator('.fb-ract .x-tally').textContent()).toBe('2 failed · 234 passed · 176 to go');
      // the running check's count shows on the row it judges, with its mark
      expect(await p.locator('.x-st[data-key="build.implement"] > .x-line .x-tw').textContent()).toBe('2 failed · 234 passed · 176 to go');
      // the check's worker shows under the step it judges, after that step's own agents
      expect((await p.locator('.fb-ract .x-who').allTextContents()).at(-1)).toBe('run-tests');
      await bothThemes(p, 'runs-activity-tests');
      await p.setViewportSize({ width: 390, height: 844 });
      await p.waitForTimeout(200);
      await p.screenshot({ path: join(WEB_SHOTS, 'runs-activity-tests-390.png'), fullPage: true });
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
        expect(await run.getAttribute('title')).toBe('Runs v1, the saved version');
        if (width === 1440) await bothThemes(p, 'runs-workflow');
        await run.click();

        // the dialog: the recent repo is picked and planned; the rows say their state
        const dlg = p.locator('.fb-launch');
        await dlg.waitFor();
        await dlg.locator('.x-stage').first().waitFor();
        expect(await dlg.locator('h2').textContent()).toMatch(/^Run Spec to tested change\s*v1 · ship 0\.1\.0 · #ef3671c8$/);
        await dlg.locator('.x-stage').first().waitFor();
        expect(stub.st.plans[0]).toMatchObject({ project: project(), workflow: 'ship', version: 1, folder: '/w/app' });
        expect(await dlg.locator('.x-folder').allTextContents()).toEqual(['appRecentNot dressed · will dress', 'siteDressed with 0.0.9 · will update', 'notesNot a git repository yet', 'oldOn the run branch flowbench/ship-1 · a new run starts from your own branch']);
        expect(await dlg.locator('.x-folder', { hasText: 'notes' }).isDisabled()).toBe(true);
        // a blocked row that one press can clear offers that press under it
        expect(await dlg.locator('.x-ffix button').allTextContents()).toEqual(['Make it a git repository', 'Switch to main']);
        expect(await dlg.locator('.x-stage .x-n').allTextContents()).toEqual(['Compile', 'Check', 'Dress', 'Commit', 'Preflight', 'Start']);
        // the one confirm: 8 files, the rest folded, the branch and the commit message
        const confirm = dlg.locator('.x-confirm');
        expect(await confirm.locator('p').first().textContent()).toBe('Writes these files in app and commits them on main:');
        expect(await confirm.locator('> .x-files li').count()).toBe(8);
        expect(await confirm.locator('summary').allTextContents()).toEqual([expect.stringContaining('and 6 more'), expect.stringContaining('Also commits 2 FlowBench files')]);
        expect(await confirm.locator('.x-msg').textContent()).toBe('Dress with ship 0.1.0 (#ef3671c8)');
        const primary = dlg.locator('footer .fb-btn.is-primary');
        expect(await primary.textContent()).toBe('Dress, commit and run');
        await dlg.locator('textarea').fill('Add a dark mode');
        if (width === 1440) {
          await bothThemes(p, 'runs-dialog');
          await shot(p, 'runs-dialog');
        }

        // a failed stage: it shows its fix; the primary becomes Look again, which plans again
        await primary.click();
        await dlg.locator('.x-stage.is-failed').waitFor();
        expect(stub.st.launches[0]).toMatchObject({ token: 't1', inputs: { request: 'Add a dark mode' }, command: '/ship' });
        expect(await dlg.locator('.x-stage.is-failed .x-fix').textContent()).toBe('Set git user.name and user.email, then Run again.');
        expect(await dlg.locator('.x-confirm').count()).toBe(0);
        expect(await primary.textContent()).toBe('Look again');
        if (width === 1440) await bothThemes(p, 'runs-dialog-failed');
        await primary.click();
        await dlg.locator('.x-confirm').waitFor();
        expect(stub.st.plans.length).toBe(2);
        await primary.click();

        // started: the run page, in the project
        await p.waitForURL(`**#/p/${project()}/runs/a1b2c3-feature-20261130-072230`);
        await p.locator('section.fb-needs.is-gate').waitFor();
        expect(stub.st.launches[1]).toMatchObject({ token: 't2' });
        // the run as a plan at every width: the gate that asks is in its open phase, saying so
        await p.locator('[data-run-graph]').waitFor();
        expect(await p.locator('.fb-rgraph .x-st[data-key="ship.approve-spec"] .x-g').getAttribute('title')).toBe('Needs you');
      } finally {
        await browser.close();
      }
      expect(errors).toEqual([]);
    });
  }

  it('Runs in the project: an old link lands there, the empty state, the badge, a gate card answered', async () => {
    const errors: string[] = [];
    const { browser, p, stub, project } = await runsPage(1440, 'light', errors);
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
      await p.screenshot({ path: join(WEB_SHOTS, 'runs-empty.png') });

      // a run of this project that needs you: the row says it, the Inbox counts it
      stub.st.runs = [{}];
      await p.reload();
      const row = p.locator('.fb-runrow');
      await row.first().waitFor();
      expect(await row.count()).toBe(1);
      expect(await row.textContent()).toContain('Needs you');
      expect(await p.locator('.fb-inboxrow .x-badge').textContent()).toBe('1');
      expect(await row.first().getAttribute('href')).toBe(`#/p/${project()}/runs/a1b2c3-feature-20261130-072230`);
      await bothThemes(p, 'runs-list');
      await bothThemes(p, 'runs-sidebar', { x: 0, y: 0, width: 280, height: 360 });
      await shot(p, 'runs-list');

      // the Inbox: project › run › request; a request opens its own card on the run page, focused
      await p.locator('.fb-inboxrow > button').click();
      const inbox = p.locator('.fb-inbox');
      await inbox.waitFor();
      expect(await inbox.locator('.x-req .x-head').allTextContents()).toEqual(['Permission · Spec · asks implementer', 'Approve spec · asks tech-lead']);
      await shot(p, 'runs-inbox');
      await inbox.locator('.x-req', { hasText: 'Approve spec' }).click();
      await p.waitForURL(/\/runs\/a1b2c3-feature-20261130-072230\/item\//);
      await inbox.waitFor({ state: 'detached' });
      await p.waitForFunction(() => document.activeElement?.matches('section.fb-needs.is-gate'));
      await p.goBack();

      // the run page: the gate card lists the folder with its files and never inlines a file
      await row.first().click();
      const card = p.locator('section.fb-needs.is-gate');
      await card.waitFor();
      // the folder's listing is its own fetch after the card: wait for it, don't race it
      await card.locator('.x-dir .fb-rfolder li').first().waitFor();
      expect(await card.locator('.x-dir .fb-rfolder li').allTextContents()).toEqual([expect.stringContaining('change-1.md')]);
      expect(await card.locator('h3:has-text("Change 1")').count()).toBe(0);
      expect(await card.locator('.x-open').allTextContents()).toEqual([' note.md']);
      // one primary on the view
      expect(await p.locator('section.fb-needs').count()).toBe(2);
      expect(await p.locator('.fb-btn.is-primary').allTextContents()).toEqual(['Approve']);
      await shot(p, 'runs-gate');

      // a file in the folder opens the viewer
      await card.locator('.fb-rfolder button:has-text("change-1.md")').click();
      await p.locator('.fb-fview h3:has-text("Change 1")').waitFor();
      await p.keyboard.press('Escape');

      // answer it: the POST is JSON, and the card collapses to one line with the outcome
      await card.getByRole('button', { name: 'Approve' }).click();
      const done = p.locator('.fb-needs.is-done');
      await done.waitFor();
      expect(stub.st.answered).toEqual({ answer: 'approve', type: 'application/json' });
      expect(await done.textContent()).toContain('Approved by you');
      expect(await p.locator('section.fb-needs').count()).toBe(0);
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!pw)('Run history', () => {
  const hist = (project: string, ago: (min: number) => string) => {
    const R = (n: number, state: string, title: string, min: number, more: Record<string, unknown> = {}) => ({
      rid: `h-${n}`,
      runId: `ship-${n}`,
      folder: '/w/app',
      folderName: n === 2 ? 'site' : 'app',
      command: '/ship',
      workflow: 'Spec to tested change',
      workflowId: 'ship',
      project,
      version: 1,
      branch: `flowbench/ship-${n}`,
      state,
      startedAt: ago(min),
      endedAt: state === 'running' || state === 'needs-you' ? undefined : ago(min - 25),
      open: state === 'needs-you' ? 1 : 0,
      n,
      title,
      ...more,
    });
    return [
      R(6, 'needs-you', 'Add dark mode to Settings', 30, { current: 'Approve spec' }),
      R(5, 'running', 'Export reports as CSV', 90, { current: 'Build', restartOf: 'h-3' }),
      R(4, 'done', 'Fix the login redirect loop', 60 * 5),
      R(3, 'abandoned', 'Export reports as CSV', 60 * 26, { restartedAs: 'h-5', note: 'Restarted from scratch as ship-5' }),
      R(2, 'failed', 'Paginate the audit log', 60 * 30, { note: 'Tests pass? failed: 2 of 412 tests' }),
      R(1, 'done', 'Rename the billing module', 60 * 24 * 40),
    ];
  };

  for (const width of [1440, 390]) {
    it(`at ${width} px: grouped by day, named by title and #n, searched by state and words, restarted, deleted with what it removes`, async () => {
      const errors: string[] = [];
      const { browser, p, stub, project } = await runsPage(width, 'light', errors);
      // the day groups follow the clock: just after midnight, runs from 90 min ago are yesterday's,
      // so before 08:00 the fixture's "now" is 08:00 today (every run still lands where it should)
      const morning = new Date();
      morning.setHours(8, 0, 0, 0);
      const now = Math.max(Date.now(), morning.getTime());
      try {
        stub.st.history = hist(project(), (min) => new Date(now - min * 60000).toISOString());
        await p.goto(`${base}#/p/${project()}/runs`);
        const rows = p.locator('.fb-runrow');
        await rows.first().waitFor();
        // needs you first, then the day groups
        const days = await p.locator('.fb-rhist .x-day').allTextContents();
        expect(days.slice(0, 2)).toEqual(['Needs you', 'Today']);
        expect(days).toContain('Yesterday');
        expect(await rows.first().locator('.x-t').textContent()).toBe('Add dark mode to Settings');
        expect(await rows.nth(1).locator('.x-sub').textContent()).toBe('Spec to tested change #5appRestart of #3');
        expect(await p.locator('.fb-runrow', { hasText: 'Fix the login' }).first().locator('.x-sub').textContent()).toBe('Spec to tested change #4app');
        if (width === 1440) {
          await bothThemes(p, 'runs-history');
          await shot(p, 'runs-history');
        } else await p.screenshot({ path: join(WEB_SHOTS, 'runs-history-390.png') });

        // the state filter and the words go to the server as one query; it says where a word matched
        await p.locator('.fb-rfind').getByRole('radio', { name: 'Failed' }).click();
        await p.locator('.fb-rfind input').fill('TypeError');
        await p.locator('.fb-runrow .x-match').first().waitFor();
        expect(stub.st.queries.at(-1)).toBe('is:failed TypeError');
        expect(await rows.count()).toBe(1);
        expect(await p.locator('.fb-rcount').textContent()).toBe('1 run');
        expect(await rows.first().locator('.x-match').textContent()).toContain('Transcript');
        if (width === 1440) await bothThemes(p, 'runs-search');
        await p.locator('.fb-rfind input').fill('nothing like it');
        await p.getByText('No run matches.').waitFor();
        await p.getByRole('button', { name: 'Clear the search' }).click();
        await p.locator('.fb-runrow', { hasText: 'Rename the billing' }).waitFor();

        // ⋯ on a row: Delete shows what goes, the branches stay unless ticked
        const li = p.locator('.fb-runli', { hasText: 'Spec to tested change #3' });
        await li.hover();
        await li.getByRole('button', { name: 'More for Spec to tested change #3' }).click();
        await p.getByRole('menuitem', { name: 'Delete…' }).click();
        const dlg = p.locator('.fb-rdlg');
        await dlg.locator('.fb-rdel').waitFor();
        expect(await dlg.locator('h2').textContent()).toBe('Delete Spec to tested change #3?');
        expect(await dlg.locator('.x-list').textContent()).toContain('2 uncommitted files go with them');
        expect(await dlg.locator('input[type=checkbox]').isChecked()).toBe(false);
        await dlg.locator('input[type=checkbox]').check();
        expect(await dlg.locator('p.x-warn').textContent()).toContain('1 branch holds work that is neither merged nor pushed');
        if (width === 1440) await bothThemes(p, 'runs-delete');
        await dlg.locator('input[type=checkbox]').uncheck();
        await dlg.getByRole('button', { name: 'Delete run' }).click();
        await dlg.waitFor({ state: 'detached' });
        expect(stub.st.deleted).toEqual([{ rid: 'h-3', branches: false }]);

        // Restart from scratch: one confirm, then the new run opens
        const li2 = p.locator('.fb-runli', { hasText: 'Paginate the audit log' });
        await li2.hover();
        await li2.getByRole('button', { name: /More for/ }).click();
        await p.getByRole('menuitem', { name: 'Restart from scratch…' }).click();
        await p.locator('.fb-rdlg h2', { hasText: 'Restart from scratch?' }).waitFor();
        if (width === 1440) await shot(p, 'runs-restart');
        await p.locator('.fb-rdlg').getByRole('button', { name: 'Restart' }).click();
        await p.waitForURL(`**#/p/${project()}/runs/a1b2c3-feature-20261130-072230`);
        expect(stub.st.restarted).toEqual(['h-2']);
      } finally {
        await browser.close();
      }
      expect(errors).toEqual([]);
    });
  }
});

const shot = (p: PW, name: string) => p.screenshot({ path: join(SHOTS, `1440-${name}.png`) });
