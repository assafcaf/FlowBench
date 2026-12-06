/**
 * ADR-0048 and ADR-0054 item 2: the engine's own clone of a repository, a run's checkout made from
 * it, the harness laid down as the run branch's first commit, and the run branch shown back in the
 * person's repository. The proof that matters most: after all of it, the person's repository holds
 * exactly what it held, plus the run's own branch under flowbench/.
 */
import { chmodSync, existsSync, readFileSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyEffects, cloneIn, commitIn, dropMirror, layDown, makeRunPlace, mirrorBranch, readAt, removeRunPlace, syncClone, type DressEffect } from '../src/index.js';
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
  it('is a bare clone in the engine data folder, with the person\'s remotes and identity, their branches, and never their run branches as its own', async () => {
    const src = person();
    sh(src, 'branch', 'flowbench/run-old');
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'org/app'));
    expect(clone).toBe(join(data, 'clones', 'org', 'app.git'));
    expect(sh(clone, 'rev-parse', '--is-bare-repository').trim()).toBe('true');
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

  it('a fetch never moves a run branch back, and follows the person\'s branches and remotes as they change', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1' });
    const start = await layDown(place, { effects: DRESS, message: 'Dress' });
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

describe('the run branch (ADR-0048)', () => {
  it('starts with the harness as its first commit, and the person\'s repository is left exactly as it was but for the run\'s own branch', async () => {
    const src = person();
    const before = stateOf(src);
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1' });
    const start = await layDown(place, { effects: DRESS, message: 'Dress with demo 1.0 (#abcd1234)' });
    await mirrorBranch(clone, src, 'flowbench/run-1');

    expect(stateOf(src)).toEqual(before);
    expect(sh(src, 'rev-parse', 'flowbench/run-1').trim()).toBe(start);
    // one commit on the base, holding the dress and nothing else
    expect(sh(place.checkout, 'rev-list', '--parents', '-n', '1', start).trim().split(' ')).toEqual([start, base]);
    expect(sh(place.checkout, 'log', '-1', '--format=%s', start).trim()).toBe('Dress with demo 1.0 (#abcd1234)');
    expect(sh(place.checkout, 'show', '--name-only', '--format=', start).trim().split('\n').sort()).toEqual(['.claude/agents/planner.md', '.flowbench/lock.json', '.flowbench/scripts/check.sh', 'bin/go.sh']);
    expect(sh(place.checkout, 'log', '-1', '--format=%an', start).trim()).toBe('Me');
    // modes as the effects say: exec, plain, and keep (the person's executable stays executable)
    expect(statSync(join(place.checkout, '.flowbench/scripts/check.sh')).mode & 0o777).toBe(0o755);
    expect(statSync(join(place.checkout, '.claude/agents/planner.md')).mode & 0o777).toBe(0o644);
    expect(statSync(join(place.checkout, 'bin/go.sh')).mode & 0o777).toBe(0o755);
    expect(existsSync(join(place.checkout, '.flowbench/dress.pending.json'))).toBe(false);
    // the uncommitted work is not in the run
    expect(existsSync(join(place.checkout, 'draft.md'))).toBe(false);
    expect(readFileSync(join(place.checkout, 'README.md'), 'utf8')).toBe('# app\n');
  });

  it('a base that holds the harness already gets no commit: the run starts from the base', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base, branch: 'flowbench/run-1' });
    expect(await layDown(place, { effects: [], message: 'Dress' })).toBe(base);
  });

  it('a continue merges the old run\'s work after the dress; a conflict is refused, naming the file', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const old = await makeRunPlace(clone, join(data, 'runs', 'old'), 'old', { base, branch: 'flowbench/run-old' });
    writeFileSync(join(old.checkout, 'note.md'), 'work\n');
    sh(old.checkout, 'add', 'note.md');
    sh(old.checkout, 'commit', '-qm', 'work');
    const work = sh(old.checkout, 'rev-parse', 'HEAD').trim();

    const place = await makeRunPlace(clone, join(data, 'runs', 'new'), 'new', { base, branch: 'flowbench/run-new' });
    const start = await layDown(place, { effects: DRESS, message: 'Dress', carry: { commit: work, message: 'Continue old: its work' } });
    expect(sh(place.checkout, 'rev-list', '--parents', '-n', '1', start).trim().split(' ').slice(2)).toEqual([work]);
    expect(readFileSync(join(place.checkout, 'note.md'), 'utf8')).toBe('work\n');

    writeFileSync(join(old.checkout, '.claude-x'), 'x\n');
    mkdirSync(join(old.checkout, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(old.checkout, '.claude', 'agents', 'planner.md'), '# theirs\n');
    sh(old.checkout, 'add', '-A');
    sh(old.checkout, 'commit', '-qm', 'conflicting');
    const clash = await makeRunPlace(clone, join(data, 'runs', 'c'), 'c', { base, branch: 'flowbench/run-c' });
    await expect(layDown(clash, { effects: DRESS, message: 'Dress', carry: { commit: sh(old.checkout, 'rev-parse', 'HEAD').trim(), message: 'Continue' } })).rejects.toThrow('conflicts with the new version in .claude/agents/planner.md');
  });

  it('a continue from its own start carries only the old run\'s work, never its harness; work that clashes with the new harness is refused', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    // the old run: its own dress, then its work
    const old = await makeRunPlace(clone, join(data, 'runs', 'old'), 'old', { base, branch: 'flowbench/run-old' });
    const oldStart = await layDown(old, { effects: [{ op: 'write', path: '.claude/agents/planner.md', content: '# v1\n', mode: 'plain' }], message: 'Dress v1' });
    writeFileSync(join(old.checkout, 'note.md'), 'work\n');
    sh(old.checkout, 'add', 'note.md');
    sh(old.checkout, 'commit', '-qm', 'work');
    const work = sh(old.checkout, 'rev-parse', 'HEAD').trim();

    const place = await makeRunPlace(clone, join(data, 'runs', 'new'), 'new', { base, branch: 'flowbench/run-new' });
    const start = await layDown(place, { effects: DRESS, message: 'Dress v2', carry: { commit: work, message: 'Continue old: its work', since: oldStart } });
    expect(sh(place.checkout, 'rev-list', '--parents', '-n', '1', start).trim().split(' ').slice(2)).toEqual([work]);
    expect(sh(place.checkout, 'log', '-1', '--format=%s').trim()).toBe('Continue old: its work');
    expect(readFileSync(join(place.checkout, 'note.md'), 'utf8')).toBe('work\n');
    expect(readFileSync(join(place.checkout, '.claude', 'agents', 'planner.md'), 'utf8')).toBe('# planner\n');
    expect(sh(place.checkout, 'status', '--porcelain').trim()).toBe('');

    // the old run's own work edits a file the new harness writes too: refused, naming it
    writeFileSync(join(old.checkout, '.claude', 'agents', 'planner.md'), '# edited by the run\n');
    sh(old.checkout, 'commit', '-qam', 'edit the agent');
    const clash = await makeRunPlace(clone, join(data, 'runs', 'c'), 'c', { base, branch: 'flowbench/run-c' });
    await expect(layDown(clash, { effects: DRESS, message: 'Dress v2', carry: { commit: sh(old.checkout, 'rev-parse', 'HEAD').trim(), message: 'Continue', since: oldStart } })).rejects.toThrow('conflicts with the new version in .claude/agents/planner.md');
  });

  it('never writes into .git or outside the checkout, also through a link the repository holds', async () => {
    const src = person();
    const outside = tmp('fb-outside-');
    symlinkSync(outside, join(src, 'out'));
    sh(src, 'add', 'out');
    sh(src, 'commit', '-qm', 'a link');
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base: (await commitIn(clone, 'main')) ?? '', branch: 'flowbench/run-1' });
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
    const place = await makeRunPlace(clone, join(data, 'runs', 'r1'), 'r1', { base: (await commitIn(clone, 'main')) ?? '', branch: 'flowbench/run-1' });
    await layDown(place, { effects: DRESS, message: 'Dress' });
    await mirrorBranch(clone, src, 'flowbench/run-1');
    expect(await dropMirror(src, 'flowbench/run-1')).toBe(true);
    expect(await dropMirror(src, 'flowbench/run-1')).toBe(false);
    // the run's own folder and branch go from the clone
    expect(await removeRunPlace(clone, join(data, 'runs', 'r1'), ['flowbench/run-1'])).toEqual({ files: true, branches: ['flowbench/run-1'] });
  });

  it('a restart finds the run branch at its start and checks it out again', async () => {
    const src = person();
    const data = tmp('fb-data-');
    const clone = await syncClone(src, cloneIn(data, 'app'));
    const base = (await commitIn(clone, 'main')) ?? '';
    const dir = join(data, 'runs', 'r1');
    const place = await makeRunPlace(clone, dir, 'r1', { base, branch: 'flowbench/run-1' });
    const start = await layDown(place, { effects: DRESS, message: 'Dress' });
    // the folder is lost (another machine, a cleaned volume): the branch holds the start
    await removeRunPlace(clone, dir, []);
    const again = await makeRunPlace(clone, dir, 'r1', { base, branch: 'flowbench/run-1', start });
    expect(again.start).toBe(start);
    expect(sh(again.checkout, 'rev-parse', 'HEAD').trim()).toBe(start);
    // a branch that moved elsewhere is someone else's: refused
    await removeRunPlace(clone, dir, []);
    writeFileSync(join(src, 'other.md'), 'x\n');
    sh(src, 'add', 'other.md');
    sh(src, 'commit', '-qm', 'other');
    await syncClone(src, clone);
    sh(clone, 'branch', '-f', 'flowbench/run-1', 'main');
    await expect(makeRunPlace(clone, dir, 'r1', { base, branch: 'flowbench/run-1', start })).rejects.toThrow('has moved');
  });
});
