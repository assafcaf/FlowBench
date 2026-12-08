/**
 * ADR-0062: after a hard reboot the engine's clone may hold an empty object or a torn ref. The
 * check at a run's first effect reads what the run stands on, names the first part that does not
 * read (by the repository's name only), reads no further than the newest commits of the run, and
 * never reads what only the base reaches. Every case is a real repository damaged as a power cut
 * leaves it.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_LAYOUT } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { STORE_CHECK_COMMITS, StoreDamaged, cloneIn, makeRunPlace, storeHolds, syncClone, type GitResult, type RunPlace } from '../src/index.js';
import { sh, tmp } from './support.js';

/** A run on the engine's clone of a small repository: its base holds a file only it reaches and a folder. */
async function aRun(): Promise<{ clone: string; place: RunPlace; data: string }> {
  const src = tmp('fb-person-');
  sh(src, 'init', '-q', '-b', 'main');
  sh(src, 'config', 'user.email', 'me@example.invalid');
  sh(src, 'config', 'user.name', 'Me');
  writeFileSync(join(src, 'README.md'), '# app\n');
  writeFileSync(join(src, 'base-only.md'), 'only the base has this\n');
  mkdirSync(join(src, 'lib'));
  writeFileSync(join(src, 'lib', 'a.ts'), 'export {};\n');
  sh(src, 'add', '-A');
  sh(src, 'commit', '-qm', 'base');
  const data = tmp('fb-data-');
  const clone = await syncClone(src, cloneIn(data, 'org/app'));
  const base = sh(clone, 'rev-parse', 'main').trim();
  const place = await makeRunPlace(clone, join(data, 'places', 'r1'), 'r1', { base, branch: 'flowbench/run-1', layout: RUN_LAYOUT });
  // the run's own work: a file it adds then drops, then one it keeps
  commit(place.checkout, 'gone.md', 'the run wrote this, then removed it\n');
  sh(place.checkout, 'rm', '-q', 'gone.md');
  sh(place.checkout, 'commit', '-qm', 'drop');
  commit(place.checkout, 'work.md', 'the run keeps this\n');
  return { clone, place, data };
}

function commit(dir: string, file: string, text: string): void {
  writeFileSync(join(dir, file), text);
  sh(dir, 'add', '--', file);
  sh(dir, 'commit', '-qm', file);
}

/** The object as a power cut leaves it: its loose file there and empty (read-only files are made writable first, as Windows needs). */
function empty(clone: string, oid: string): () => void {
  const file = join(clone, 'objects', oid.slice(0, 2), oid.slice(2));
  if (!existsSync(file)) throw new Error(`${oid} is not a loose object in ${clone}`);
  const bytes = sh(clone, 'cat-file', '-p', oid);
  chmodSync(file, 0o644);
  const kind = sh(clone, 'cat-file', '-t', oid).trim();
  writeFileSync(file, '');
  // what puts it back: the same object written again
  return () => {
    rmSync(file, { force: true });
    if (kind !== 'blob') throw new Error('only a blob is put back here');
    const back = join(tmp('fb-back-'), 'blob');
    writeFileSync(back, bytes);
    sh(clone, 'hash-object', '-w', '--', back);
  };
}

async function damage(clone: string, place: RunPlace): Promise<StoreDamaged> {
  try {
    await storeHolds(clone, place, 'org/app');
  } catch (e) {
    if (e instanceof StoreDamaged) return e;
    throw e;
  }
  throw new Error('the check passed');
}

describe("the engine's clone is checked before a run's first effect (ADR-0062)", () => {
  it('a whole store passes, with an attempt worktree on its own branch', async () => {
    const { clone, place } = await aRun();
    const wt = join(place.worktrees, 'main-write-a1');
    sh(place.checkout, 'worktree', 'add', '-q', '-b', 'flowbench/r1-main-write-a1', wt, 'HEAD');
    commit(wt, 'code.md', 'code\n');
    // a folder that is not a worktree of the run: nothing to check
    writeFileSync(join(place.worktrees, 'stray.txt'), 'x\n');
    mkdirSync(join(place.worktrees, 'not-a-worktree'));
    await expect(storeHolds(clone, place, 'org/app')).resolves.toBeUndefined();
    // a run that has made no worktree yet
    rmSync(place.worktrees, { recursive: true, force: true });
    sh(clone, 'worktree', 'prune');
    await expect(storeHolds(clone, place, 'org/app')).resolves.toBeUndefined();
  });

  it('an empty head object of the run branch is named with the branch, its short id and git\'s words, and no path of this machine', async () => {
    const { clone, place, data } = await aRun();
    const head = sh(clone, 'rev-parse', 'flowbench/run-1').trim();
    empty(clone, head);
    const e = await damage(clone, place);
    expect(e.name).toBe('StoreDamaged');
    expect(e.part).toBe('object');
    expect(e.message).toMatch(new RegExp(`^The engine's copy of org/app is damaged: the branch flowbench/run-1 points at ${head.slice(0, 7)}, which cannot be read \\(git: error: .*${head.slice(2)}.*\\)\\. FlowBench does not repair it\\. Retry checks it again\\.$`));
    expect(e.message).not.toContain(data);
    expect(e.message).not.toContain(data.replace(/\\/g, '/'));
  });

  it('an empty blob the run committed is named by its short id', async () => {
    const { clone, place } = await aRun();
    const blob = sh(clone, 'rev-parse', 'flowbench/run-1:work.md').trim();
    const back = empty(clone, blob);
    const e = await damage(clone, place);
    expect(e.part).toBe('object');
    expect(e.message).toContain(`an object the run stands on, ${blob.slice(0, 7)}, cannot be read`);
    // put back, the next check passes
    back();
    await expect(storeHolds(clone, place, 'org/app')).resolves.toBeUndefined();
  });

  it('an empty ref file is named as a ref, and a run branch that is gone as gone', async () => {
    const { clone, place } = await aRun();
    const ref = join(clone, 'refs', 'heads', 'flowbench', 'run-1');
    const at = sh(clone, 'rev-parse', 'flowbench/run-1');
    writeFileSync(ref, '');
    const torn = await damage(clone, place);
    expect(torn.part).toBe('ref');
    expect(torn.message).toContain('the branch flowbench/run-1 cannot be read (git: warning: ignoring broken ref refs/heads/flowbench/run-1)');
    writeFileSync(ref, at);
    await expect(storeHolds(clone, place, 'org/app')).resolves.toBeUndefined();
    rmSync(ref);
    const gone = await damage(clone, place);
    expect(gone.message).toBe("The engine's copy of org/app is damaged: the run branch flowbench/run-1 is not there. FlowBench does not repair it. Retry checks it again.");
  });

  it("a damaged head of an attempt worktree's branch is named with that branch", async () => {
    const { clone, place } = await aRun();
    const wt = join(place.worktrees, 'main-write-a1');
    sh(place.checkout, 'worktree', 'add', '-q', '-b', 'flowbench/r1-main-write-a1', wt, 'HEAD');
    commit(wt, 'code.md', 'code\n');
    const head = sh(clone, 'rev-parse', 'flowbench/r1-main-write-a1').trim();
    empty(clone, head);
    const e = await damage(clone, place);
    expect(e.message).toContain(`the branch flowbench/r1-main-write-a1 points at ${head.slice(0, 7)}, which cannot be read`);
  });

  it('an unreadable base commit, or its root folder, is named as the base', async () => {
    const a = await aRun();
    empty(a.clone, a.place.base);
    const commitGone = await damage(a.clone, a.place);
    expect(commitGone.part).toBe('base');
    expect(commitGone.message).toContain(`the run's base commit ${a.place.base.slice(0, 7)} cannot be read (git: error: `);
    const b = await aRun();
    const tree = sh(b.clone, 'rev-parse', `${b.place.base}^{tree}`).trim();
    empty(b.clone, tree);
    const treeGone = await damage(b.clone, b.place);
    expect(treeGone.part).toBe('base');
    expect(treeGone.message).toContain(`the root folder of the run's base commit ${b.place.base.slice(0, 7)} (${tree.slice(0, 7)}) cannot be read`);
  });

  it('never reads an object only the base reaches', async () => {
    const { clone, place } = await aRun();
    empty(clone, sh(clone, 'rev-parse', `${place.base}:base-only.md`).trim());
    await expect(storeHolds(clone, place, 'org/app')).resolves.toBeUndefined();
  });

  it(`reads the newest ${String(STORE_CHECK_COMMITS)} commits of the run and no older one (W30)`, async () => {
    const { clone, place } = await aRun();
    // the blob only the run's first commit holds; then more commits than the bound, written at once
    const old = sh(clone, 'rev-parse', 'flowbench/run-1~2:gone.md').trim();
    const from = sh(clone, 'rev-parse', 'flowbench/run-1').trim();
    const lines: string[] = [];
    for (let i = 1; i <= STORE_CHECK_COMMITS; i += 1) {
      lines.push('commit refs/heads/flowbench/run-1', `committer t <t@t> ${String(1_700_000_000 + i)} +0000`, 'data 1', 'c');
      if (i === 1) lines.push(`from ${from}`);
      lines.push('M 100644 inline n.txt', `data ${String(String(i).length)}`, String(i), '');
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: clone, input: `${lines.join('\n')}\n` });
    expect(sh(clone, 'rev-list', '--count', `${place.base}..flowbench/run-1`).trim()).toBe(String(STORE_CHECK_COMMITS + 3));
    empty(clone, old);
    // past the bound: not read
    await expect(storeHolds(clone, place, 'org/app')).resolves.toBeUndefined();
    // a wider bound reaches it
    await expect(storeHolds(clone, place, 'org/app', undefined, { commits: STORE_CHECK_COMMITS + 3 })).rejects.toThrow(`an object the run stands on, ${old.slice(0, 7)}, cannot be read`);
  });

  it("names what git says when it fails in another way, and a base commit that names no tree", async () => {
    const place: RunPlace = { runId: 'r1', files: '/x/f', checkout: '/x/c', worktrees: '/nowhere/wt', base: 'a'.repeat(40), branch: 'flowbench/run-1' };
    const answer = (by: (args: readonly string[]) => GitResult) => (_cwd: string, args: readonly string[]) => Promise.resolve(by(args));
    const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
    const noTree = answer(() => ok('author me\n'));
    await expect(storeHolds('/data/clones/app.git', place, 'app', noTree)).rejects.toThrow(`the run's base commit aaaaaaa names no tree. FlowBench`);
    const refFails = answer((args) => (args[0] === 'cat-file' ? ok(`tree ${'b'.repeat(40)}\n`) : args[0] === 'ls-tree' ? ok('') : { code: 128, stdout: '', stderr: 'fatal: unable to read /data/clones/app.git/packed-refs\n' }));
    await expect(storeHolds('/data/clones/app.git', place, 'app', refFails)).rejects.toThrow('the branch flowbench/run-1 cannot be read (git: fatal: unable to read app/packed-refs)');
    const walkFails = answer((args) => (args[0] === 'cat-file' ? ok(`tree ${'b'.repeat(40)}\n`) : args[0] === 'rev-list' ? { code: 128, stdout: '', stderr: 'fatal: out of memory\n' } : ok(`${'c'.repeat(40)}\n`)));
    await expect(storeHolds('/data/clones/app.git', place, 'app', walkFails)).rejects.toThrow('an object the run stands on cannot be read (git: fatal: out of memory)');
    const silent = answer((args) => (args[0] === 'cat-file' ? { code: 128, stdout: '', stderr: '' } : ok('')));
    await expect(storeHolds('/data/clones/app.git', place, 'app', silent)).rejects.toThrow("the run's base commit aaaaaaa cannot be read (git: git exited 128)");
    // a place found only to read its files names no branch: the base alone is checked
    const { branch: _none, ...unbranched } = place;
    await expect(storeHolds('/data/clones/app.git', unbranched, 'app', answer((args) => ok(args[0] === 'cat-file' ? `tree ${'b'.repeat(40)}\n` : '')))).resolves.toBeUndefined();
  });
});
