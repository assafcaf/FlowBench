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
        await p.click('button[title="Open the PAD-like example as a new project"], button[aria-label="Open the PAD-like example as a new project"]');
        await p.goto(base + '#/workflow/ship');
        await p.waitForSelector('.fb-block[data-step="approve-spec"]');
        await p.click('button:has-text("Fit")'); // the whole workflow in view, at any width
        await p.waitForTimeout(400);
        const pill = p.locator('.fb-pill');
        const compileBtn = p.locator('.fb-head .x-acts button:has-text("Compile")');
        expect(await pill.getAttribute('data-status')).toBe('ready');
        expect(await compileBtn.isDisabled()).toBe(false);
        await shot('canvas');

        // the workflow is locked until Edit (a draft); Update at the end saves it
        await p.click('.fb-head button:has-text("✎ Edit")');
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
        await p.click('button:has-text("Delete connection")');
        await p.waitForTimeout(300);
        expect(await pill.getAttribute('data-status')).toBe('errors');
        expect(await compileBtn.isDisabled()).toBe(true);
        await p.click('.fb-block[data-step="approve-spec"] .x-head', { position: { x: 60, y: 10 } });
        await p.click('button:has-text("Problems (")');
        const row = p.locator('li[data-rule="C22"]');
        await row.first().waitFor();
        expect(await row.count()).toBeGreaterThan(0);
        await shot('c22-on-block');

        // fix it (undo), and the file is clean again
        await p.click('button[aria-label="Undo"]');
        await p.waitForTimeout(300);
        expect(await pill.getAttribute('data-status')).toBe('ready');
        expect(await compileBtn.isDisabled()).toBe(false);

        // compile preview: a file with per-line origin chips
        await compileBtn.click();
        await p.waitForSelector('.fb-cp .x-file');
        await p.waitForTimeout(200);
        expect(await p.locator('.fb-cp .x-file .x-oc').count()).toBeGreaterThan(0);
        await shot('compile-preview');

        // download the zip
        await p.click('.fb-head button:has-text("Download or dress")');
        await p.waitForSelector('.fb-dx');
        await p.waitForTimeout(200);
        await shot('export');
        const [dl] = await Promise.all([p.waitForEvent('download'), p.click('button:has-text("Download .zip")')]);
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
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
      await ctx.addInitScript((doc: string) => {
        localStorage.clear();
        localStorage.setItem('flowbench.doc.v1', doc);
      }, deepDoc());
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(String(e)));
      await p.goto(base + '#/workflow/ship/build/wave/owner-queue');
      await p.waitForSelector('.fb-side.is-rail .fb-wfbtn');
      // one button, not one identical glyph per workflow; it wears the open workflow's monogram
      expect(await p.locator('.fb-side .fb-wfbtn').count()).toBe(1);
      expect((await p.locator('.fb-side .fb-wfbtn .x-mono').textContent())?.trim()).toBe('OQ');
      const crumbs = await p.locator('.fb-crumbs a .x-n').allTextContents();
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
      await p.click('.fb-crumbs a:has-text("Build")');
      await p.waitForFunction(() => location.hash === '#/workflow/ship/build');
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
        await p.click('button[title="Open the PAD-like example as a new project"], button[aria-label="Open the PAD-like example as a new project"]');
        // the targets are the project's settings (Project page), behind ✎ Edit
        await p.goto(base + '#/project');
        await p.click('.fb-head button:has-text("✎ Edit")');
        const targets = p.locator('.fb-targets');
        await targets.waitFor();
        await targets.locator('label:has-text("Codex") input').check();
        await targets.locator('label:has-text("Pi") input').check();
        expect(await p.locator('.fb-target').count()).toBe(3);
        await p.locator('.fb-targets').scrollIntoViewIfNeeded();
        await shot('targets-setting');
        await p.click('.fb-head button:has-text("Update")');
        await p.waitForTimeout(200);

        // compile preview: All shows Shared + each target; Codex shows Shared + Codex only
        await p.click('.fb-head .x-acts button:has-text("Compile")');
        await p.waitForSelector('.fb-cp .x-tswitch');
        const sections = () => p.locator('.fb-cp .x-tree .x-sec > summary .x-l').allTextContents();
        expect(await sections()).toEqual(['Shared', 'Claude Code', 'Codex', 'Pi', 'Stays in the harness']);
        await p.click('.fb-cp .x-tswitch button:has-text("Codex")');
        expect(await sections()).toEqual(['Shared', 'Codex', 'Stays in the harness']);
        await p.waitForSelector('.fb-cp .x-degrades');
        expect(await p.locator('.fb-cp .x-degrades .x-dn').allTextContents()).toEqual([expect.stringMatching(/^Codex /)]);
        await p.waitForTimeout(200);
        await shot('compile-targets');

        // the targets can also be changed here: locked until Edit, then each toggle recompiles at once
        await p.click('.fb-cp .x-tswitch button:has-text("All")');
        const pick = p.locator('.fb-cp .x-tpick');
        expect(await pick.locator('input:checked').count()).toBe(3);
        expect(await pick.locator('input').first().isDisabled()).toBe(true);
        await pick.locator('button:has-text("Edit to change")').click();
        await pick.locator('label:has-text("Pi") input').uncheck();
        await p.waitForTimeout(200);
        expect(await pick.locator('input:checked').count()).toBe(2);
        // Pi is out: the Degrades row no longer names it, and its files show as removed (−) next to the last compile
        expect(await p.locator('.fb-cp .x-degrades .x-dn').allTextContents()).toEqual([expect.stringMatching(/^Claude Code /), expect.stringMatching(/^Codex /)]);
        await shot('compile-target-toggles');
        await p.click('.fb-head button:has-text("Update")');

        // Download / Dress names the targets
        await p.click('.fb-head button:has-text("Download or dress")');
        await p.waitForSelector('.fb-dx');
        expect(await p.locator('.fb-dx > .x-targets').textContent()).toContain('Claude Code, Codex.');
        await ctx.close();
      } finally {
        await browser.close();
      }
      expect(errors).toEqual([]);
    });
  }
});
