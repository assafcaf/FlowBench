/**
 * ADR-0048 amendment 5: a run's push credential is one the person granted, answered by the engine to
 * that run's folder only, for its origin's host only, and written nowhere: not in the clone's or
 * the checkout's files, not in the environment of what git runs.
 */
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_LAYOUT } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { Workspace, cloneIn, commitIn, makeRunPlace, pushKeeper, pushSocketIn, syncClone, type PushKeeper } from '../src/index.js';
import { sh, tmp } from './support.js';

const TOKEN = 'ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE';
const ORIGIN = 'https://example.invalid/me/app.git';

const open: PushKeeper[] = [];
afterEach(async () => {
  for (const k of open.splice(0)) await k.close();
});

/** What git would be given for a push to `url` from `cwd`, asked as git asks: no prompt, only helpers. Asked from another process, as an agent's git is: the engine answers meanwhile. */
function fill(cwd: string, url: string): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    // GIT_TRACE: a failure shows how git ran the helper, on every platform
    const c = spawn('git', ['credential', 'fill'], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_TRACE: '1' } });
    let out = '';
    let err = '';
    c.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    c.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    c.on('error', reject);
    c.on('close', (code) => {
      resolve({ ok: code === 0, out, err });
    });
    c.stdin.end(`url=${url}\n\n`);
  });
}

/** Every file under `dir`, as text. */
function everything(dir: string): string {
  let out = '';
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p, { throwIfNoEntry: false });
    if (st === undefined) continue;
    if (st.isDirectory()) out += everything(p);
    else if (st.isFile()) out += readFileSync(p, 'latin1');
  }
  return out;
}

/** The engine's clone with its helper, and two runs' checkouts in it. */
async function twoRuns(values: Record<string, string> = { GH_PUSH: TOKEN }) {
  const src = tmp('fb-person-');
  sh(src, 'init', '-q', '-b', 'main');
  sh(src, 'config', 'user.email', 'me@example.invalid');
  sh(src, 'config', 'user.name', 'Me');
  sh(src, 'remote', 'add', 'origin', ORIGIN);
  sh(src, 'commit', '-q', '--allow-empty', '-m', 'base');
  const data = tmp('fb-data-');
  const keeper = await pushKeeper({ dataDir: data, value: (n) => values[n] });
  open.push(keeper);
  const clone = await syncClone(src, cloneIn(data, 'app'), undefined, { helper: keeper.helper });
  const base = (await commitIn(clone, 'main')) ?? '';
  const a = await makeRunPlace(clone, join(data, 'runs', 'a'), 'a', { base, branch: 'flowbench/run-a', layout: RUN_LAYOUT, overlay: [] });
  const b = await makeRunPlace(clone, join(data, 'runs', 'b'), 'b', { base, branch: 'flowbench/run-b', layout: RUN_LAYOUT, overlay: [] });
  return { data, clone, keeper, a, b, runA: join(data, 'runs', 'a'), runB: join(data, 'runs', 'b') };
}

describe("a run's push credential (ADR-0048 amendment 5)", () => {
  it('is answered to the run granted it, in its checkout and its worktrees, for its origin\'s host only', async () => {
    const { keeper, a, runA } = await twoRuns();
    keeper.grant(runA, { origin: ORIGIN, secret: 'GH_PUSH' });
    const got = await fill(a.checkout, ORIGIN);
    expect(got.ok, `${got.err}\nhelper: ${keeper.helper}\ncheckout: ${a.checkout}`).toBe(true);
    expect(got.out).toContain(`password=${TOKEN}`);
    expect(got.out).toContain('username=x-access-token');
    const wt = await new Workspace(a).perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    if (wt.kind !== 'worktree') throw new Error('expected a worktree');
    expect((await fill(wt.dir, ORIGIN)).out).toContain(`password=${TOKEN}`);
    // another repository on another host is not the origin: nothing for it
    expect((await fill(a.checkout, 'https://elsewhere.invalid/x/y.git')).ok).toBe(false);
    expect((await fill(a.checkout, 'http://example.invalid/me/app.git')).ok).toBe(false);
  });

  it('with no grant there is no credential: git fails in its own words, nothing is filled in', async () => {
    const { keeper, b, runA } = await twoRuns();
    keeper.grant(runA, { origin: ORIGIN, secret: 'GH_PUSH' });
    const got = await fill(b.checkout, ORIGIN);
    expect(got.ok).toBe(false);
    expect(got.out).not.toContain(TOKEN);
    expect(got.err).toContain('terminal prompts disabled');
  });

  it('a grant forgotten, or a secret the machine no longer holds, answers nothing', async () => {
    const values: Record<string, string> = { GH_PUSH: TOKEN };
    const { keeper, a, runA } = await twoRuns(values);
    keeper.grant(runA, { origin: ORIGIN, secret: 'GH_PUSH' });
    delete values['GH_PUSH'];
    expect((await fill(a.checkout, ORIGIN)).ok).toBe(false);
    values['GH_PUSH'] = TOKEN;
    keeper.forget(runA);
    expect((await fill(a.checkout, ORIGIN)).ok).toBe(false);
  });

  it('an engine started again on the same data folder answers through the clone\'s helper setting as it is', async () => {
    const { data, keeper, a, runA } = await twoRuns();
    const helper = keeper.helper;
    await keeper.close();
    const again = await pushKeeper({ dataDir: data, value: () => TOKEN });
    open.push(again);
    expect(again.helper).toBe(helper);
    again.grant(runA, { origin: ORIGIN, secret: 'GH_PUSH' });
    expect((await fill(a.checkout, ORIGIN)).out).toContain(TOKEN);
  });

  it('the user the origin names is the one git is given', async () => {
    const { keeper, a, runA } = await twoRuns();
    keeper.grant(runA, { origin: 'https://me@example.invalid/me/app.git', secret: 'GH_PUSH' });
    expect((await fill(a.checkout, 'https://me@example.invalid/me/app.git')).out).toContain('username=me');
  });

  it('the value is written nowhere: not in the clone, the run\'s folder or the engine\'s helper, and not in the environment of what git runs', async () => {
    const { data, keeper, a, runA } = await twoRuns();
    keeper.grant(runA, { origin: ORIGIN, secret: 'GH_PUSH' });
    expect((await fill(a.checkout, ORIGIN)).out).toContain(TOKEN);
    expect(everything(data)).not.toContain(TOKEN);
    // what a hook or an alias git runs sees: no value in its environment
    const env = spawnSync('git', ['-c', 'alias.env=!env', 'env'], { cwd: a.checkout, encoding: 'utf8' }).stdout;
    expect(env).not.toContain(TOKEN);
    expect(keeper.helper).not.toContain(TOKEN);
  });

  it('listens where only the engine\'s user can ask, and on Windows on a named pipe; two engines on one data folder never share one', () => {
    expect(pushSocketIn('/data/engine', 'a1b2', 'linux')).toBe(join('/data/engine', 'push', 'a1b2.sock'));
    expect(pushSocketIn(`/${'x'.repeat(120)}`, 'a1b2', 'linux')).toMatch(/flowbench-push-[0-9a-f]{12}-a1b2\.sock$/);
    expect(pushSocketIn('C:\\data', 'a1b2', 'win32')).toMatch(/^\\\\\.\\pipe\\flowbench-push-[0-9a-f]{12}-a1b2$/);
  });
});
