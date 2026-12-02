/**
 * Add a repo from the Run dialog (runs/repos.ts): the computer's folder picker is a fake here.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agentOf, configStore, createRepos, createRunManager, realPath, type PickFolder } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-repos-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const ENV = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@local', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@local' };
Object.assign(process.env, ENV);
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let n = 0;
function setup(envDirs: string[] = []) {
  const root = join(TMP, `root${++n}`);
  const cfg = configStore(root);
  const answers: Array<string | undefined> = [];
  const asked: string[] = [];
  const pick: PickFolder = async ({ title }) => {
    asked.push(title);
    return answers.shift();
  };
  const mk = () => createRunManager({ root, readDirs: envDirs, agent: () => ({ agent: agentOf('claude')! }), recents: cfg, repos: cfg });
  const runs = mk();
  return { root, cfg, runs, repos: createRepos(runs, { pick }), answers, asked, mk };
}
const dir = (name: string, files: Record<string, string> = {}) => {
  const d = join(TMP, name);
  mkdirSync(d, { recursive: true });
  for (const [f, t] of Object.entries(files)) writeFileSync(join(d, f), t);
  return realPath(d);
};

describe('add a repo from the Run dialog', { timeout: 60_000 }, () => {
  it('adds a folder picked on the computer, keeps it across a restart, and takes it off again', async () => {
    const { runs, repos, answers, asked, cfg, mk } = setup();
    const d = dir('picked', { 'a.txt': 'x\n' });
    expect(await repos.addExisting()).toEqual({ ok: true, cancelled: true }); // cancelled in the picker
    answers.push(d);
    expect(await repos.addExisting()).toMatchObject({ ok: true, path: d, text: 'Added picked. It is not a git repository yet.' });
    expect(asked[0]).toMatch(/Choose a repository folder/);
    expect(runs.known(d)).toBe(d);
    expect((await runs.folders()).find((f) => f.path === d)).toMatchObject({ added: true, git: { repo: false } });
    expect(cfg.repos()).toEqual([d]);
    // a restart reads it back from config.json, with no env
    expect(mk().known(d)).toBe(d);
    // added twice: once
    answers.push(d);
    expect(await repos.addExisting()).toMatchObject({ text: 'picked is already in the list.' });
    expect(cfg.repos()).toEqual([d]);
    // make it a git repo: what was there is the first commit, on main
    expect(repos.init(d).text).toMatch(/git repository on main; what was there is its first commit/);
    expect(sh(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
    expect(sh(d, 'ls-files').trim()).toBe('a.txt');
    expect(() => repos.init(d)).toThrow(/already/);
    // off the list; the folder stays
    expect(repos.remove(d).text).toMatch(/off the list/);
    expect(runs.known(d)).toBeUndefined();
    expect(existsSync(join(d, 'a.txt'))).toBe(true);
  });

  it('refuses a whole drive or the home folder, and a folder from FLOWBENCH_READ_DIRS cannot be removed here', async () => {
    const env = dir('fromenv');
    const { repos, answers } = setup([env]);
    answers.push('/');
    await expect(repos.addExisting()).rejects.toThrow(/whole drive or your home folder/);
    expect(() => repos.remove(env)).toThrow(/FLOWBENCH_READ_DIRS/);
  });

  it('creates a new repository beside a repo in the list, or where the person picked', async () => {
    const parent = dir('work');
    const env = dir('work/existing');
    const { runs, repos, answers, cfg } = setup([env]);
    expect(repos.suggestedPlace()).toBe(parent);
    const r = repos.create({ name: 'todo-app', place: parent });
    expect(r).toMatchObject({ ok: true, path: join(parent, 'todo-app'), text: 'Created todo-app on main.' });
    expect(readFileSync(join(r.path, 'README.md'), 'utf8')).toBe('# todo-app\n');
    expect(sh(r.path, 'log', '--format=%s').trim()).toBe('First commit');
    expect(sh(r.path, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
    expect(sh(r.path, 'status', '--porcelain')).toBe('');
    expect(runs.known(r.path)).toBe(r.path);
    expect(cfg.repos()).toEqual([r.path]);
    // never over something that is there
    expect(() => repos.create({ name: 'todo-app', place: parent })).toThrow(/already exists/);
    expect(() => repos.create({ name: '../x', place: parent })).toThrow(/letters, digits/);
    expect(() => repos.create({ name: 'con', place: parent })).toThrow(/letters, digits/);
    // a place the browser names that nobody picked on the computer
    const other = dir('other');
    expect(() => repos.create({ name: 'b', place: other })).toThrow(/Choose that folder on your computer/);
    answers.push(other);
    expect(await repos.pickPlace()).toEqual({ ok: true, path: other });
    expect(repos.create({ name: 'b', place: other }).path).toBe(join(other, 'b'));
  });
});
