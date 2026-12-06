/**
 * ADR-0044: the repositories folder. The studio lists what is in it on each ask, makes a new
 * repository or clones an https address there, and serves that through the Gateway with a grant.
 * Clones here come from a local repository through a fake cloner; nothing is fetched.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { mintLaunchGrant } from '@flowbench/service-node';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeMiddleware, configStore, createRunManager, realPath, reposRoot, type LaunchGrants } from '../src/index.js';
import { cloneArgs, cloneSource, createRootRepos, unwritable, type Cloner } from '../src/runs/root-repos.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-root-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@local', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@local' });
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let n = 0;
const fresh = (): string => {
  const d = join(TMP, `root${String(++n)}`);
  mkdirSync(d);
  return d;
};

/** A repository with one commit, to clone from. */
function source(): string {
  const d = join(TMP, `src${String(++n)}`);
  mkdirSync(d);
  sh(d, 'init', '-q', '-b', 'main');
  sh(d, 'commit', '-q', '--allow-empty', '-m', 'first');
  return d;
}

/** A cloner the test finishes by hand: `git clone` of `from` (never the address), or a failure with git's words. */
function heldCloner(from: string) {
  const held: Array<{ url: string; dest: string; finish: (fail?: string) => Promise<void> }> = [];
  const clone: Cloner = (url, dest) =>
    new Promise((resolve) => {
      held.push({
        url,
        dest,
        finish: async (fail) => {
          if (fail === undefined) sh(TMP, 'clone', '-q', from, dest);
          resolve(fail === undefined ? { code: 0, output: '' } : { code: 128, output: fail });
          await new Promise((r) => setImmediate(r));
        },
      });
    });
  return { clone, held };
}

describe('the address a clone takes', () => {
  it('takes an https address and names the folder after its last part', () => {
    expect(cloneSource(' https://github.com/acme/shop.git ')).toEqual({ url: 'https://github.com/acme/shop.git', name: 'shop' });
    expect(cloneSource('https://gitlab.example/g/sub/tool/')).toEqual({ url: 'https://gitlab.example/g/sub/tool/', name: 'tool' });
    expect(cloneSource('https://example.com/')).toEqual({ url: 'https://example.com/', name: '' });
  });

  it('refuses anything else, saying what to paste', () => {
    expect(cloneSource('')).toEqual({ error: expect.stringMatching(/https address/) as string });
    expect(cloneSource('not a url')).toEqual({ error: expect.stringMatching(/not an address/) as string });
    for (const u of ['http://h/r.git', 'ssh://git@h/r.git', 'file:///tmp/r', 'ext::sh -c x']) expect(cloneSource(u)).toEqual({ error: expect.stringMatching(/https addresses only|not an address/) as string });
    expect(cloneSource('https://me:secret@h/r.git')).toEqual({ error: expect.stringMatching(/Leave the name and password out/) as string });
    expect(cloneSource(`https://h/${'x'.repeat(2000)}`)).toEqual({ error: expect.stringMatching(/longer than 2000/) as string });
  });
});

describe('adding a repository in the repositories folder (ADR-0044)', { timeout: 60_000 }, () => {
  it('lists what is in the folder on each ask, git or not, and a new repository there', async () => {
    const root = fresh();
    const runs = createRunManager({ readDirs: [], root });
    expect(await runs.folders()).toEqual([]);
    mkdirSync(join(root, 'notes'));
    mkdirSync(join(root, '.cloning-x'));
    expect((await runs.folders()).map((f) => [f.name, f.git.repo])).toEqual([['notes', false]]);
    const adds = createRootRepos(root);
    expect(adds.create({ name: 'todo' })).toEqual({ ok: true, path: join(root, 'todo'), text: 'Created todo on main.' });
    expect(sh(join(root, 'todo'), 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
    // RR7: file modes and line endings of the shared folder do not count as changes
    expect(sh(join(root, 'todo'), 'config', '--local', 'core.filemode').trim()).toBe('false');
    expect(sh(join(root, 'todo'), 'config', '--local', 'core.autocrlf').trim()).toBe('false');
    expect((await runs.folders()).map((f) => [f.name, f.git.repo])).toEqual([['notes', false], ['todo', true]]);
    expect(() => adds.create({ name: 'todo' })).toThrow(/already a repository named todo/);
    for (const bad of ['', '../x', 'a/b', '.git', 'con']) expect(() => adds.create({ name: bad })).toThrow(/Give it a name|letters, digits|Windows keeps/);
  });

  it('clones into a hidden folder and moves it into place only when done', async () => {
    const root = fresh();
    const { clone, held } = heldCloner(source());
    const adds = createRootRepos(root, { clone });
    expect(adds.clone({ url: 'https://github.com/acme/shop.git' })).toEqual({ ok: true, name: 'shop', text: 'Cloning shop…' });
    expect(held[0]).toMatchObject({ url: 'https://github.com/acme/shop.git', dest: join(root, '.cloning-shop') });
    expect(adds.clones()).toEqual([{ name: 'shop', url: 'https://github.com/acme/shop.git', state: 'cloning' }]);
    expect(() => adds.clone({ url: 'https://github.com/acme/shop.git' })).toThrow(/being cloned already/);
    expect(() => adds.create({ name: 'shop' })).toThrow(/being cloned already/);
    await held[0]!.finish();
    expect(adds.clones()).toEqual([]);
    expect(readdirSync(root)).toEqual(['shop']);
    expect(sh(join(root, 'shop'), 'log', '--format=%s').trim()).toBe('first');
  });

  it('keeps a failed clone, in plain words, until dismissed, and leaves nothing behind', async () => {
    const root = fresh();
    const { clone, held } = heldCloner(source());
    const adds = createRootRepos(root, { clone });
    adds.clone({ url: 'https://github.com/acme/private.git' });
    adds.clone({ url: 'https://github.com/acme/gone.git' });
    adds.clone({ url: 'https://nowhere.example/r.git', name: 'other' });
    expect(() => adds.clone({ url: 'https://h/four.git' })).toThrow(/3 repositories are being cloned already/);
    await held[0]!.finish("fatal: could not read Username for 'https://github.com': terminal prompts disabled");
    await held[1]!.finish('remote: Repository not found.');
    await held[2]!.finish('fatal: unable to access: Could not resolve host: nowhere.example');
    expect(adds.clones().map((c) => [c.name, c.state, c.error])).toEqual([
      ['gone', 'failed', 'There is no repository at that address, or it is private.'],
      ['other', 'failed', 'The address could not be reached from FlowBench. Check it, and that FlowBench may reach that site.'],
      ['private', 'failed', 'The repository asked to sign in: it is private, or there is none at that address. FlowBench clones public repositories only; put a private one in the repositories folder yourself.'],
    ]);
    expect(readdirSync(root)).toEqual([]);
    expect(adds.dismiss({ name: 'gone' })).toEqual({ ok: true, text: 'Dismissed.' });
    expect(() => adds.dismiss({ name: 'gone' })).toThrow(/no failed clone/);
    expect(adds.clones()).toHaveLength(2);
    // a failed name can be cloned again
    expect(adds.clone({ url: 'https://github.com/acme/private.git' })).toMatchObject({ name: 'private' });
  });

  it('asks for a name when the address gives none, and refuses a folder that appeared meanwhile', async () => {
    const root = fresh();
    const { clone, held } = heldCloner(source());
    const adds = createRootRepos(root, { clone });
    expect(() => adds.clone({ url: 'https://example.com/' })).toThrow(/Name the folder it goes in/);
    adds.clone({ url: 'https://example.com/', name: 'site' });
    mkdirSync(join(root, 'site'));
    await held[0]!.finish();
    expect(adds.clones()).toEqual([expect.objectContaining({ name: 'site', state: 'failed', error: expect.stringMatching(/appeared in the repositories folder/) as string })]);
    expect(existsSync(join(root, '.cloning-site'))).toBe(false);
  });

  it('takes FLOWBENCH_REPOS_ROOT only as an absolute folder that exists', () => {
    const root = fresh();
    expect(reposRoot(undefined)).toBeUndefined();
    expect(reposRoot(' ')).toBeUndefined();
    expect(reposRoot(root)).toBe(root);
    expect(() => reposRoot('relative')).toThrow(/absolute folder that exists/);
    expect(() => reposRoot(join(root, 'missing'))).toThrow(/absolute folder that exists/);
  });
});

describe('through the Gateway (ADR-0033, ADR-0044)', { timeout: 60_000 }, () => {
  const KEY = 'k'.repeat(43);
  const T = Date.UTC(2026, 11, 4, 12);
  async function ask(m: ReturnType<typeof claudeMiddleware>, method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
      url: `/__flowbench/claude${path}`,
      method,
      headers: { 'content-type': 'application/json', 'flowbench-launch-grant': mintLaunchGrant(KEY, { person: 'assaf', method, path }, T) },
      socket: { remoteAddress: '172.18.0.5' },
    }) as unknown as IncomingMessage;
    let text = '';
    const res = { statusCode: 0, setHeader: () => undefined, end: (t: string) => (text = t) } as unknown as ServerResponse & { statusCode: number };
    await m(req, res, () => undefined);
    return { status: res.statusCode, body: JSON.parse(text) as Record<string, unknown> };
  }

  it('lists the folder with its clones, makes a new repository there, and starts a clone, for a person the Gateway signed in', async () => {
    const root = fresh();
    const grants: LaunchGrants = { key: () => Promise.resolve(KEY), person: () => Promise.resolve('assaf'), now: () => T };
    const m = claudeMiddleware({ readDirs: [], config: configStore(join(TMP, `cfg${String(n)}`)), root, grants });
    const list = await ask(m, 'GET', '/runs/folders');
    expect(list).toEqual({ status: 200, body: { ok: true, folders: [], into: root, clones: [] } });
    expect(await ask(m, 'POST', '/runs/folders/create', { name: 'todo' })).toMatchObject({ status: 200, body: { ok: true, text: 'Created todo on main.' } });
    expect((await ask(m, 'GET', '/runs/folders')).body['folders']).toEqual([expect.objectContaining({ name: 'todo', git: expect.objectContaining({ repo: true }) as unknown })]);
    expect(await ask(m, 'POST', '/runs/folders/clone', { url: 'http://h/r.git' })).toMatchObject({ status: 400, body: { ok: false, error: expect.stringMatching(/https addresses only/) as string } });
    expect(await ask(m, 'POST', '/runs/folders/clone/dismiss', { name: 'x' })).toMatchObject({ status: 400 });
  });

  it('shows the folder as the person knows it (the host path a container mounts), never the container\'s', async () => {
    const root = fresh();
    const grants: LaunchGrants = { key: () => Promise.resolve(KEY), person: () => Promise.resolve('assaf'), now: () => T };
    const m = claudeMiddleware({ readDirs: [], config: configStore(join(TMP, `cfgl${String(++n)}`)), root, rootLabel: 'D:\\work\\repos', grants });
    expect(await ask(m, 'POST', '/runs/folders/create', { name: 'todo' })).toMatchObject({ status: 200 });
    const list = (await ask(m, 'GET', '/runs/folders')).body;
    expect(list['into']).toBe('D:\\work\\repos');
    expect(list['folders']).toEqual([expect.objectContaining({ name: 'todo', path: join(root, 'todo'), shown: 'D:\\work\\repos\\todo' })]);
    expect(createRootRepos(root, { label: './repos' }).shownPath(join(root, 'a', 'b'))).toBe('./repos/a/b');
  });

  it('without a repositories folder, says how a repository is added instead and offers neither', async () => {
    const grants: LaunchGrants = { key: () => Promise.resolve(KEY), person: () => Promise.resolve('assaf'), now: () => T };
    const m = claudeMiddleware({ readDirs: [], config: configStore(join(TMP, `cfgx${String(++n)}`)), root: '', grants, addHow: 'Put it there.' });
    expect((await ask(m, 'GET', '/runs/folders')).body).toEqual({ ok: true, folders: [], addHow: 'Put it there.' });
    expect(await ask(m, 'POST', '/runs/folders/create', { name: 'todo' })).toMatchObject({ status: 404 });
  });
});

describe('a repositories folder FlowBench may not write in', () => {
  it('is said in plain words with the fix, before anything is made, for a new repository and a clone alike', () => {
    const root = join(mkdtempSync(join(tmpdir(), 'fb-ro-')), 'not-made');
    expect(unwritable(root, 1000)).toBe(`FlowBench may not write in the repositories folder (${root}). On this machine, give the user FlowBench runs as (uid 1000) write access to the folder FLOWBENCH_REPOS_DIR names: chmod -R a+rwX <that folder> or sudo chown -R 1000 <that folder>. Then try again.`);
    expect(unwritable(root, undefined)).toContain('give the user FlowBench runs as write access');
    expect(unwritable(tmpdir(), 1000)).toBeUndefined();
    // a container says the host's folder, never its own /repos (ADR-0054)
    expect(unwritable(root, 1000, 'D:\\work\\repos')).toContain('(D:\\work\\repos)');
    const r = createRootRepos(root, { clone: () => Promise.resolve({ code: 0, output: '' }) });
    expect(() => r.create({ name: 'demo' })).toThrow(/^FlowBench may not write in the repositories folder/u);
    expect(() => r.clone({ url: 'https://example.com/a/demo.git' })).toThrow(/^FlowBench may not write in the repositories folder/u);
    expect(existsSync(root)).toBe(false);
  });
});

describe('a clone into the repositories folder (RR7)', () => {
  it('writes the folder\'s settings into the new repository', () => {
    expect(cloneArgs('https://example.com/a.git', '/repos/.cloning-a')).toEqual(['clone', '--quiet', '-c', 'core.filemode=false', '-c', 'core.autocrlf=false', '--', 'https://example.com/a.git', '/repos/.cloning-a']);
  });
});
