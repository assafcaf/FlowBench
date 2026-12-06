/**
 * ADR-0035: a step reaches its run as the harness contract writes it. In a run folder the engine
 * owns (ADR-0022), a script gets its arguments exactly as the plan gives them, `.work/runs/<run>/…`
 * names the run's own files from the run checkout and every worktree, and the harness's
 * `.flowbench/bin/fb.sh` reaches the run kit (config, default-branch, path, put).
 */
import { RUN_LAYOUT } from '@flowbench/contracts';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerCtx } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { RUN_KIT_PATH, RUN_KIT_SH, Workspace, makeRunPlace, readDirsOf, nodeWorkers, runFolder, runScript, runTurn, scriptEnv, type RunPlace, type TurnCall } from '../src/index.js';
import { BASH, TOOLS, dress, present, sh, tmp } from './support.js';

/** The entry point every dressed harness holds (packages/kit), which hands its calls to the run kit. */
const ENTRY = readFileSync(fileURLToPath(new URL('../../kit/files/payload/flowbench/bin/fb.sh', import.meta.url)), 'utf8');
const KIT = readFileSync(RUN_KIT_SH, 'utf8');
const never = new AbortController().signal;
const env = scriptEnv(process.env);
/** A path as the kit gives it to bash: `/` separators on Windows too (FLOWBENCH_ROOT). */
const bashPath = (p: string): string => p.replaceAll('\\', '/');

/**
 * A scripts-only workflow's script, as authors write them for the harness contract: it takes only
 * a path inside a run's folder, and uses fb.sh for a run file, a repository value and the default branch.
 */
const BUILD = [
  'set -euo pipefail',
  'out="${1:?usage: build <path>}"',
  'case "$out" in *.work/runs/*/*) ;; *) echo "usage: build <path in the run folder>, got $out" >&2; exit 2 ;; esac',
  'run="${out##*.work/runs/}"; run="${run%%/*}"',
  'env_file="$(bash .flowbench/bin/fb.sh path "$run" run.env)"',
  'branch="$(sed -n "s/^branch=//p" "$env_file")"',
  '{ echo "cmd=$(bash .flowbench/bin/fb.sh config test_command)"; echo "default=$(bash .flowbench/bin/fb.sh default-branch)"; echo "branch=$branch"; echo "on=$(git rev-parse --abbrev-ref HEAD)"; } >"$out"',
  'printf "noted\\n" | bash .flowbench/bin/fb.sh put "$run" notes/n.md',
  '',
].join('\n');

/** The shipped reference workflow's merge script (tests/scenarios/workflows/ship-v2.json), as a repo runs it. */
const MERGE = ((JSON.parse(readFileSync(fileURLToPath(new URL('../../../tests/scenarios/workflows/ship-v2.json', import.meta.url)), 'utf8')) as { library: { scripts: Array<{ name: string; body: string }> } }).library.scripts.find((s) => s.name === 'merge-to-main')?.body ?? '');

/** A clone dressed with `build`, its config and the fb.sh entry point; `.work/` deliberately not ignored. */
function clone(): { dir: string; base: string } {
  const dir = tmp('fb-kit-clone-');
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 't');
  dress(dir, { build: { file: '.flowbench/scripts/build.sh', body: BUILD }, merge: { file: '.flowbench/scripts/merge.sh', body: MERGE } });
  mkdirSync(join(dir, '.flowbench', 'bin'), { recursive: true });
  writeFileSync(join(dir, '.flowbench', 'bin', 'fb.sh'), ENTRY);
  writeFileSync(join(dir, '.flowbench', 'config.env'), 'test_command=npm test\n# a comment\nquoted="a b"\n');
  writeFileSync(join(dir, 'README.md'), 'base\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  return { dir, base: sh(dir, 'rev-parse', 'HEAD').trim() };
}

const ctxOf = (place: RunPlace, branch: string): WorkerCtx => ({
  runId: place.runId,
  id: 'e1',
  signal: never,
  progress: () => undefined,
  permission: () => Promise.resolve(undefined),
  onMessage: () => undefined,
  pinned: { harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'shop', base: place.base, branch } },
});

/** A run in a folder of the engine's own, with its kit in place. */
async function run(from?: (c: { dir: string; base: string }) => { base: string; baseRef?: string }): Promise<{ c: { dir: string; base: string }; place: RunPlace; ws: Workspace }> {
  const c = clone();
  const pin = from?.(c) ?? { base: c.base };
  const place = await makeRunPlace(c.dir, runFolder(tmp('fb-kit-data-'), 'run-1', RUN_LAYOUT), 'run-1', { base: pin.base, branch: 'flowbench/run-1', layout: RUN_LAYOUT });
  const ws = new Workspace(place);
  ws.prepareKit(KIT, { repo: 'shop', branch: 'flowbench/run-1', base: pin.base, ...(pin.baseRef !== undefined ? { baseRef: pin.baseRef } : {}) });
  return { c, place, ws };
}

/** The harness's own fb.sh, called as a step calls it, from `cwd`. */
function fb(ws: Workspace, cwd: string, args: string[], input = ''): { code: number; out: string; err: string } {
  try {
    const out = execFileSync(BASH, ['.flowbench/bin/fb.sh', ...args], { cwd, input, encoding: 'utf8', env: { ...env, ...ws.kitEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    return { code: 0, out, err: '' };
  } catch (e) {
    const x = e as { status: number | null; stdout: string; stderr: string };
    return { code: x.status ?? -1, out: x.stdout, err: x.stderr };
  }
}

describe('a script gets its arguments as the workflow wrote them (ADR-0035)', () => {
  it('a run path reaches the script unchanged and names the run file; fb.sh answers path, config, default-branch and put', async () => {
    const { place, ws } = await run();
    const r = await runScript(ws, { kind: 'script', inst: 'main:b', script: 'build', args: ['.work/runs/run-1/build.md'], check: false, report: '.work/runs/run-1/build.md', try: 1 }, never, { env, tools: TOOLS });
    expect(r).toMatchObject({ kind: 'script', passed: true });
    // the file the script wrote by the path as written is the run's own file
    expect(readFileSync(join(place.files, 'build.md'), 'utf8')).toBe('cmd=npm test\ndefault=main\nbranch=flowbench/run-1\non=flowbench/run-1\n');
    expect(readFileSync(join(place.files, 'notes', 'n.md'), 'utf8')).toBe('noted\n');
    expect(r).toMatchObject({ report: 'cmd=npm test\ndefault=main\nbranch=flowbench/run-1\non=flowbench/run-1\n' });
  });

  it('a check run in a worktree reaches the same run files by the same path', async () => {
    const { place, ws } = await run();
    const wt = await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    const dir = wt.kind === 'worktree' ? wt.dir : '';
    expect(lstatSync(join(dir, '.work', 'runs', 'run-1')).isSymbolicLink()).toBe(true);
    const r = await runScript(ws, { kind: 'check', inst: 'main:w', name: 'build', script: 'build', args: ['.work/runs/run-1/from-wt.md'], cwd: dir }, never, { env, tools: TOOLS });
    expect(r).toMatchObject({ kind: 'check', passed: true });
    expect(readFileSync(join(place.files, 'from-wt.md'), 'utf8')).toContain(`on=flowbench/run-1-main-w-a1\n`);
    // ADR-0049: a worktree agent is given exactly one folder besides its own, the run's files; one in the checkout, none
    expect(readDirsOf(place, dir)).toEqual([dir, place.files]);
    expect(readDirsOf(place, place.checkout)).toEqual([place.checkout]);
    // `.work/` is ignored in the worktree too: no commit there takes the link
    expect(sh(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });
});

describe('the run kit (ADR-0035)', () => {
  it('is in the run checkout, with the run facts in run.env and the link to the run files', async () => {
    const { c, place } = await run();
    expect(readFileSync(join(place.checkout, ...RUN_KIT_PATH.split('/')), 'utf8')).toBe(KIT);
    expect(readFileSync(join(place.files, 'run.env'), 'utf8')).toBe(`run=run-1\nrepo=shop\nbranch=flowbench/run-1\nbase=${c.base}\nbase_commit=${c.base}\n`);
    // the run's files are that folder of the checkout itself (W1); worktrees link to it
    expect(lstatSync(join(place.checkout, '.work', 'runs', 'run-1')).isDirectory()).toBe(true);
    expect(place.files).toBe(join(place.checkout, '.work', 'runs', 'run-1'));
    // ADR-0049: `.work/` ignores itself, so the run's files are never committed and git sees nothing new
    expect(readFileSync(join(place.checkout, '.work', '.gitignore'), 'utf8')).toBe('*\n');
    expect(sh(place.checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    // nothing in the person's clone
    expect(existsSync(join(c.dir, '.work'))).toBe(false);
  });

  it('names the branch the run started from as base (fb-sh contract), and the commit it is pinned to as base_commit', async () => {
    const { c, place } = await run((x) => ({ base: x.base, baseRef: 'main' }));
    expect(readFileSync(join(place.files, 'run.env'), 'utf8')).toBe(`run=run-1\nrepo=shop\nbranch=flowbench/run-1\nbase=main\nbase_commit=${c.base}\n`);
  });

  it("the reference merge script, as written to the contract, merges a run started from main and refuses one started from another branch", async () => {
    const merge = (ws: Workspace) => runScript(ws, { kind: 'script', inst: 'main:m', script: 'merge', args: ['.work/runs/run-1/merge.md'], check: false, report: '.work/runs/run-1/merge.md', try: 1 }, never, { env, tools: TOOLS });
    // started from main's tip, pinned to its commit id
    const ok = await run((x) => ({ base: x.base, baseRef: 'main' }));
    writeFileSync(join(ok.place.checkout, 'feature.md'), 'f\n');
    sh(ok.place.checkout, 'add', 'feature.md');
    sh(ok.place.checkout, 'commit', '-qm', 'feature');
    expect(await merge(ok.ws)).toMatchObject({ kind: 'script', passed: true, report: expect.stringContaining('Merged flowbench/run-1 into main.') as string });
    expect(readFileSync(join(ok.c.dir, 'feature.md'), 'utf8')).toBe('f\n');
    // started from a branch with a commit main does not have
    const off = await run((x) => {
      sh(x.dir, 'checkout', '-qb', 'other');
      writeFileSync(join(x.dir, 'other.md'), 'o\n');
      sh(x.dir, 'add', 'other.md');
      sh(x.dir, 'commit', '-qm', 'other');
      const base = sh(x.dir, 'rev-parse', 'HEAD').trim();
      sh(x.dir, 'checkout', '-q', 'main');
      return { base, baseRef: 'other' };
    });
    writeFileSync(join(off.place.checkout, 'f2.md'), 'f\n');
    sh(off.place.checkout, 'add', 'f2.md');
    sh(off.place.checkout, 'commit', '-qm', 'f2');
    const r = await merge(off.ws);
    expect(r).toMatchObject({ kind: 'script', passed: false, output: expect.stringContaining('The run started from other, not main') as string });
    expect(existsSync(join(off.c.dir, 'other.md'))).toBe(false);
  });

  it('answers what a step may ask, and refuses the rest, another run and paths outside the run', async () => {
    const { place, ws } = await run();
    const co = place.checkout;
    expect(fb(ws, co, ['config', 'quoted'])).toMatchObject({ code: 0, out: 'a b\n' });
    expect(fb(ws, co, ['config', 'nope'])).toMatchObject({ code: 2, err: expect.stringContaining('"nope" is not set in .flowbench/config.env') as string });
    expect(fb(ws, co, ['path', 'run-1', 'spec.md'])).toMatchObject({ code: 0, out: `${bashPath(co)}/.work/runs/run-1/spec.md\n` });
    expect(fb(ws, co, ['path', 'run-1', '.work/runs/run-1/spec.md']).out).toBe(`${bashPath(co)}/.work/runs/run-1/spec.md\n`);
    expect(fb(ws, co, ['put', 'run-1', 'deep/x.md'], 'x\n')).toMatchObject({ code: 0, out: 'PUT deep/x.md\n' });
    expect(readFileSync(join(place.files, 'deep', 'x.md'), 'utf8')).toBe('x\n');
    expect(fb(ws, co, ['path', 'run-2', 'spec.md'])).toMatchObject({ code: 2, err: expect.stringContaining('is not this run') as string });
    expect(fb(ws, co, ['put', 'run-1', '../escape.md'], 'x')).toMatchObject({ code: 2, err: expect.stringContaining('(no "..")')  as string });
    expect(fb(ws, co, ['put', 'run-1', '/abs.md'], 'x').code).toBe(2);
    expect(fb(ws, co, ['step', 'run-1', 'main.a', 'done'])).toMatchObject({ code: 2, err: expect.stringContaining('the engine itself starts steps') as string });
  });

  it('says why when the engine did not set the run', () => {
    const r = (() => {
      try {
        execFileSync(BASH, [RUN_KIT_SH, 'config', 'x'], { encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'pipe'] });
        return { code: 0, err: '' };
      } catch (e) {
        const x = e as { status: number | null; stderr: string };
        return { code: x.status ?? -1, err: x.stderr };
      }
    })();
    expect(r).toEqual({ code: 2, err: 'fb.sh: FLOWBENCH_ROOT is not set: the FlowBench engine sets it for every step of a run.\n' });
  });

  it('a commit never takes .work/, even in a repository that does not ignore it', async () => {
    const { place, ws } = await run();
    writeFileSync(join(place.checkout, 'code.js'), 'x\n');
    await ws.perform({ kind: 'commit', message: 'work' });
    const files = sh(place.checkout, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n');
    expect(files).toEqual(['code.js']);
  });

  it('a link that is not the run files is an error naming it, never replaced', async () => {
    const { place, ws } = await run();
    const wt = join(place.worktrees, 'x');
    mkdirSync(join(wt, '.work', 'runs', 'run-1'), { recursive: true });
    expect(() => {
      ws.linkRunFiles(wt);
    }).toThrow(/is there but is not the link to run run-1's files/);
  });

  it('the workers put it in place before the first effect, and every agent turn is told where the run is', async () => {
    const c = clone();
    const place = await makeRunPlace(c.dir, runFolder(tmp('fb-kit-data-'), 'run-1', RUN_LAYOUT), 'run-1', { base: c.base, branch: 'flowbench/run-1', layout: RUN_LAYOUT });
    const calls: TurnCall[] = [];
    const w = nodeWorkers({
      place,
      tools: TOOLS,
      runner: (call) => {
        calls.push(call);
        return Promise.resolve({ stopReason: 'end_turn', last: 'Done.' });
      },
    });
    await w.perform({ kind: 'turn', inst: 'main:a', agent: 'a', step: 'a', fresh: true, prompt: 'Go.', outputs: [] }, ctxOf(place, 'flowbench/run-1'));
    expect(existsSync(join(place.checkout, ...RUN_KIT_PATH.split('/')))).toBe(true);
    expect(present(calls[0], 'a turn').env).toEqual({ FLOWBENCH_ROOT: bashPath(place.checkout), FLOWBENCH_RUN: 'run-1' });
    // an agent's own call to fb.sh, with what its process gets, reaches the run
    expect(fb(w.workspace, place.checkout, ['path', 'run-1', 'a.md']).out).toBe(`${bashPath(place.checkout)}/.work/runs/run-1/a.md\n`);
    // the brief and the person's words reach the agent exactly as written: no path of the platform's own (ADR-0035, W16)
    const t = await runTurn(w.workspace, (call) => Promise.resolve({ stopReason: 'end_turn', last: call.text }), { kind: 'turn', inst: 'main:b', agent: 'a', step: 'b', fresh: true, prompt: 'Read .work/runs/run-1/a.md.', outputs: [] }, ctxOf(place, 'flowbench/run-1'));
    expect(t).toMatchObject({ last: 'Read .work/runs/run-1/a.md.' });
    const said = await runTurn(w.workspace, (call) => Promise.resolve({ stopReason: 'end_turn', last: `${call.brief}|${call.text}` }), { kind: 'turn', inst: 'main:b', agent: 'a', step: 'b', fresh: false, session: 's1', say: 'Fix .work/runs/run-1/a.md.', prompt: 'Read .work/runs/run-1/a.md.', outputs: [] }, ctxOf(place, 'flowbench/run-1'));
    expect(said).toMatchObject({ last: 'Read .work/runs/run-1/a.md.|Fix .work/runs/run-1/a.md.' });
  });
});
