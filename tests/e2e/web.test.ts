/**
 * e2e web (01-goal SC9, SC2): in the built web app, load the example, see 0 errors; delete a gate
 * wire, see the C22 row on the block and Compile off; undo; the preview shows per-line origin
 * chips; the downloaded zip unpacks to the CLI's bytes and FileTree.hash. Screenshots at 1440 and
 * 768 go to tests/e2e/screenshots/.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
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
        expect(await p.locator('.fb-head .fb-pill').count()).toBe(0);
        expect(await status.textContent()).not.toMatch(/\d+ errors?/); // warnings are the example's real state
        expect(await compileBtn.isDisabled()).toBe(false);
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
        expect(await compileBtn.isDisabled()).toBe(false);

        // compile preview: a file with per-line origin chips
        await compileBtn.click();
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

/** The Runs screens (design §4) against a stubbed runs server: the studio routes under
 *  /__flowbench/claude/runs are answered in the page, and the stream is an EventSource that stays open. */
describe.skipIf(!pw)('Runs screens', () => {
  it('empty list → a run that needs you → a gate card with its evidence inline → answer it → the card collapses', async () => {
    const browser = await pw!.chromium.launch();
    const errors: string[] = [];
    try {
      const now = Date.now();
      const ago = (min: number) => new Date(now - min * 60000).toISOString();
      const rid = 'a1b2c3-feature-20261130-072230';
      const dir = '.work/runs/feature-20261130-072230';
      const run = { rid, runId: 'feature-20261130-072230', folder: '/w/app', folderName: 'app', command: '/feature', workflow: 'Feature', branch: 'run/feature-20261130-072230', state: 'needs-you', current: 'Approve change', startedAt: ago(40), open: 1 };
      const gate = {
        id: `${rid}:gate:main.approve-change:${ago(5)}`,
        rid,
        kind: 'gate',
        key: 'main.approve-change',
        step: 'Approve change',
        asks: 'tech-lead',
        question: 'Ship this change?',
        answers: [
          { id: 'approve', label: 'Approve', consequence: 'On to Done' },
          { id: 'reject', label: 'Reject', needsComment: true, consequence: 'Back to Implement · try 2 of 3' },
        ],
        show: [
          { path: `${dir}/changes`, name: 'changes' },
          { path: `${dir}/note.md`, name: 'note.md' },
        ],
        since: ago(5),
      };
      const change = `# Change 1\n\nAdds the **Runs** list.\n\n${Array.from({ length: 30 }, (_, i) => `- line ${i + 1}`).join('\n')}\n`;
      const steps = [
        { key: 'main.start', name: 'Start', kind: 'trigger', depth: 0, status: 'done', startedAt: ago(40), endedAt: ago(40) },
        { key: 'main.implement', name: 'Implement', kind: 'agent', depth: 0, status: 'done', startedAt: ago(39), endedAt: ago(6) },
        { key: 'main.approve-change', name: 'Approve change', kind: 'gate', depth: 0, waiting: true },
        { key: 'main.end', name: 'Done', kind: 'end', depth: 0 },
      ];
      // a second open card: with two, only the first holds the view's one primary
      const perm = { id: `${rid}:permission:1:${ago(2)}`, rid, kind: 'permission', step: 'Implement', asks: 'implementer', question: 'Run a command?', tool: { title: 'Bash', detail: 'npm test' }, answers: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }, { id: 'reject', label: 'Reject', kind: 'reject_once' }], show: [], since: ago(2) };
      let empty = true;
      let answered: { answer: string; type: string | null } | undefined;
      const view = () => ({
        ...run,
        ...(answered ? { state: 'running', open: 0 } : {}),
        steps,
        items: answered ? [{ ...gate, answered: { answer: 'approve', label: 'Approve', at: new Date().toISOString(), by: 'you' } }] : [gate, perm],
        files: [{ path: `${dir}/changes/change-1.md`, size: change.length, mtime: ago(6) }],
      });

      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await ctx.addInitScript(() => {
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
      await ctx.route('**/__flowbench/claude/runs**', async (route: PW) => {
        const req = route.request();
        const path = new URL(req.url()).pathname.replace(/^.*\/__flowbench\/claude\/runs/, '');
        const json = (b: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
        if (path === '' || path === '/') return json({ ok: true, runs: empty ? [] : [answered ? { ...run, state: 'running', open: 0 } : run] });
        if (path === '/folders') return json({ ok: true, folders: [] });
        if (path.endsWith('/file')) {
          const p = new URL(req.url()).searchParams.get('path');
          if (p === `${dir}/changes`) return json({ ok: true, dir: true, files: [{ path: `${dir}/changes/change-1.md`, size: change.length, mtime: ago(6) }] });
          return route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: p?.endsWith('change-1.md') ? change : '# Note\n\nAll green.\n' });
        }
        if (path.endsWith('/answer')) {
          answered = { answer: JSON.parse(req.postData() ?? '{}').answer, type: (await req.allHeaders())['content-type'] ?? null };
          return json({ ok: true });
        }
        return json({ ok: true, run: view(), lines: [] });
      });
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      p.on('console', (m: { type(): string; text(): string }) => m.type() === 'error' && errors.push(m.text()));

      // the empty list says what to do; the sidebar row has no badge at 0
      await p.goto(base + '#/runs');
      await p.getByText('No runs yet. Start one in a dressed folder.').waitFor();
      expect(await p.locator('.fb-runsrow .x-badge').count()).toBe(0);

      // a run that needs you: the row says the question, the sidebar badge counts it
      empty = false;
      await p.reload();
      const row = p.locator('.fb-runrow');
      await row.first().waitFor();
      expect(await row.count()).toBe(1);
      expect(await row.textContent()).toContain('Needs you');
      expect(await p.locator('.fb-runsrow .x-badge').textContent()).toBe('1');
      await shot(p, 'runs-list');

      // the run page: the gate card, the folder listed with its files, the first file inline and folded
      await row.first().click();
      const card = p.locator('section.fb-needs.is-gate');
      await card.waitFor();
      expect(await card.locator('.x-dir .fb-rfolder li').allTextContents()).toEqual([expect.stringContaining('change-1.md')]);
      await card.locator('.x-ev h3:has-text("Change 1")').waitFor();
      expect(await card.locator('.x-ev').getAttribute('class')).toContain('is-folded');
      await card.getByRole('button', { name: 'Show all' }).click();
      expect(await card.locator('.x-ev').getAttribute('class')).not.toContain('is-folded');
      // one primary on the view; the waiting gate step reads Needs you
      expect(await p.locator('section.fb-needs').count()).toBe(2);
      expect(await p.locator('.fb-btn.is-primary').allTextContents()).toEqual(['Approve']);
      expect(await p.locator('.fb-rsteps .x-step', { hasText: 'Approve change' }).locator('.x-w').textContent()).toBe('Needs you');
      await shot(p, 'runs-gate');

      // a file in the folder opens the viewer
      await card.locator('.fb-rfolder button:has-text("change-1.md")').click();
      await p.locator('.fb-fview h3:has-text("Change 1")').waitFor();
      await p.keyboard.press('Escape');

      // answer it: the POST is JSON, and the card collapses to one line with the outcome
      await card.getByRole('button', { name: 'Approve' }).click();
      const done = p.locator('.fb-needs.is-done');
      await done.waitFor();
      expect(answered).toEqual({ answer: 'approve', type: 'application/json' });
      expect(await done.textContent()).toContain('Approved by you');
      expect(await p.locator('section.fb-needs').count()).toBe(0);
      await ctx.close();
    } finally {
      await browser.close();
    }
    expect(errors).toEqual([]);
  });
});

const shot = (p: PW, name: string) => p.screenshot({ path: join(SHOTS, `1440-${name}.png`) });
