/**
 * Install harness (part 2b) on the whole app: the Gateway reads the repository through the engine,
 * asks the Compiler for the installable harness (its own hash, its tool servers in .mcp.json), and
 * the engine makes one commit of the person's on flowbench/install-<project>-<workflow>-v<n> in its
 * own clone and mirrors it. The person's branches, index and working tree stay as they were.
 * Bug n: two projects whose harnesses share a name are two harnesses, keyed by their ids.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InstallAnswer } from '@flowbench/contracts';
import { startApp, type RunningApp } from '../src/app.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-install-'));
const SHOP = join(TMP, 'shop');
mkdirSync(SHOP);
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: SHOP, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Shop Owner');
git('config', 'user.email', 'owner@example.invalid');
writeFileSync(join(SHOP, 'README.md'), '# Shop\n');
git('add', '.');
git('commit', '-qm', 'one');
writeFileSync(join(SHOP, 'notes.txt'), 'mine, not committed\n');

const MOCK = fileURLToPath(new URL('../../testkit/src/acp/mock-agent.mjs', import.meta.url));
const mini = JSON.parse(readFileSync(fileURLToPath(new URL('../../../examples/dogfood/mini.workflow.json', import.meta.url)), 'utf8')) as { root: string };

const web = { 'flowbench-client': 'web', 'content-type': 'application/json' };
let app: RunningApp;
const post = (path: string, body: unknown, key?: string): Promise<Response> =>
  fetch(`${app.urls.web}/__flowbench/gateway/v1${path}`, { method: 'POST', headers: { ...web, ...(key !== undefined ? { 'idempotency-key': key } : {}) }, body: JSON.stringify(body) });
const install = async (body: unknown): Promise<InstallAnswer> => {
  const r = await post('/installs', body);
  expect(r.status, await r.clone().text()).toBe(200);
  return InstallAnswer.parse(await r.json());
};
const look = (): { refs: string; status: string; head: string } => ({
  refs: git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags').split('\n').filter((l) => !l.startsWith('refs/heads/flowbench/')).join('\n'),
  status: git('status', '--porcelain=v1', '--untracked-files=all'),
  head: git('symbolic-ref', 'HEAD'),
});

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
  // two projects whose workflows have the same name (their harnesses share it): only their ids tell them apart (bug n)
  for (const project of ['p1', 'p2']) {
    const made = await post('/registry', { type: 'project.create', v: 1, body: { project, name: `Shop flow ${project}`, doc: mini, note: '' } }, `k-create-${project}`);
    expect(made.status, await made.clone().text()).toBe(200);
  }
}, 120_000);

afterAll(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('Install harness (part 2b)', { timeout: 120_000 }, () => {
  const branch = `flowbench/install-p1-${mini.root}-v1`;

  it('installs a version as one commit of the person’s on its own branch; nothing else of theirs moves', async () => {
    const before = look();
    const main = git('rev-parse', 'main');
    const a = await install({ project: 'p1', version: 1, repo: 'shop', at: 'main' });
    expect(a).toMatchObject({ ok: true, branch, made: true, conflicts: [], blockers: [] });
    expect(git('rev-parse', branch)).toBe(a.commit);
    expect(git('log', '-1', '--format=%an <%ae>|%cn|%P', branch)).toBe(`Shop Owner <owner@example.invalid>|FlowBench|${main}`);
    expect(git('show', `${branch}:.flowbench/lock.json`)).toContain('"project": "p1"');
    expect(look()).toEqual(before);
  });

  it('installing the same version again makes no commit', async () => {
    const head = git('rev-parse', branch);
    const again = await install({ project: 'p1', version: 1, repo: 'shop', at: 'main', author: { name: 'Dana', email: 'dana@example.invalid' } });
    expect(again).toMatchObject({ ok: true, branch, commit: head, made: false });
    expect(git('rev-parse', branch)).toBe(head);
  });

  it('bug n: a project whose harness has the same name never takes the other’s installed harness for its own', async () => {
    // the person merged p1's install into main
    git('merge', '-q', '--ff-only', branch);
    const before = look();
    const b = await install({ project: 'p2', version: 1, repo: 'shop', at: 'main' });
    expect(b.ok).toBe(false);
    expect(b.branch).toBe(`flowbench/install-p2-${mini.root}-v1`);
    expect(b.blockers.join(' ')).toMatch(/installed harness of another workflow \(project p1/);
    expect(git('branch', '--list', b.branch)).toBe('');
    expect(look()).toEqual(before);
  });

  it('refuses a version that is not published', async () => {
    const r = await post('/installs', { project: 'p1', version: 9, repo: 'shop', at: 'main' });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });
});
