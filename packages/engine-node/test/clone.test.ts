/**
 * ADR-0048 and ADR-0054 item 2: the engine's own clone of a repository, a run's checkout made from
 * it, the harness laid over it and hidden from git, and the run branch shown back in the person's
 * repository. The proof that matters most: after all of it, the person's repository holds
 * exactly what it held, plus the run's own branch under flowbench/.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_LAYOUT } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { CLONE_FSYNC, Workspace, applyEffects, cloneIn, commitIn, credentialHost, dropMirror, layOverlay, makeRunPlace, mirrorBranch, originRepository, originUrl, keepDurable, readAt, repositoryOfUrl, removeRunPlace, syncClone, withoutSignIn, type DressEffect } from '../src/index.js';
import { sh, tmp } from './support.js';

/** The person's repository: main with a README and a script, a remote, a local identity, and uncommitted work. */
function person(): string {
  const dir = tmp('fb-person-');
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'me@example.invalid');
  sh(dir, 'config', 'user.name', 'Me');
  sh(dir, 'remote', 'add', 'origin', 'https://example.invalid/me/app.git');
  writeFileSync(join(dir, 'README.md'), '# app\n');
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'go.sh'), 'echo go\n');
  chmodSync(join(dir, 'bin', 'go.sh'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  sh(dir, 'branch', 'feature');
  // work in progress the person has not committed: never part of a run
  writeFileSync(join(dir, 'README.md'), '# app, being edited\n');
  writeFileSync(join(dir, 'draft.md'), 'not committed\n');
  return dir;
}

/** Everything about the person's repository a run must leave as it was: refs (but the run's own), HEAD, status, the working tree's files. */
function stateOf(dir: string): unknown {
  const refs = sh(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => l !== '' && !l.startsWith('refs/heads/flowbench/'));
  return { refs, head: sh(dir, 'symbolic-ref', 'HEAD'), status: sh(dir, 'status', '--porcelain=v1', '--untracked-files=all'), readme: readFileSync(join(dir, 'README.md'), 'utf8'), config: sh(dir, 'config', '--local', '--list') };
}

const DRESS: DressEffect[] = [
  { op: 'write', path: '.flowbench/dress.pending.json', content: '{}\n', mode: 'plain' },
  { op: 'write', path: '.claude/agents/planner.md', content: '# planner\n', mode: 'plain' },
  { op: 'write', path: '.flowbench/scripts/check.sh', content: 'exit 0\n', mode: 'exec' },
  { op: 'write', path: 'bin/go.sh', content: 'echo go, dressed\n', mode: 'keep' },
  { op: 'write', path: '.flowbench/lock.json', content: '{"harness":{"hash":"x"}}\n', mode: 'plain' },
  { op: 'remove', path: '.flowbench/dress.pending.json' },
];

describe("the engine's clone (ADR-0054 item 2)", () => {
  it('is a bare clone in the engine data folder, with the person\'s identity and branches, their origin as its one remote, and never their run branches as its own', async () => {
    const src = person();
    sh(src, 'branch', 'flowbench/run-old');
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'org/app'));
    expect(clone).toBe(join(data, 'clones', 'org', 'app.git'));
    expect(sh(clone, 'rev-parse', '--is-bare-repository').trim()).toBe('true');
    expect(sh(clone, 'remote').trim()).toBe('origin');
    expect(sh(clone, 'config', 'remote.origin.url').trim()).toBe('https://example.invalid/me/app.git');
    expect(sh(clone, 'config', 'user.name').trim()).toBe('Me');
    expect(await commitIn(clone, 'main')).toBe(sh(src, 'rev-parse', 'main').trim());
    expect(await commitIn(clone, 'feature')).toBe(sh(src, 'rev-parse', 'feature').trim());
    // the person's copy of a run branch comes along, out of the way of the clone's own run branches
    expect(await commitIn(clone, 'flowbench/run-old')).toBeUndefined();
    expect(sh(clone, 'rev-parse', 'refs/source/flowbench/run-old').trim()).toBe(sh(src, 'rev-parse', 'main').trim());
    expect(await commitIn(clone, 'nope')).toBeUndefined();
    expect(() => cloneIn(data, '../x')).toThrow('not a repository name');
  });

  it('a fetch never moves a run branch back, and follows the person\'s branches as they change', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: DRESS });
    writeFileSync(join(place.checkout, 'work.md'), 'work\n');
    sh(place.checkout, 'add', '-A');
    sh(place.checkout, 'commit', '-qm', 'work');
    const start = sh(place.checkout, 'rev-parse', 'HEAD').trim();
    await mirrorBranch(clone, src, 'flowbench/run-1');
    // the person moves the mirror back by hand, and adds a commit on main and a new remote
    sh(src, 'branch', '-f', 'flowbench/run-1', 'main');
    writeFileSync(join(src, 'new.md'), 'x\n');
    sh(src, 'add', 'new.md');
    sh(src, 'commit', '-qm', 'more');
    sh(src, 'remote', 'set-url', 'origin', 'https://example.invalid/me/moved.git');
    await syncClone(src, clone);
    expect(sh(clone, 'rev-parse', 'refs/heads/flowbench/run-1').trim()).toBe(start);
    expect(await commitIn(clone, 'main')).toBe(sh(src, 'rev-parse', 'main').trim());
    // the origin follows the person's
    expect(sh(clone, 'config', 'remote.origin.url').trim()).toBe('https://example.invalid/me/moved.git');
  });

  it('reads a commit, never the working tree: what the person has not committed is not there', async () => {
    const src = person();
    const clone = await syncClone(src, cloneIn(tmp('fb-data-'), 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const r = await readAt(clone, base, ['README.md', 'draft.md', 'missing.md'], ['bin/']);
    expect(r.files).toEqual({ 'README.md': '# app\n' });
    expect(r.under).toEqual({ 'bin/go.sh': 'echo go\n' });
    await expect(readAt(clone, 'main', [], [])).rejects.toThrow('not a full commit id');
  });

  it('refuses a source that is not a repository, naming it', async () => {
    const plain = tmp('fb-plain-');
    await expect(syncClone(plain, cloneIn(tmp('fb-data-'), 'x'))).rejects.toThrow(`${plain} is not a git repository`);
    await expect(syncClone(join(plain, 'gone'), cloneIn(tmp('fb-data-'), 'x'))).rejects.toThrow('is not there');
  });
});

describe("a run pushes to the person's origin, and only there (ADR-0048 amendment 5)", () => {
  /** The person's repository with `origin` (`bare`: a bare repository standing for their host; `none`; else that URL), and a run's checkout with a commit of its own. */
  async function runCheckout(origin = 'bare') {
    const src = person();
    const host = tmp('fb-host-');
    sh(host, 'init', '--bare', '-q');
    if (origin === 'none') sh(src, 'remote', 'remove', 'origin');
    else sh(src, 'remote', 'set-url', 'origin', origin === 'bare' ? host : origin);
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: [] });
    writeFileSync(join(place.checkout, 'work.md'), 'work\n');
    sh(place.checkout, 'add', '-A');
    sh(place.checkout, 'commit', '-qm', 'work');
    return { src, clone, place, host };
  }
  /** A push as an agent or a script would run it in the run's checkout: git's own words, never a credential prompt. */
  const push = (cwd: string, ...args: string[]) => spawnSync('git', ['push', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

  it("a workflow's push lands on the origin, from the run's checkout and from an attempt's worktree; the person's repository gets only the mirror", async () => {
    const { src, place, host } = await runCheckout();
    const before = sh(src, 'for-each-ref');
    const r = push(place.checkout, '-u', 'origin', 'HEAD:refs/heads/feature-x');
    expect(r.status, r.stderr).toBe(0);
    expect(sh(host, 'rev-parse', 'refs/heads/feature-x').trim()).toBe(sh(place.checkout, 'rev-parse', 'HEAD').trim());
    const ws = new Workspace(place);
    const wt = await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    if (wt.kind !== 'worktree') throw new Error('expected a worktree');
    expect(push(wt.dir, 'origin', 'HEAD:refs/heads/from-attempt').status).toBe(0);
    expect(sh(host, 'for-each-ref', '--format=%(refname)').trim().split('\n')).toEqual(['refs/heads/feature-x', 'refs/heads/from-attempt']);
    // the push never went through the person's repository
    expect(sh(src, 'for-each-ref')).toBe(before);
  });

  it('with no origin there is no remote: a push fails in git\'s own words, and the engine names none in its place', async () => {
    const { clone, place } = await runCheckout('none');
    expect(sh(clone, 'remote').trim()).toBe('');
    const r = push(place.checkout, 'origin', 'HEAD');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("'origin' does not appear to be a git repository");
    expect(push(place.checkout).stderr).toContain('No configured push destination');
  });

  it('the origin is given without the sign-in its URL carries, and no helper of the machine is ever asked', async () => {
    const { clone } = await runCheckout('https://me:ghp_notreal@example.invalid/me/app.git');
    expect(sh(clone, 'config', 'remote.origin.url').trim()).toBe('https://me@example.invalid/me/app.git');
    expect(sh(clone, 'config', '--local', '--get-all', 'credential.helper')).toBe('\n');
    expect(sh(clone, 'config', '--local', '--list')).not.toContain('ghp_notreal');
  });

  it("a clone made before loses amendment 3's no-push settings and every remote but the person's origin, and gets the engine's helper after the cleared ones", async () => {
    const src = person();
    const clone = cloneIn(tmp('fb-data-'), 'app');
    mkdirSync(join(clone, '..'), { recursive: true });
    sh(join(clone, '..'), 'init', '--bare', '-q', clone);
    sh(clone, 'remote', 'add', 'flowbench-source', src);
    sh(clone, 'remote', 'add', 'origin', 'https://example.invalid/old/app.git');
    sh(clone, 'config', 'remote.origin.pushurl', 'https://example.invalid/elsewhere.git');
    sh(clone, 'config', 'url.flowbench-no-push://.pushInsteadOf', '');
    sh(clone, 'config', 'push.default', 'nothing');
    await syncClone(src, clone, undefined, { helper: '!true' });
    await syncClone(src, clone, undefined, { helper: '!true' });
    expect(sh(clone, 'remote').trim()).toBe('origin');
    expect(sh(clone, 'config', 'remote.origin.url').trim()).toBe('https://example.invalid/me/app.git');
    expect(sh(clone, 'config', 'remote.origin.fetch').trim()).toBe('+refs/heads/*:refs/remotes/origin/*');
    const local = sh(clone, 'config', '--local', '--list');
    for (const gone of ['pushurl', 'pushinsteadof', 'push.default']) expect(local).not.toContain(gone);
    expect(sh(clone, 'config', '--local', '--get-all', 'credential.helper').split('\n')).toEqual(['', '!true', '']);
    expect(await commitIn(clone, 'main')).toBe(sh(src, 'rev-parse', 'main').trim());
  });

  it("the engine's mirror still shows the run branch in the person's repository, and nothing else of theirs moves", async () => {
    const { src, clone, place } = await runCheckout();
    const before = stateOf(src);
    await mirrorBranch(clone, src, 'flowbench/run-1');
    expect(sh(src, 'rev-parse', 'flowbench/run-1').trim()).toBe(sh(place.checkout, 'rev-parse', 'HEAD').trim());
    expect(stateOf(src)).toEqual(before);
    expect(existsSync(join(src, '.git', 'FETCH_HEAD'))).toBe(false);
  });

  it('reads an origin as the clone needs it: a relative path from the person\'s folder, the sign-in dropped, the host git asks a credential for', async () => {
    const src = person();
    sh(src, 'remote', 'set-url', 'origin', '../upstream.git');
    expect(await originUrl(src)).toBe(join(src, '..', 'upstream.git'));
    sh(src, 'remote', 'remove', 'origin');
    expect(await originUrl(src)).toBeUndefined();
    expect(withoutSignIn('https://user:tok@github.com/o/r.git')).toBe('https://user@github.com/o/r.git');
    expect(withoutSignIn('https://tok@github.com/o/r.git')).toBe('https://tok@github.com/o/r.git');
    expect(withoutSignIn('https://:tok@github.com/o/r.git')).toBe('https://github.com/o/r.git');
    expect(withoutSignIn('git@github.com:o/r.git')).toBe('git@github.com:o/r.git');
    expect(credentialHost('https://me@GitHub.com/o/r.git')).toBe('https://github.com');
    expect(credentialHost('http://git.example.invalid:8080/r.git')).toBe('http://git.example.invalid:8080');
    for (const none of ['git@github.com:o/r.git', 'ssh://git@github.com/o/r.git', 'git://h/r.git', '/srv/r.git', 'file:///srv/r.git']) expect(credentialHost(none)).toBeUndefined();
  });
});

describe('the run\'s harness, laid over its checkout and never committed (ADR-0048 item 2, as amended)', () => {
  it('is in the checkout as the effects say, hidden from git: a workflow\'s own git add -A and commit never take it, and the person\'s repository gets only the run branch', async () => {
    const src = person();
    const before = stateOf(src);
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: DRESS });
    await mirrorBranch(clone, src, 'flowbench/run-1');
    expect(stateOf(src)).toEqual(before);
    expect(sh(src, 'rev-parse', 'flowbench/run-1').trim()).toBe(base);

    // the harness is there, modes as the effects say: exec, plain, and keep (the person's executable
    // stays executable); a Windows file has no mode bits, so there only the content is the effect's
    const modeOf = (p: string) => (process.platform === 'win32' ? undefined : statSync(join(place.checkout, p)).mode & 0o777);
    const posix = (m: number) => (process.platform === 'win32' ? undefined : m);
    expect(readFileSync(join(place.checkout, '.claude/agents/planner.md'), 'utf8')).toBe('# planner\n');
    expect(modeOf('.flowbench/scripts/check.sh')).toBe(posix(0o755));
    expect(modeOf('.claude/agents/planner.md')).toBe(posix(0o644));
    expect(readFileSync(join(place.checkout, 'bin/go.sh'), 'utf8')).toBe('echo go, dressed\n');
    expect(modeOf('bin/go.sh')).toBe(posix(0o755));
    expect(existsSync(join(place.checkout, '.flowbench/dress.pending.json'))).toBe(false);
    // the uncommitted work is not in the run
    expect(existsSync(join(place.checkout, 'draft.md'))).toBe(false);
    // git sees nothing of it
    expect(sh(place.checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    // a step that commits everything it sees commits its work, never the harness
    writeFileSync(join(place.checkout, 'feature.md'), 'work\n');
    sh(place.checkout, 'add', '-A');
    sh(place.checkout, 'commit', '-qm', 'the step\'s work');
    expect(sh(place.checkout, 'diff', '--name-only', `${base}..HEAD`).trim()).toBe('feature.md');
    expect(sh(place.checkout, 'show', 'HEAD:bin/go.sh')).toBe('echo go\n');
    // the person's own excludes and the clone's other branches are untouched
    expect(stateOf(src)).toEqual(before);
  });

  it('is laid over every worktree a step works in, hidden there too', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: DRESS });
    const ws = new Workspace(place);
    const wt = await ws.perform({ kind: 'worktree', inst: 'main:code', attempt: 1 });
    const dir = (wt as { dir: string }).dir;
    expect(readFileSync(join(dir, '.claude/agents/planner.md'), 'utf8')).toBe('# planner\n');
    expect(readFileSync(join(dir, 'bin/go.sh'), 'utf8')).toBe('echo go, dressed\n');
    expect(sh(dir, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l !== '' && !l.includes('.work/'))).toEqual([]);
    writeFileSync(join(dir, 'code.md'), 'code\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', 'code');
    expect(sh(dir, 'diff', '--name-only', `${base}..HEAD`).trim().split('\n').filter((f) => !f.startsWith('.work/'))).toEqual(['code.md']);
  });

  it('takes tracked files off and adds odd names without ever staging either', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const odd: DressEffect[] = [
      { op: 'remove', path: 'README.md' },
      { op: 'removeTree', path: 'bin' },
      { op: 'write', path: 'docs/a b[1]#!.md', content: 'odd\n', mode: 'plain' },
    ];
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: odd });
    expect(existsSync(join(place.checkout, 'README.md'))).toBe(false);
    expect(existsSync(join(place.checkout, 'bin'))).toBe(false);
    expect(readFileSync(join(place.checkout, 'docs/a b[1]#!.md'), 'utf8')).toBe('odd\n');
    expect(sh(place.checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    sh(place.checkout, 'commit', '-qam', 'all', '--allow-empty');
    expect(sh(place.checkout, 'diff', '--name-only', `${base}..HEAD`).trim()).toBe('');
    // laid again over the same checkout (a restart), it stays hidden and the exclude file names each path once
    await layOverlay(place.checkout, odd);
    const exclude = readFileSync(join(clone, 'info', 'exclude'), 'utf8');
    expect(exclude.split('\n').filter((l) => l.includes('a\\ b'))).toHaveLength(1);
    expect(sh(place.checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('a continue starts from the old run\'s work with the new version\'s harness over it: no conflict, whatever the versions change', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const v1: DressEffect[] = [{ op: 'write', path: '.claude/agents/planner.md', content: '# v1\n', mode: 'plain' }, { op: 'write', path: 'bin/go.sh', content: 'echo v1\n', mode: 'keep' }];
    const old = await makeRunPlace(clone, join(data, 'runs', 'old'), 'old', { base, branch: 'flowbench/run-old', layout: RUN_LAYOUT, overlay: v1 });
    writeFileSync(join(old.checkout, 'note.md'), 'work\n');
    sh(old.checkout, 'add', '-A');
    sh(old.checkout, 'commit', '-qm', 'work');
    const work = sh(old.checkout, 'rev-parse', 'HEAD').trim();

    const v2: DressEffect[] = [{ op: 'write', path: '.claude/agents/planner.md', content: '# v2\n', mode: 'plain' }, { op: 'write', path: 'bin/go.sh', content: 'echo v2\n', mode: 'keep' }];
    const next = await makeRunPlace(clone, join(data, 'runs', 'new'), 'new', { base: work, branch: 'flowbench/run-new', layout: RUN_LAYOUT, overlay: v2 });
    expect(sh(next.checkout, 'rev-parse', 'HEAD').trim()).toBe(work);
    expect(readFileSync(join(next.checkout, 'note.md'), 'utf8')).toBe('work\n');
    expect(readFileSync(join(next.checkout, '.claude/agents/planner.md'), 'utf8')).toBe('# v2\n');
    expect(readFileSync(join(next.checkout, 'bin/go.sh'), 'utf8')).toBe('echo v2\n');
    expect(sh(next.checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('never writes into .git or outside the checkout, also through a link the repository holds', async () => {
    const src = person();
    const outside = tmp('fb-outside-');
    symlinkSync(outside, join(src, 'out'));
    sh(src, 'add', 'out');
    sh(src, 'commit', '-qm', 'a link');
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base: (await commitIn(clone, 'main')) ?? '', branch: 'flowbench/run-1', layout: RUN_LAYOUT });
    expect(() => {
      applyEffects(place.checkout, [{ op: 'write', path: '.git/hooks/post-commit', content: 'x', mode: 'exec' }]);
    }).toThrow("inside git's own folder");
    expect(() => {
      applyEffects(place.checkout, [{ op: 'write', path: 'out/evil.sh', content: 'x', mode: 'exec' }]);
    }).toThrow('leads outside');
    expect(() => {
      applyEffects(place.checkout, [{ op: 'write', path: '../x', content: 'x', mode: 'plain' }]);
    }).toThrow('not a path inside');
    expect(existsSync(join(outside, 'evil.sh'))).toBe(false);
    // a removal takes the folders it leaves empty with it
    applyEffects(place.checkout, [{ op: 'write', path: 'a/b/c.md', content: 'x', mode: 'plain' }]);
    applyEffects(place.checkout, [{ op: 'remove', path: 'a/b/c.md' }]);
    expect(existsSync(join(place.checkout, 'a'))).toBe(false);
    applyEffects(place.checkout, [{ op: 'write', path: 't/u/v.md', content: 'x', mode: 'plain' }, { op: 'removeTree', path: 't/u' }]);
    expect(existsSync(join(place.checkout, 't'))).toBe(false);
  });

  it('the mirror is only ever a flowbench/ branch, and deleting it twice deletes it once', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    await expect(mirrorBranch(clone, src, 'main')).rejects.toThrow('not under flowbench/');
    await expect(dropMirror(src, 'main')).rejects.toThrow('not under flowbench/');
    await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base: (await commitIn(clone, 'main')) ?? '', branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: DRESS });
    await mirrorBranch(clone, src, 'flowbench/run-1');
    expect(await dropMirror(src, 'flowbench/run-1')).toBe(true);
    expect(await dropMirror(src, 'flowbench/run-1')).toBe(false);
    // the run's own folder and branch go from the clone
    expect(await removeRunPlace(clone, join(data, 'runs', 'r1'), ['flowbench/run-1'])).toEqual({ files: true, branches: ['flowbench/run-1'] });
  });

  it('a restart takes the run branch while it is at its base, and refuses one that moved elsewhere', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const dir = join(data, 'runs', 'r1');
    await makeRunPlace(clone, dir, 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: DRESS });
    // the folder is lost before the run's log was written: the branch is still at the base
    await removeRunPlace(clone, dir, []);
    const again = await makeRunPlace(clone, dir, 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT, overlay: DRESS });
    expect(sh(again.checkout, 'rev-parse', 'HEAD').trim()).toBe(base);
    expect(readFileSync(join(again.checkout, '.claude/agents/planner.md'), 'utf8')).toBe('# planner\n');
    // a branch that moved elsewhere is someone else's: refused
    await removeRunPlace(clone, dir, []);
    writeFileSync(join(src, 'other.md'), 'x\n');
    sh(src, 'add', 'other.md');
    sh(src, 'commit', '-qm', 'other');
    await syncClone(src, clone);
    sh(clone, 'branch', '-f', 'flowbench/run-1', 'main');
    await expect(makeRunPlace(clone, dir, 'r1', { base, branch: 'flowbench/run-1' , layout: RUN_LAYOUT})).rejects.toThrow('has moved');
  });
});

describe("the run's repository, as its origin names it (ADR-0047 amendment 1)", () => {
  it('reads owner/name from https, ssh and scp-style addresses, without a sign-in, .git or a trailing slash', () => {
    expect(repositoryOfUrl('https://github.com/acme/shop.git')).toBe('acme/shop');
    expect(repositoryOfUrl('https://x-access-token:secret@github.com/acme/shop/\n')).toBe('acme/shop');
    expect(repositoryOfUrl('ssh://git@github.com:22/acme/shop.git')).toBe('acme/shop');
    expect(repositoryOfUrl('git@github.com:acme/shop.git')).toBe('acme/shop');
    expect(repositoryOfUrl('https://gitlab.example/group/sub/shop')).toBe('group/sub/shop');
  });

  it('names nothing for a local path, a file URL or a path that is not owner/name', () => {
    expect(repositoryOfUrl('/srv/git/shop.git')).toBeUndefined();
    expect(repositoryOfUrl('C:/repos/shop')).toBeUndefined();
    expect(repositoryOfUrl('C:\\repos\\shop')).toBeUndefined();
    expect(repositoryOfUrl('file:///srv/git/shop.git')).toBeUndefined();
    expect(repositoryOfUrl('https://github.com/shop')).toBeUndefined();
    expect(repositoryOfUrl('../shop')).toBeUndefined();
  });

  it("reads the origin of the repository the run's branch is made in, and only that remote", async () => {
    const dir = person();
    expect(await originRepository(dir)).toBe('me/app');
    sh(dir, 'remote', 'rename', 'origin', 'upstream');
    // another remote is never picked in its place
    expect(await originRepository(dir)).toBeUndefined();
  });
});

describe("the clone's writes reach the disk before git says they are written (ADR-0062, W31)", () => {
  it('a new clone and one made before get core.fsync; a value already set is kept as it is', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    expect(sh(clone, 'config', '--local', 'core.fsync').trim()).toBe(CLONE_FSYNC);
    expect(CLONE_FSYNC).toBe('committed,index');
    // a clone made before this rule: the setting comes at its next sync, or at a run's resume
    sh(clone, 'config', '--local', '--unset', 'core.fsync');
    await keepDurable(clone);
    expect(sh(clone, 'config', '--local', 'core.fsync').trim()).toBe(CLONE_FSYNC);
    sh(clone, 'config', '--local', '--unset', 'core.fsync');
    await syncClone(src, clone);
    expect(sh(clone, 'config', '--local', 'core.fsync').trim()).toBe(CLONE_FSYNC);
    // an operator's own choice stays
    sh(clone, 'config', '--local', 'core.fsync', 'all');
    await syncClone(src, clone);
    await keepDurable(clone);
    expect(sh(clone, 'config', '--local', 'core.fsync').trim()).toBe('all');
  });

  it('a git that cannot read or write the setting is named', async () => {
    const said = (code: number) => (_cwd: string, args: readonly string[]) => Promise.resolve(args.includes('--get') ? { code, stdout: '', stderr: 'fatal: bad config line 3' } : { code: 255, stdout: '', stderr: 'error: could not lock config file' });
    await expect(keepDurable('/nowhere/app.git', said(3))).rejects.toThrow('Could not read the git settings of /nowhere/app.git: fatal: bad config line 3');
    await expect(keepDurable('/nowhere/app.git', said(1))).rejects.toThrow('Could not set how /nowhere/app.git writes to the disk: error: could not lock config file');
  });
});
