/* global fetch, setTimeout, structuredClone, localStorage */
// Screenshots for review (1440×900, light + dark): canvas with a block selected, the Library,
// the Validate drawer with errors. Run after `npm run build -w @flowbench/web`:
//   node apps/web/test/editor/shots.mjs [baseUrl]
// Without a baseUrl it starts `vite preview` on a free port and stops it after.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Playwright is preinstalled globally (NODE_PATH), not a workspace dependency.
const { chromium } = createRequire(import.meta.url)('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..', '..');
const out = join(app, 'screenshots');
mkdirSync(out, { recursive: true });

let base = process.argv[2];
let server;
if (!base) {
  const port = 4600 + Math.floor(Math.random() * 300);
  const vite = join(app, '..', '..', 'node_modules', '.bin', 'vite');
  server = spawn(vite, ['preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: app, stdio: 'ignore' });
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

const example = JSON.parse(readFileSync(join(app, '..', '..', 'fixtures', 'pad-like', 'workflow.json'), 'utf8'));
const broken = structuredClone(example);
const ship = broken.workflows.find((w) => w.id === broken.root);
ship.steps.find((s) => s.id === 'spec').agent = 'spec-writr';
delete ship.connections.find((c) => c.kind === 'loop').maxAttempts;

const browser = await chromium.launch();
const errors = [];
async function page(scheme, doc) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
  await ctx.addInitScript((d) => {
    localStorage.clear();
    if (d) localStorage.setItem('flowbench.doc.v1', d);
  }, doc ? JSON.stringify(doc) : null);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return p;
}

for (const scheme of ['light', 'dark']) {
  let p = await page(scheme);
  await p.goto(base + '#/workflow/ship');
  await p.waitForSelector('.fb-block');
  await p.waitForTimeout(400);
  // select Plan the way a user finds a block: Outline → row (selects and centres it)
  await p.click('.fb-left .fb-seg button:has-text("Outline")');
  await p.click('.fb-outline button:has-text("Plan")');
  await p.click('.fb-left .fb-seg button:has-text("Blocks")');
  await p.waitForTimeout(500);
  await p.screenshot({ path: join(out, `canvas-selected-${scheme}.png`) });

  await p.goto(base + '#/workflow/build');
  await p.waitForTimeout(500);
  await p.screenshot({ path: join(out, `canvas-nested-${scheme}.png`) });

  await p.goto(base + '#/library/agents');
  await p.waitForSelector('.fb-rows');
  await p.screenshot({ path: join(out, `library-${scheme}.png`) });
  await p.goto(base + '#/library/agent/planner');
  await p.waitForSelector('.fb-entity');
  await p.screenshot({ path: join(out, `entity-${scheme}.png`) });
  await p.context().close();

  p = await page(scheme, broken);
  await p.goto(base + '#/workflow/ship');
  await p.waitForSelector('.fb-block');
  await p.waitForTimeout(400);
  await p.click('.fb-pill');
  await p.waitForSelector('.fb-drawer');
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(out, `validate-drawer-${scheme}.png`) });
  await p.context().close();
}

// Sidebar workflow tree: a 3-level nest with a shared child (Owner queue in Build and in Wave).
const deep = structuredClone(example);
const flow = (id, name) => ({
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
wave.steps.push({ id: 'owner-queue', kind: 'workflow', name: 'Owner queue', workflow: 'owner-queue' });
deep.workflows.find((w) => w.id === 'build').steps.push({ id: 'wave', kind: 'workflow', name: 'Wave', workflow: 'wave' }, { id: 'owner-queue', kind: 'workflow', name: 'Owner queue', workflow: 'owner-queue' });
deep.workflows.push(wave, flow('owner-queue', 'Owner queue'));
for (const scheme of ['light', 'dark']) {
  const p = await page(scheme, deep);
  await p.goto(base + '#/workflow/ship/build/wave/owner-queue');
  await p.waitForSelector('.fb-side:not(.is-rail) .fb-wftree');
  await p.click('.fb-side .x-foot button:has-text("Collapse")');
  await p.waitForSelector('.fb-side.is-rail .fb-wfbtn');
  await p.waitForTimeout(400);
  await p.locator('.fb-wfbtn').focus();
  await p.keyboard.press('Enter');
  await p.waitForSelector('.fb-wfpop');
  await p.screenshot({ path: join(out, `sidebar-collapsed-flyout-${scheme}.png`) });
  await p.keyboard.press('Escape');
  await p.click('.fb-side button[aria-label="Expand the sidebar"]');
  await p.waitForSelector('.fb-side:not(.is-rail) .fb-wftree');
  await p.mouse.move(700, 600);
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(out, `sidebar-expanded-tree-${scheme}.png`) });
  await p.context().close();
}

await browser.close();
server?.kill();
if (errors.length) {
  console.error('page errors:\n' + errors.join('\n'));
  process.exit(1);
}
console.log(`screenshots in ${out}`);
