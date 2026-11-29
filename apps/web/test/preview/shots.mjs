/* global fetch, setTimeout, localStorage */
// T09 screenshots (1440×900, light + dark): the Compile preview with a block picked and a file
// open (origins gutter, ~ markers against the previous compile) and the Dress screen with a dry-run
// plan. Run after `npm run build -w @flowbench/web`: node apps/web/test/preview/shots.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..', '..');
const out = join(app, 'screenshots');
mkdirSync(out, { recursive: true });

let base = process.argv[2];
let server;
if (!base) {
  const port = 4600 + Math.floor(Math.random() * 300);
  server = spawn(join(app, '..', '..', 'node_modules', '.bin', 'vite'), ['preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: app, stdio: 'ignore' });
  base = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}
const fx = (f) => readFileSync(join(app, '..', '..', 'fixtures', 'pad-like', f), 'utf8');
const v1 = fx('workflow.json');
const v2 = fx('workflow.v2.json');

const browser = await chromium.launch();
const errors = [];
for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(base);
  // compile v1 once (the baseline), then open v2: the preview marks what changed
  await p.evaluate((d) => (localStorage.clear(), localStorage.setItem('flowbench.doc.v1', d)), v1);
  await p.goto(base + '#/compile');
  await p.waitForSelector('.fb-cp .x-file');
  await p.evaluate((d) => localStorage.setItem('flowbench.doc.v1', d), v2);
  await p.reload();
  await p.waitForSelector('.fb-cp .x-file');
  await p.click('.fb-cp .x-blocks > summary');
  await p.click('.fb-cp .x-steps button:has-text("Plan")');
  await p.waitForTimeout(200);
  await p.hover('.fb-cp .x-oc:has-text("Plan")');
  await p.waitForTimeout(200);
  await p.screenshot({ path: join(out, `compile-preview-${scheme}.png`) });
  await p.goto(base + '#/export');
  await p.waitForSelector('.fb-dx');
  await p.click('.fb-dx .x-sample');
  await p.waitForSelector('.fb-dx .x-rows');
  await p.waitForTimeout(200);
  await p.screenshot({ path: join(out, `export-plan-${scheme}.png`) });
  await ctx.close();
}
await browser.close();
server?.kill();
if (errors.length) {
  console.error('page errors:\n' + errors.join('\n'));
  process.exit(1);
}
console.log(`screenshots in ${out}`);
