/**
 * The workspace worker (services doc: "git for one repo, one move at a time: checkout, worktree,
 * commit, merge, gather"; reports WorkspaceReady, Committed {sha}, Merged {sha} or Conflict {files}).
 * It does these effects of contracts/engine.ts: commit, worktree, snapshot, list, files, save,
 * integrate, gather, work. `root` is the run checkout: a git repository on the run branch.
 *
 * Every expectation is taken from the effect's own comment in contracts/engine.ts, the engine spec
 * (§4, §5) or the services doc; each test names its line. A crash can leave an effect half done and
 * the engine asks again (spec §5: "Resume or a crash gives up what was in flight"), so every effect
 * here must also be safe to perform twice.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EffectInput } from '@flowbench/contracts';
import { TEST_HARNESS, TEST_PLACE } from '@flowbench/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { missing, workspaceWorker } from '../sut.js';
import { dress, makeRepo, type Repo } from '../support/repo.js';
import { perform, recorder, type Worker } from './ctx.js';

const repos: Repo[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) r.dispose();
});
function runCheckout(files?: Record<string, string>): Repo {
  const r = makeRepo(files);
  dress(r); // a run checkout is dressed: .work/ is ignored (W2)
  r.git('checkout', '-q', '-b', 'fb/run-1');
  repos.push(r);
  return r;
}
const head = (r: Repo, ref = 'HEAD') => r.git('rev-parse', ref);

describe.skipIf(!workspaceWorker)(`workspace worker${workspaceWorker ? '' : ` (${missing('@flowbench/engine/workers workspaceWorker')})`}`, () => {
  const W = async (o: { root: string }): Promise<Worker> => {
    if (!workspaceWorker) throw new Error('no workspace worker bound');
    return workspaceWorker(o);
  };
  const go = async <E extends EffectInput>(r: Repo, e: E) => perform(await W({ root: r.root }), e, recorder().ctx);

  it('serves only the run it was made for: work pinned to another starting commit is refused, and nothing is done (F3)', async () => {
    const r = runCheckout();
    r.write('draft.md', 'not yet');
    const w = await W({ root: r.root });
    const other = recorder({ pinned: { harness: TEST_HARNESS, place: { ...TEST_PLACE, base: 'f'.repeat(40) } } });
    await expect(w.perform({ kind: 'commit', message: 'from elsewhere' }, other.ctx)).rejects.toThrow();
    expect(r.dirty()).toContain('?? draft.md');
  });

  describe('snapshot: "the outputs as they are now (content hashes, null = missing)"', () => {
    it('a missing file is null; a file is a hash that follows its content, not its time', async () => {
      const r = runCheckout({ 'a.md': 'one' });
      const s1 = (await go(r, { kind: 'snapshot', inst: 'main:x', paths: ['a.md', 'b.md'] })).hashes;
      expect(s1['b.md']).toBeNull();
      expect(typeof s1['a.md']).toBe('string');
      writeFileSync(join(r.root, 'a.md'), 'one'); // same content, new mtime
      expect((await go(r, { kind: 'snapshot', inst: 'main:x', paths: ['a.md'] })).hashes['a.md']).toBe(s1['a.md']);
      writeFileSync(join(r.root, 'a.md'), 'two');
      expect((await go(r, { kind: 'snapshot', inst: 'main:x', paths: ['a.md'] })).hashes['a.md']).not.toBe(s1['a.md']);
    });

    it('reads where the instance works (cwd), and answers every path asked, nothing else', async () => {
      const r = runCheckout();
      r.git('worktree', 'add', '-q', '-b', 'fb/w', join(r.root, '.work/w'));
      writeFileSync(join(r.root, '.work/w/only-here.md'), 'x');
      const s = (await go(r, { kind: 'snapshot', inst: 'main:x', paths: ['only-here.md'], cwd: join(r.root, '.work/w') })).hashes;
      expect(Object.keys(s)).toEqual(['only-here.md']);
      expect(s['only-here.md']).not.toBeNull();
    });
  });

  describe('worktree: "a git worktree for one attempt of an instance; asked again for the same attempt, it answers the same worktree"', () => {
    it('gives each instance its own folder on its own branch, starting from the run branch', async () => {
      const r = runCheckout();
      r.write('base.md', 'run work');
      r.commit('run work');
      const a = await go(r, { kind: 'worktree', inst: 'main:build#1', attempt: 1 });
      const b = await go(r, { kind: 'worktree', inst: 'main:build#2', attempt: 1 });
      expect(a.dir).not.toBe(b.dir);
      expect(a.branch).not.toBe(b.branch);
      for (const x of [a, b]) {
        expect(existsSync(join(x.dir, 'base.md')), 'it starts from what the run branch holds').toBe(true);
        expect(r.git('-C', x.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(x.branch);
      }
    });

    it('asked again for the same attempt (after a crash), it answers the same worktree, untouched', async () => {
      const r = runCheckout();
      const a = await go(r, { kind: 'worktree', inst: 'main:build#1', attempt: 1 });
      writeFileSync(join(a.dir, 'half.md'), 'work before the crash');
      const again = await go(r, { kind: 'worktree', inst: 'main:build#1', attempt: 1 });
      expect(again).toEqual(a);
      expect(r.git('-C', again.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(again.branch);
      expect(existsSync(join(again.dir, 'half.md')), 'what was there is still there').toBe(true);
    });

    it('a new attempt of the same instance gets its own worktree and branch', async () => {
      const r = runCheckout();
      const one = await go(r, { kind: 'worktree', inst: 'main:build#1', attempt: 1 });
      const two = await go(r, { kind: 'worktree', inst: 'main:build#1', attempt: 2 });
      expect(two.dir).not.toBe(one.dir);
      expect(two.branch).not.toBe(one.branch);
    });
  });

  describe('commit: "commit the run checkout (before a step that works in its own worktree)"', () => {
    it('commits what is uncommitted, so a worktree made next starts from it', async () => {
      const r = runCheckout();
      r.write('draft.md', 'from the step before');
      await go(r, { kind: 'commit', message: 'before build' });
      expect(r.dirty()).toEqual([]);
      expect(r.git('show', 'HEAD:draft.md')).toBe('from the step before');
    });
    it('commits as the repository’s own identity; with none, it fails with git’s answer and invents no author', async () => {
      const r = runCheckout();
      r.write('a.md', 'a');
      await go(r, { kind: 'commit', message: 'as the repo' });
      expect(r.git('log', '-1', '--format=%an <%ae>')).toBe('Test <test@example.invalid>');
      r.git('config', '--unset', 'user.name');
      r.git('config', '--unset', 'user.email');
      r.write('b.md', 'b');
      const head = r.git('rev-parse', 'HEAD');
      const w = await W({ root: r.root });
      await expect(w.perform({ kind: 'commit', message: 'no one' }, recorder().ctx)).rejects.toThrow(); // git's own words differ by version and machine, so only the refusal is checked
      expect(r.git('rev-parse', 'HEAD')).toBe(head);
    });
    it('with nothing to commit it succeeds and adds no commit', async () => {
      const r = runCheckout();
      const before = head(r);
      await go(r, { kind: 'commit', message: 'nothing' });
      expect(head(r)).toBe(before);
    });
  });

  describe('save: "commit an instance\'s work in its worktree; answers its branch"', () => {
    it('commits the worktree and answers the branch that holds the work', async () => {
      const r = runCheckout();
      const wt = await go(r, { kind: 'worktree', inst: 'main:build#1', attempt: 1 });
      writeFileSync(join(wt.dir, 'feature.ts'), 'export const x = 1;\n');
      const s = await go(r, { kind: 'save', inst: 'main:build#1', message: 'build · 1', cwd: wt.dir });
      expect(s.branch).toBe(wt.branch);
      expect(r.git('show', `${wt.branch}:feature.ts`)).toBe('export const x = 1;');
      expect(r.git('-C', wt.dir, 'status', '--porcelain')).toBe('');
    });
    it('saving twice (a crash after the commit) adds no second commit', async () => {
      const r = runCheckout();
      const wt = await go(r, { kind: 'worktree', inst: 'main:build#1', attempt: 1 });
      writeFileSync(join(wt.dir, 'f.md'), 'x');
      await go(r, { kind: 'save', inst: 'main:build#1', message: 'm', cwd: wt.dir });
      const after = head(r, wt.branch);
      await go(r, { kind: 'save', inst: 'main:build#1', message: 'm', cwd: wt.dir });
      expect(head(r, wt.branch)).toBe(after);
    });
  });

  describe('integrate: "merge instances\' branches into the run branch"', () => {
    async function twoBranches(r: Repo, a: Record<string, string>, b: Record<string, string>) {
      const out: string[] = [];
      for (const [i, files] of [a, b].entries()) {
        const wt = await go(r, { kind: 'worktree', inst: `main:build#${String(i + 1)}`, attempt: 1 });
        for (const [p, t] of Object.entries(files)) writeFileSync(join(wt.dir, p), t);
        await go(r, { kind: 'save', inst: `main:build#${i + 1}`, message: `build · ${i + 1}`, cwd: wt.dir });
        out.push(wt.branch);
      }
      return out;
    }

    it('merges every branch when they do not touch the same lines', async () => {
      const r = runCheckout();
      const branches = await twoBranches(r, { 'a.md': 'A' }, { 'b.md': 'B' });
      expect(await go(r, { kind: 'integrate', inst: 'main:build', branches })).toEqual({ kind: 'integrate', ok: true, head: { commit: head(r), branch: 'fb/run-1' } });
      expect(r.read('a.md')).toBe('A');
      expect(r.read('b.md')).toBe('B');
      expect(r.git('rev-parse', '--abbrev-ref', 'HEAD'), 'the run stays on its branch').toBe('fb/run-1');
    });

    it('a conflict answers the branch and the files, and leaves the run checkout clean, as before the merge', async () => {
      const r = runCheckout({ 'cart.ts': 'base\n' });
      const before = head(r);
      const branches = await twoBranches(r, { 'cart.ts': 'from one\n' }, { 'cart.ts': 'from two\n' });
      const res = await go(r, { kind: 'integrate', inst: 'main:build', branches });
      if (res.ok) throw new Error('two branches that change the same line merged cleanly');
      // the two branches touch the same line: whichever merges second is the one that conflicts
      expect(branches).toContain(res.branch);
      expect(res.files).toEqual(['cart.ts']);
      expect(r.dirty(), 'no half merge or conflict markers left behind').toEqual([]);
      expect(existsSync(join(r.root, '.git', 'MERGE_HEAD'))).toBe(false);
      expect(r.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('fb/run-1');
      // nothing the run branch held before is lost (git exits 0 when it is an ancestor)
      expect(() => r.git('merge-base', '--is-ancestor', before, 'HEAD')).not.toThrow();
    });

    it('merging a branch that is already merged (asked again after a crash) is harmless', async () => {
      const r = runCheckout();
      const branches = await twoBranches(r, { 'a.md': 'A' }, { 'b.md': 'B' });
      await go(r, { kind: 'integrate', inst: 'main:build', branches });
      const after = head(r);
      expect(await go(r, { kind: 'integrate', inst: 'main:build', branches })).toEqual({ kind: 'integrate', ok: true, head: { commit: head(r), branch: 'fb/run-1' } });
      expect(head(r)).toBe(after);
    });
  });

  describe('list: "an item list, one line per item"', () => {
    it('`match` (a regular expression) keeps only the lines it matches, in file order', async () => {
      const r = runCheckout({ 'plan.md': '# Plan\n\n- item one\n- item two\n\nNotes\n- item three\n' });
      const all = await go(r, { kind: 'list', inst: 'main:each', list: 'plan.md', match: '^- item t', max: 100 });
      expect(all.lines).toEqual(['- item two', '- item three']);
    });
    it('without `match`, every list line is an item and nothing else is (schema: ArtifactType.items)', async () => {
      const r = runCheckout({ 'plan.md': '# Plan\n\nSome words first.\n\n- first\n- second\n' });
      expect(await go(r, { kind: 'list', inst: 'main:each', list: 'plan.md', max: 100 })).toEqual({ kind: 'list', lines: ['- first', '- second'] });
    });
    it('a list longer than `max` answers max + 1 lines: enough for the engine to say it is too long, never the whole file (B3)', async () => {
      const r = runCheckout({ 'plan.md': Array.from({ length: 50 }, (_, i) => `- item ${String(i + 1)}`).join('\n') + '\n' });
      const got = await go(r, { kind: 'list', inst: 'main:each', list: 'plan.md', max: 3 });
      expect(got.lines).toEqual(['- item 1', '- item 2', '- item 3', '- item 4']);
    });
    it('a list file that is not there answers null, so the engine can ask the person', async () => {
      const r = runCheckout();
      expect(await go(r, { kind: 'list', inst: 'main:each', list: 'nope.md', max: 100 })).toEqual({ kind: 'list', lines: null });
    });
  });

  describe('files: "files a nested workflow or copy starts from"', () => {
    it('copies and writes what it is told, making folders as needed; doing it twice gives the same files', async () => {
      const r = runCheckout({ 'brief.md': 'the brief' });
      const e: EffectInput = { kind: 'files', inst: 'main:sub#1', copy: [{ from: 'brief.md', to: '.work/copies/1/brief.md' }], write: [{ to: '.work/copies/1/item.md', text: '- item 1\n' }] };
      await go(r, e);
      await go(r, e);
      expect(r.read('.work/copies/1/brief.md')).toBe('the brief');
      expect(r.read('.work/copies/1/item.md')).toBe('- item 1\n');
    });
  });

  // outputs under .work/: a path outside it is read differently by implementations (assumption W7, open)
  describe('gather: "merge what each copy wrote (tpl with {n}) into the block\'s output, in copy order, each under its item"', () => {
    it('puts every copy’s output in copy order, each after its own item line', async () => {
      const r = runCheckout();
      for (const n of [3, 1, 2]) r.write(`.work/copies/${n}/out.md`, `result of ${n}\n`);
      const res = await go(r, { kind: 'gather', inst: 'main:sub', out: '.work/all.md', tpl: '.work/copies/{n}/out.md', copies: [{ n: 1, line: '- one' }, { n: 2, line: '- two' }, { n: 3, line: '- three' }] });
      expect(res).toMatchObject({ kind: 'gather', ok: true });
      const text = r.read('.work/all.md');
      // "under its item" fixes the order, not the markup: the item's words, with or without its list marker
      const at = (s: string) => text.indexOf(s);
      for (const s of ['one', 'result of 1', 'two', 'result of 2', 'three', 'result of 3']) expect(at(s), s).toBeGreaterThanOrEqual(0);
      expect(at('one')).toBeLessThan(at('result of 1'));
      expect(at('result of 1')).toBeLessThan(at('two'));
      expect(at('two')).toBeLessThan(at('result of 2'));
      expect(at('result of 2')).toBeLessThan(at('three'));
    });
    it('gathering twice gives the same file, not the copies twice', async () => {
      const r = runCheckout();
      r.write('.work/copies/1/out.md', 'only\n');
      const e: EffectInput = { kind: 'gather', inst: 'main:sub', out: '.work/all.md', tpl: '.work/copies/{n}/out.md', copies: [{ n: 1, line: '- one' }] };
      await go(r, e);
      const once = r.read('.work/all.md');
      await go(r, e);
      expect(r.read('.work/all.md')).toBe(once);
    });
  });

  describe('work: "what the repository holds as the run ends"', () => {
    it('counts commits made on the run branch and files left uncommitted, as git sees them', async () => {
      // the worker exists before the run commits anything, so any base it counts from is before these two
      const r = runCheckout();
      const w = await W({ root: r.root });
      r.write('one.md', '1');
      r.commit('one');
      r.write('two.md', '2');
      r.commit('two');
      for (const f of ['x.md', 'y.md', 'z.md']) r.write(f, 'dirty');
      const res = await perform(w, { kind: 'work' }, recorder().ctx);
      expect(res.branch).toBe('fb/run-1');
      expect(res.commits).toBe(2);
      expect(res.dirty).toBe(3);
    });
  });
});
