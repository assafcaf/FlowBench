/**
 * The run state in TypeScript (runs/state.ts) against fb.sh: the same sequence of state commands
 * on two identical repos, one through the real fb.sh (the app's engine) and one in-process. Every
 * call must answer the same (exit code, stdout, stderr) and leave the same run folder, byte for
 * byte, with only the clock told apart. The scenarios follow packages/kit/test/fbsh.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { realPath, shellFb, stateCall, STATE_VERBS, whereOf, withRunLock, type FbResult } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-state-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** fbsh.test.ts's manifest: two workflows, two gates (one with explicit "advances"), loops. */
const MANIFEST = {
  format: 'flowbench.manifest/v1',
  harness: { name: 'ship', version: '0.1.0' },
  runDir: '.work/runs/{run}',
  entries: [{ trigger: 'start', command: '/ship', skill: 'ship', workflow: 'ship' }],
  workflows: [
    {
      id: 'ship',
      steps: [
        { id: 'start', kind: 'trigger' },
        { id: 'spec', kind: 'agent' },
        { id: 'approve-spec', kind: 'gate' },
        { id: 'build', kind: 'workflow' },
        { id: 'approve-change', kind: 'gate' },
        { id: 'merge', kind: 'gate' },
        { id: 'done', kind: 'end' },
      ],
      loops: [
        { connection: 'r4', from: 'approve-spec', to: 'spec', maxAttempts: 3 },
        { connection: 'r11', from: 'approve-change', to: 'build', maxAttempts: 2 },
      ],
      gates: [
        { step: 'approve-spec', decisions: [{ decision: 'approve', connection: 'r3', to: 'build' }, { decision: 'reject', connection: 'r4', to: 'spec' }] },
        { step: 'approve-change', decisions: [{ decision: 'ship', connection: 'r10', to: 'done', advances: true }, { decision: 'hold', connection: 'r12', to: 'done', advances: false }, { decision: 'reject', connection: 'r11', to: 'build' }] },
        { step: 'merge', decisions: [{ decision: 'merged', connection: 'm1', to: 'done' }, { decision: 'not-merged', connection: 'm2', to: 'done', advances: false }] },
      ],
    },
    { id: 'build', steps: [{ id: 'implement', kind: 'agent' }, { id: 'finish', kind: 'end' }], loops: [], gates: [] },
  ],
  scripts: [],
};

const RUN = 'ship-20261201-090000';
let n = 0;
/** A git repo with the manifest and an empty run folder, as run-start leaves it. */
function repo(): string {
  const d = join(TMP, `r${++n}`);
  mkdirSync(join(d, '.flowbench'), { recursive: true });
  writeFileSync(join(d, '.flowbench', 'manifest.json'), JSON.stringify(MANIFEST, null, 2));
  execFileSync('git', ['init', '-q'], { cwd: d });
  const rd = join(d, '.work', 'runs', RUN);
  mkdirSync(rd, { recursive: true });
  writeFileSync(join(rd, 'log.md'), `# Run ${RUN}\n\n- 2026-12-01T09:00:00Z run started (/ship)\n`);
  writeFileSync(join(rd, 'run.env'), `command=ship\nbranch=flowbench/${RUN}\nbase=main\n`);
  return d;
}

const CLOCK = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g;
/** Git for Windows' bash names C:\x as /c/x. */
const msysPath = (p: string) => p.replace(/^([A-Za-z]):\//, (_, d: string) => `/${d.toLowerCase()}/`);
const slash = (p: string) => p.replace(/\\/g, '/');
/** The clock and the repo's own path drop out; on Windows both path spellings and both separators read the same. */
const norm = (s: string, root: string) => {
  const t = s.replace(CLOCK, '<T>').split(root).join('<ROOT>');
  if (process.platform !== 'win32') return t;
  const r = slash(root);
  return [r, msysPath(r)].reduce((x, form) => x.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '<ROOT>'), slash(t));
};

/**
 * fb.sh as the reference, given its arguments as written. Git for Windows' bash expands braces in
 * the arguments a Windows process passes it ("copies/{n}/r.md" arrives as "copies/n/r.md"), and
 * turning that off (MSYS=noglob) changes how it reads quotes, so it is off only for those calls.
 */
async function reference(root: string, args: string[], stdin?: string): Promise<FbResult> {
  if (process.platform !== 'win32' || !args.some((a) => a.includes('{'))) return shellFb(root, args, stdin);
  const was = process.env.MSYS;
  process.env.MSYS = [was, 'noglob'].filter(Boolean).join(' ');
  try {
    return await shellFb(root, args, stdin);
  } finally {
    if (was === undefined) delete process.env.MSYS;
    else process.env.MSYS = was;
  }
}

/** Every file of the run folder (relative path → content, clock normalised). */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const base = join(root, '.work', 'runs', RUN);
  const walk = (dir: string, rel: string) => {
    for (const f of readdirSync(dir).sort()) {
      const p = join(dir, f);
      const r = rel ? `${rel}/${f}` : f;
      if (statSync(p).isDirectory()) walk(p, r);
      else out[r] = norm(readFileSync(p, 'utf8'), root);
    }
  };
  walk(base, '');
  return out;
}

/** Runs each call on both repos and compares as it goes. */
async function both(calls: Array<{ args: string[]; stdin?: string; before?: (root: string) => void }>): Promise<{ sh: string; ts: string; results: Array<[FbResult, FbResult]> }> {
  const sh = repo();
  const ts = repo();
  const where = whereOf(ts);
  const results: Array<[FbResult, FbResult]> = [];
  for (const c of calls) {
    c.before?.(sh);
    c.before?.(ts);
    const a = await reference(sh, c.args, c.stdin);
    const b = await stateCall(where, c.args, c.stdin);
    const show = (r: FbResult, root: string) => ({ code: r.code, stdout: norm(r.stdout, root), stderr: norm(r.stderr, root) });
    expect({ call: c.args, ...show(b, ts) }).toEqual({ call: c.args, ...show(a, sh) });
    results.push([a, b]);
  }
  expect(tree(ts)).toEqual(tree(sh));
  return { sh, ts, results };
}

const S = (...args: string[]) => ({ args });

describe('the run state in TypeScript answers as fb.sh does', () => {
  it('records steps, gates (advancing, rejected, explicit, multi-word) and prints them as state lines', async () => {
    await both([
      S('step', RUN, 'ship.spec', 'start'),
      S('step', RUN, 'ship.spec', 'done', 'wrote spec.md'),
      S('gate', RUN, 'ship.approve-spec', 'reject', 'too broad\nand long'),
      S('gate', RUN, 'ship.approve-spec', 'approve'),
      S('gate', RUN, 'ship.approve-change', 'hold'),
      S('gate', RUN, 'ship.approve-change', 'ship', 'go'),
      S('gate', RUN, 'ship.merge', 'not-merged'),
      S('gate', RUN, 'ship.unknown', 'whatever'),
      S('step', RUN, 'build.implement.2', 'skip'),
      S('state', RUN),
    ]);
  }, 60_000);

  it('refuses bad input with exit 2 and the same message', async () => {
    await both([
      S('state', 'nope'),
      S('state', '../x'),
      S('step', RUN, 'ship.spec', 'finished'),
      S('step', RUN, 'bad/key', 'start'),
      S('step', RUN),
      S('gate', RUN, 'ship.approve-spec', 'maybe'),
      S('attempt', RUN, 'ship.r4', 'x'),
      S('attempt', RUN, 'ship.r4', '3', '--bogus'),
      S('next-path', RUN, 'report.md'),
      S('next-path', RUN, '../r-{attempt}.md'),
      S('wait', RUN, 'ship.approve-spec', 'gate', 'Ok?'),
      S('wait', RUN, 'ship.approve-spec', 'halt', 'Ok?', '--answers', 'a,b'),
      S('wait', RUN, 'ship.approve-spec', 'gate', 'Ok?', '--answers', 'a,,b'),
      S('wait', RUN, 'ship.approve-spec', 'gate', 'Ok?', '--answers', 'a,b,'),
      S('wait', RUN, 'ship.approve-spec', 'gate', 'Ok?', '--answers', 'a,b', '--comment-on', 'c'),
      S('wait', RUN, 'ship.approve-spec', 'gate', 'Ok?', '--answers', 'a,b', '--show', '../x'),
      S('put', RUN, '/abs'),
      S('gather', RUN, 'out.md', 'ship.build', 'copies/x.md'),
    ]);
  }, 60_000);

  it('halt writes a halt wait; step start clears it; reset-loop clears halt and counter; abandon clears every wait', async () => {
    await both([
      S('step', RUN, 'ship.spec', 'start'),
      S('halt', RUN, 'ship.spec', 'BLOCKED "no" access\tat all'),
      S('state', RUN),
      S('step', RUN, 'ship.spec', 'start'),
      S('state', RUN),
      S('attempt', RUN, 'ship.r4', '3', 'ship.spec'),
      S('halt', RUN, 'ship.spec', 'sent back 3 times'),
      S('reset-loop', RUN, 'ship.r4'),
      S('state', RUN),
      S('wait', RUN, 'ship.approve-spec', 'gate', 'Build it?', '--answers', 'approve,reject'),
      S('abandon', RUN, 'not\tneeded'),
      S('state', RUN),
    ]);
  }, 60_000);

  it('a step starting beside a halted one leaves its halt, card and Retry (copies side by side); its own start lifts it', async () => {
    await both([
      S('step', RUN, 'one.1.check', 'start'),
      S('halt', RUN, 'one.1.check', 'sent back 3 times'),
      S('step', RUN, 'one.3.check', 'start'),
      S('state', RUN),
      S('step', RUN, 'one.1.check', 'start'),
      S('state', RUN),
    ]);
  }, 60_000);

  it('Retry of one of two halts lifts that halt only: the other keeps its block, card and mark', async () => {
    const { results } = await both([
      S('attempt', RUN, 'one.1.d4', '1', 'one.1.write', 'one.1.check'),
      S('halt', RUN, 'one.1.check', 'sent back 1 times'),
      S('attempt', RUN, 'one.2.d4', '1', 'one.2.write', 'one.2.check'),
      S('halt', RUN, 'one.2.check', 'sent back 1 times'),
      // the older one first, by its loop
      S('reset-loop', RUN, 'one.1.d4', 'one.1.check'),
      S('state', RUN),
      // a halt that is not a loop's: its own start lifts its card though a later halt is the latest
      S('halt', RUN, 'one.3.write', 'declined to go on'),
      S('halt', RUN, 'one.4.write', 'declined to go on'),
      S('step', RUN, 'one.3.write', 'start'),
      S('state', RUN),
      S('reset-loop', RUN, 'one.2.d4', 'one.2.check'),
      S('state', RUN),
    ]);
    const st = (i: number) => results[i]![1].stdout;
    expect(st(5)).toContain('WAIT one.2.check halt');
    expect(st(5)).toContain('STEP one.2.check blocked');
    expect(st(5)).not.toContain('one.1.check');
    expect(st(9)).not.toContain('WAIT one.3.write');
    expect(st(9)).toContain('WAIT one.4.write halt');
    expect(st(11)).not.toContain('one.2.check');
  }, 60_000);

  it('attempt counts, clears reset keys (instances, a whole nested workflow, never its own counter), then EXHAUSTED; feedback kept', async () => {
    await both([
      S('step', RUN, 'ship.spec', 'done'),
      S('step', RUN, 'ship.spec.1', 'done'),
      S('step', RUN, 'ship.specx', 'done'),
      S('gate', RUN, 'ship.approve-spec', 'reject', 'redo'),
      S('step', RUN, 'build.implement', 'done'),
      { args: ['state', RUN], before: (root) => (mkdirSync(join(root, '.work', 'runs', RUN, 'checks'), { recursive: true }), writeFileSync(join(root, '.work', 'runs', RUN, 'checks', 'build.implement.lint.status'), 'done\n')) },
      S('attempt', RUN, 'ship.r4', '2', '--feedback', 'Say why.\nTwice.', 'ship.spec', 'ship.approve-spec', 'build'),
      S('state', RUN),
      S('attempt', RUN, 'ship.r4', '2', 'ship.spec'),
      S('attempt', RUN, 'ship.r4', '2', '--feedback', 'last', 'ship.spec'),
      S('feedback', RUN, 'ship.r4'),
      S('feedback', RUN, 'ship.none'),
      S('step', RUN, 'ship.spec', 'done'),
      S('state', RUN),
      { args: ['attempt', RUN, 'build.c2', '1', '--feedback-from', 'fail.md', 'build.implement'], before: (root) => writeFileSync(join(root, '.work', 'runs', RUN, 'fail.md'), 'no newline at the end') },
      S('feedback', RUN, 'build.c2'),
      S('attempt', RUN, 'build.c3', '1', '--feedback-from', 'missing.md'),
      S('state', RUN),
    ]);
  }, 60_000);

  it('waits: every field, a folder and run paths in --show, the same wait again keeps its since', async () => {
    const old = (root: string) => {
      const f = join(root, '.work', 'runs', RUN, 'waits', 'ship.approve-spec.wait');
      writeFileSync(f, readFileSync(f, 'utf8').replace(/^since=.*$/m, 'since=2026-01-01T00:00:00Z'));
    };
    const r = await both([
      { args: ['wait', RUN, 'ship.approve-spec', 'gate', 'Build "this" spec?\nNow', '--answers', 'approve,reject', '--comment-on', 'reject', '--show', 'spec.md,docs/', '--show', `.work/runs/${RUN}/notes/`, '--ask', 'the tech lead'], before: (root) => writeFileSync(join(root, '.work', 'runs', RUN, 'spec.md'), 'x') },
      { args: ['wait', RUN, 'ship.approve-spec', 'gate', 'Build "this" spec?\nNow', '--answers', 'approve,reject', '--comment-on', 'reject', '--show', 'spec.md,docs/', '--show', `.work/runs/${RUN}/notes/`, '--ask', 'the tech lead'], before: old },
      S('state', RUN),
    ]);
    // the same wait asked again kept the old since in both
    for (const root of [r.sh, r.ts]) expect(readFileSync(join(root, '.work', 'runs', RUN, 'waits', 'ship.approve-spec.wait'), 'utf8')).toContain('since=2026-01-01T00:00:00Z');
    // a changed field gets a new since
    await both([
      S('wait', RUN, 'ship.approve-spec', 'gate', 'Ok?', '--answers', 'approve,reject'),
      { args: ['wait', RUN, 'ship.approve-spec', 'gate', 'Ok?', '--answers', 'approve,reject', '--ask', 'someone'], before: old },
      S('gate', RUN, 'ship.approve-spec', 'approve'),
      S('state', RUN),
    ]);
  }, 60_000);

  it('next-path numbers per path and --last repeats; RETRY shows until the target is done; put, path, log', async () => {
    await both([
      S('next-path', RUN, 'reports/review-<attempt>.md'),
      S('next-path', RUN, `.work/runs/${RUN}/reports/review-{attempt}.md`),
      S('next-path', RUN, 'reports/review-<attempt>.md', '--last'),
      S('next-path', RUN, './other-{attempt}.json', '--last'),
      S('attempt', RUN, 'build.c2', '3', 'build.implement'),
      S('state', RUN),
      S('step', RUN, 'build.implement', 'done'),
      S('state', RUN),
      { args: ['put', RUN, 'notes/a b.md'], stdin: 'hello\nworld' },
      { args: ['put', RUN, `.work/runs/${RUN}/x.md`], stdin: '' },
      S('path', RUN, 'notes/a b.md'),
      S('log', RUN, 'REPORT', 'writer', 'DONE'),
    ]);
  }, 60_000);

  it('gather merges what each copy wrote, in item order, as markdown or a JSON array', async () => {
    const files = (root: string) => {
      const d = join(root, '.work', 'runs', RUN, 'copies');
      for (const k of ['1', '2', '3']) mkdirSync(join(d, k), { recursive: true });
      writeFileSync(join(d, '1', 'r.md'), 'one\n');
      writeFileSync(join(d, '3', 'r.md'), 'three\n');
      writeFileSync(join(d, '1', 'r.json'), '{"a":1}');
      writeFileSync(join(d, '3', 'r.json'), '{"a":3}\n');
    };
    await both([
      { args: ['step', RUN, 'ship.build.1', 'start', '- Add the login'], before: files },
      S('step', RUN, 'ship.build.3', 'start', '2. Fix the logout'),
      S('step', RUN, 'ship.build.2', 'start'),
      S('step', RUN, 'ship.build.x', 'start'),
      S('gather', RUN, 'out/all.md', 'ship.build', 'copies/{n}/r.md'),
      S('gather', RUN, `.work/runs/${RUN}/all.json`, 'ship.build', `.work/runs/${RUN}/copies/{n}/r.json`),
    ]);
  }, 60_000);
});

describe('the run lock', () => {
  it('runs the moves of one run one at a time, in order', async () => {
    const seen: string[] = [];
    const slow = (tag: string, ms: number) => withRunLock('/x/run', async () => {
      seen.push(`${tag}<`);
      await new Promise((r) => setTimeout(r, ms));
      seen.push(`>${tag}`);
    });
    const other = withRunLock('/x/other', () => void seen.push('other'));
    await Promise.all([slow('a', 30), slow('b', 1), other]);
    expect(seen.indexOf('>a')).toBeLessThan(seen.indexOf('b<'));
    expect(seen.indexOf('other')).toBeLessThan(seen.indexOf('>a'));
    // a failed move does not block the next
    await expect(withRunLock('/x/run', () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await withRunLock('/x/run', () => 1)).toBe(1);
  });

  it('many concurrent moves of one run all land (no lost write)', async () => {
    const root = repo();
    const where = whereOf(root);
    await Promise.all(Array.from({ length: 20 }, () => stateCall(where, ['next-path', RUN, 'r-{attempt}.md'])).concat(Array.from({ length: 20 }, (_, i) => stateCall(where, ['step', RUN, `ship.s${i}`, 'done']))));
    expect(readFileSync(join(root, '.work', 'runs', RUN, 'seq', 'r-_attempt_.md.count'), 'utf8')).toBe('20\n');
    expect(readFileSync(join(root, '.work', 'runs', RUN, 'log.md'), 'utf8').match(/STEP ship\.s\d+ done/g)).toHaveLength(20);
    expect(readdirSync(join(root, '.work', 'runs', RUN, 'steps')).filter((f) => f.includes('.tmp'))).toEqual([]);
    expect(STATE_VERBS.has('commit')).toBe(false);
  });
});
