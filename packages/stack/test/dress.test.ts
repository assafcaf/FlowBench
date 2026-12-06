/**
 * A run never writes the person's repository (ADR-0048, ADR-0056), on the whole app: the Gateway
 * asks the engine what the base holds and the Compiler how to dress it; the engine lays the harness
 * down on the run's branch in its own clone and mirrors the branch back. The person's branches,
 * working tree and index stay as they were; only `flowbench/` branches appear.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, type RunningApp } from '../src/app.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-dress-'));
const SHOP = join(TMP, 'shop');
mkdirSync(SHOP);
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: SHOP, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
writeFileSync(join(SHOP, 'README.md'), '# Shop\n');
git('add', '.');
git('commit', '-qm', 'one');
// a change of the person's own, not committed: it must stay exactly as it is
writeFileSync(join(SHOP, 'notes.txt'), 'mine, not committed\n');

const MOCK = fileURLToPath(new URL('../../testkit/src/acp/mock-agent.mjs', import.meta.url));
type Doc = { harness: { name: string } & Record<string, unknown> } & Record<string, unknown>;
const mini = JSON.parse(readFileSync(fileURLToPath(new URL('../../../examples/dogfood/mini.workflow.json', import.meta.url)), 'utf8')) as Doc;
/** The same workflow under another harness name: another project's harness. */
const other: Doc = { ...mini, harness: { ...mini.harness, name: 'other-mini' } };

const web = { 'flowbench-client': 'web', 'content-type': 'application/json' };
let app: RunningApp;
const post = (path: string, body: unknown, key?: string): Promise<Response> =>
  fetch(`${app.urls.web}/__flowbench/gateway/v1${path}`, { method: 'POST', headers: { ...web, ...(key !== undefined ? { 'idempotency-key': key } : {}) }, body: JSON.stringify(body) });

/** What the person's repository looks like: every ref, the index, the working tree. */
const look = (): { refs: string; status: string; head: string } => ({
  refs: git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags').split('\n').filter((l) => !l.startsWith('refs/heads/flowbench/')).join('\n'),
  status: git('status', '--porcelain=v1', '--untracked-files=all'),
  head: git('symbolic-ref', 'HEAD'),
});

interface Preflight {
  ok: boolean;
  commit?: string;
  problems: string[];
  dress?: { harness: { name: string }; replaced?: { name: string }; files: Array<{ path: string; action: string }>; conflicts: Array<{ path: string; reason: string }>; blockers: string[] };
}

async function events(runId: string, until: string): Promise<Array<Record<string, unknown>>> {
  for (let i = 0; i < 600; i++) {
    const page = (await (await fetch(`${app.urls.web}/__flowbench/gateway/v1/runs/${runId}/events?after=0`, { headers: web })).json()) as { events: Array<Record<string, unknown>> };
    if (page.events.some((e) => e['type'] === until)) return page.events;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`No ${until} in run ${runId}.`);
}

beforeAll(async () => {
  app = await startApp(
    {
      FLOWBENCH_ENGINE_DATA_DIR: join(TMP, 'engine'),
      FLOWBENCH_GATEWAY_DATA_DIR: join(TMP, 'gateway'),
      FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'registry'),
      FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'library'),
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop: SHOP }),
      FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK], env: {} }),
      FLOWBENCH_WEB_PORT: '0',
      FLOWBENCH_CLAUDE: 'off',
      ...(process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {}),
    },
    { report: () => undefined },
  );
  for (const [project, doc] of [['mini', mini], ['other', other]] as const) {
    const made = await post('/registry', { type: 'project.create', v: 1, body: { project, name: project, doc, note: '' } }, `k-create-${project}`);
    expect(made.status, await made.clone().text()).toBe(200);
  }
}, 120_000);

afterAll(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe('a run lays its harness down on its own branch (ADR-0048, ADR-0056)', { timeout: 120_000 }, () => {
  it('preflight plans the dress of the base and writes nothing anywhere', async () => {
    const before = look();
    const r = await post('/runs/preflight', { project: 'mini', version: 1, repo: 'shop', at: 'main' });
    expect(r.status, await r.clone().text()).toBe(200);
    const p = (await r.json()) as Preflight;
    expect(p).toMatchObject({ ok: true, commit: git('rev-parse', 'main'), problems: [] });
    expect(p.dress?.harness.name).toBe('mini');
    expect(p.dress?.conflicts).toEqual([]);
    expect(p.dress?.files.length).toBeGreaterThan(0);
    expect(p.dress?.files.every((f) => f.action === 'create' || f.action === 'merge')).toBe(true);
    expect(look()).toEqual(before);
    expect(git('branch', '--list', 'flowbench/*')).toBe('');
  });

  it('a start commits the dress as the run branch’s first commit and mirrors the branch; the person’s branches, index and tree stay as they were', async () => {
    const before = look();
    const base = git('rev-parse', 'main');
    const started = await post('/runs', { project: 'mini', version: 1, place: { repo: 'shop', base, branch: 'flowbench/run-mini' }, inputs: { request: 'A note about tea.' }, params: {} }, 'k-start-mini');
    expect(started.status, await started.clone().text()).toBe(200);
    const { runId } = (await started.json()) as { runId: string };
    const evs = await events(runId, 'RunStarted');
    const ran = evs.find((e) => e['type'] === 'RunStarted') as { dress?: { hash: string; effects: number }; place: { base: string; start?: string } } | undefined;
    expect(ran?.dress?.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(ran?.dress?.effects).toBeGreaterThan(0);
    // the first commit sits on the base and carries the harness; the run starts from it
    const start = ran?.place.start ?? '';
    expect(git('rev-parse', `${start}^`)).toBe(base);
    expect(git('log', '-1', '--format=%s', start)).toMatch(/^Dress with mini /);
    expect(git('show', `${start}:.flowbench/lock.json`)).toContain('"mini"');
    // nothing of the run's own files was committed
    expect(git('diff', '--name-only', base, start).split('\n').filter((f) => f.startsWith('.work/'))).toEqual([]);
    expect(git('merge-base', '--is-ancestor', start, 'flowbench/run-mini')).toBe('');
    expect(look()).toEqual(before);
    expect(readFileSync(join(SHOP, 'notes.txt'), 'utf8')).toBe('mine, not committed\n');
  });

  it('a file of the person’s where the harness puts its own refuses the start, naming it, unless the person runs on the harness’s version', async () => {
    const planned = (await (await post('/runs/preflight', { project: 'mini', version: 1, repo: 'shop', at: 'main' })).json()) as Preflight;
    const owned = planned.dress?.files.find((f) => f.action === 'create' && !f.path.startsWith('.flowbench/'))?.path ?? '';
    expect(owned).not.toBe('');
    mkdirSync(join(SHOP, owned, '..'), { recursive: true });
    writeFileSync(join(SHOP, owned), 'the person’s own\n');
    git('add', owned);
    git('commit', '-qm', 'my own file');
    const before = look();

    const p = (await (await post('/runs/preflight', { project: 'mini', version: 1, repo: 'shop', at: 'main' })).json()) as Preflight;
    expect(p.ok).toBe(false);
    expect(p.dress?.conflicts.map((c) => c.path)).toEqual([owned]);
    const refused = await post('/runs', { project: 'mini', version: 1, place: { repo: 'shop', base: git('rev-parse', 'main'), branch: 'flowbench/run-conflict' }, inputs: { request: 'x' }, params: {} }, 'k-start-conflict');
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain(owned);
    expect(git('branch', '--list', 'flowbench/run-conflict')).toBe('');

    const replaced = (await (await post('/runs/preflight', { project: 'mini', version: 1, repo: 'shop', at: 'main', dress: { replace: true } })).json()) as Preflight;
    expect(replaced.ok).toBe(true);
    const ran = await post('/runs', { project: 'mini', version: 1, place: { repo: 'shop', base: git('rev-parse', 'main'), branch: 'flowbench/run-replace' }, inputs: { request: 'x' }, params: {}, dress: { replace: true } }, 'k-start-replace');
    expect(ran.status, await ran.clone().text()).toBe(200);
    const { runId } = (await ran.json()) as { runId: string };
    await events(runId, 'RunStarted');
    // the run's branch has the harness's file; the person's branch keeps theirs
    expect(git('show', `flowbench/run-replace:${owned}`)).not.toBe('the person’s own');
    expect(git('show', `main:${owned}`)).toBe('the person’s own');
    expect(look()).toEqual(before);
  });

  it('a base that holds another harness has it taken off on the run branch, in the same first commit', async () => {
    const p = (await (await post('/runs/preflight', { project: 'other', version: 1, repo: 'shop', at: 'flowbench/run-mini' })).json()) as Preflight;
    expect(p.ok, JSON.stringify(p)).toBe(true);
    expect(p.dress?.harness.name).toBe('other-mini');
    expect(p.dress?.replaced?.name).toBe('mini');
    const base = git('rev-parse', 'flowbench/run-mini');
    const before = look();
    const ran = await post('/runs', { project: 'other', version: 1, place: { repo: 'shop', base, branch: 'flowbench/run-other' }, inputs: { request: 'x' }, params: {} }, 'k-start-other');
    expect(ran.status, await ran.clone().text()).toBe(200);
    const { runId } = (await ran.json()) as { runId: string };
    const evs = await events(runId, 'RunStarted');
    const start = (evs.find((e) => e['type'] === 'RunStarted') as { place: { start: string } }).place.start;
    expect(git('rev-parse', `${start}^`)).toBe(base);
    expect(git('log', '-1', '--format=%s', start)).toMatch(/^Dress with other-mini .*, replacing mini /);
    const lock = git('show', `${start}:.flowbench/lock.json`);
    expect(lock).toContain('"other-mini"');
    expect(lock).not.toContain('"name": "mini"');
    expect(look()).toEqual(before);
  });
});
