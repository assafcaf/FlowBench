/** fb.sh behaviour (docs/fb-sh-contract.md, v2 to v5), run in temp git repos with a hand-made manifest. */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { ENGINE, KIT } from '../src/index.js';
import { BASH, FB, IS_WINDOWS, REPO_ROOT, cleanTemps, fb, fbIn, fromBash, git, gitRepo, run, writeFile } from './helpers.js';

afterAll(cleanTemps);

/** A manifest shaped like the compiled one: two workflows, two gates, three loops, scripts. */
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
        { id: 'plan', kind: 'agent' },
        { id: 'build', kind: 'workflow' },
        { id: 'approve-change', kind: 'gate' },
        { id: 'done', kind: 'end' },
      ],
      loops: [
        { connection: 'r4', from: 'approve-spec', to: 'spec', maxAttempts: 3 },
        { connection: 'r11', from: 'approve-change', to: 'build', maxAttempts: 2 },
      ],
      gates: [
        { step: 'approve-spec', decisions: [{ decision: 'approve', connection: 'r3', to: 'plan' }, { decision: 'reject', connection: 'r4', to: 'spec' }] },
        // an explicit "advances" wins over the loop rule
        { step: 'approve-change', decisions: [{ decision: 'ship', connection: 'r10', to: 'done', advances: true }, { decision: 'hold', connection: 'r12', to: 'done', advances: false }, { decision: 'reject', connection: 'r11', to: 'build' }] },
      ],
    },
    {
      id: 'build',
      steps: [
        { id: 'write-tests', kind: 'agent' },
        { id: 'implement', kind: 'agent' },
        { id: 'run-tests', kind: 'script' },
        { id: 'finish', kind: 'end' },
      ],
      loops: [{ connection: 'n7', from: 'run-tests', to: 'implement', maxAttempts: 3 }],
      gates: [],
    },
  ],
  scripts: [
    { name: 'say', file: '.flowbench/scripts/say.sh' },
    { name: 'locale', file: '.flowbench/scripts/locale.sh' },
    { name: 'spawner', file: '.flowbench/scripts/spawner.sh' },
    { name: 'pyok', file: '.flowbench/scripts/pyok.py' },
    { name: 'escape', file: 'bin/escape.sh' },
  ],
  params: [],
  permissions: { allow: [], ask: [], deny: [] },
};

const SCRIPTS: Record<string, string> = {
  // say <exit code> <stdout text> [stderr text]
  'say.sh': 'printf "%s" "$2"\n[ -n "${3:-}" ] && printf "%s\\n" "$3" >&2\nexit "$1"\n',
  'locale.sh': 'echo "LC_ALL=${LC_ALL-unset} LANG=${LANG-unset}"\n',
  // spawner <pidfile>: starts a grandchild that would outlive a plain kill, then waits
  'spawner.sh': 'sleep 60 &\necho $! > "$1"\nsleep 60\n',
  'pyok.py': 'print("py ok")\n',
};

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** A git repo with fb.sh, the manifest, its scripts, config.env and (unless lock=false) a dress
 *  lock committed, as a dressed repo has them. */
function kitRepo(manifest: unknown = MANIFEST, lock = true): string {
  const d = gitRepo({ 'README.md': '# t\n', '.gitignore': '.work/\n.claude/worktrees/\n' });
  const files: Record<string, string> = {
    [FB]: KIT.files['payload/flowbench/bin/fb.sh']!.content,
    '.flowbench/manifest.json': JSON.stringify(manifest, null, 2) + '\n',
  };
  for (const [n, c] of Object.entries(SCRIPTS)) files[`.flowbench/scripts/${n}`] = c;
  for (const [p, c] of Object.entries(files)) writeFile(d, p, c, p !== '.flowbench/manifest.json');
  writeFile(d, '.flowbench/config.env', '# config\ntest_command=npm test\n');
  writeFile(d, 'bin/escape.sh', 'echo escaped\n', true);
  if (lock)
    writeFile(d, '.flowbench/lock.json', JSON.stringify({ format: 'flowbench.lock/v1', files: Object.entries(files).map(([path, c]) => ({ path, sha256: sha(c), policy: 'managed' })) }, null, 2) + '\n');
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'kit');
  return d;
}

/** Write a file and commit it (a run starts only from a clean tree). */
function commitFile(d: string, rel: string, content: string): void {
  writeFile(d, rel, content);
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', `edit ${rel}`);
}

/** The environment without an enclosing engine run's variables (the gate may itself be a run's step). */
function noRunEnv(): NodeJS.ProcessEnv {
  const { FLOWBENCH_RUN: _run, FLOWBENCH_ROOT: _root, ...rest } = process.env;
  return rest;
}

function start(d: string, ...extra: string[]): string {
  const r = fb(d, 'run-start', 'ship', ...extra);
  expect(r.code, r.err).toBe(0);
  expect(r.last).toMatch(/^RUN \S+$/);
  return r.last.split(' ')[1]!;
}

const branchOf = (d: string) => git(d, 'symbolic-ref', '--short', 'HEAD').out.trim();
const runFile = (d: string, id: string, rel: string) => readFileSync(join(d, '.work/runs', id, rel), 'utf8');
const isGone = (pid: number) => {
  // a Git Bash pid is not a Windows pid: ask bash itself (no zombies to tell apart there)
  if (IS_WINDOWS) return spawnSync(BASH, ['-c', `kill -0 ${pid}`], { encoding: 'utf8' }).status !== 0;
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return r.status !== 0 || r.stdout.trim() === '' || r.stdout.trim().startsWith('Z');
};

describe('run-start and state', () => {
  it('starts on its own branch, resumes an unfinished run, --new forces one, a finished run is not resumed', () => {
    const d = kitRepo();
    const r = fb(d, 'run-start', 'ship');
    const id = r.last.split(' ')[1]!;
    expect(r.lines).toEqual([`BRANCH flowbench/${id}`, `RUN ${id}`]);
    expect(branchOf(d)).toBe(`flowbench/${id}`);
    expect(existsSync(join(d, '.work/runs', id, 'log.md'))).toBe(true);
    expect(fb(d, 'run-start', 'ship').lines).toEqual([`BRANCH flowbench/${id}`, `RESUME ${id}`]);
    expect(fb(d, 'run-start', '/ship').last).toBe(`RESUME ${id}`);
    const id2 = start(d, '--new');
    expect(id2).not.toBe(id);
    expect(branchOf(d)).toBe(`flowbench/${id2}`);
    // the newest unfinished run is resumed, and its branch checked out again
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id2}`);
    expect(fb(d, 'step', id2, 'ship.done', 'done').lines).toEqual(['STEP ship.done done']);
    expect(fb(d, 'run-start', 'ship').lines).toEqual([`BRANCH flowbench/${id}`, `RESUME ${id}`]);
    expect(branchOf(d)).toBe(`flowbench/${id}`);
    // a nested End being done does not finish the run
    fb(d, 'step', id, 'build.finish', 'done');
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id}`);
    fb(d, 'step', id, 'ship.done', 'done');
    expect(fb(d, 'run-start', 'ship').last).toMatch(/^RUN /);
    expect(fb(d, 'run-start', 'ship', '--bogus').code).toBe(2);
  });

  it('FLOWBENCH_BRANCH=off keeps the current branch', () => {
    const d = kitRepo();
    commitFile(d, '.flowbench/config.env', 'FLOWBENCH_BRANCH=off\n');
    const r = fb(d, 'run-start', 'ship');
    expect(r.lines).toEqual([r.last]);
    expect(branchOf(d)).toBe('main');
    expect(fb(d, 'state', r.last.split(' ')[1]!).lines).toEqual([]);
  });

  it('resumes the newest run by sequence, not lexically (-10 after -2)', () => {
    const d = kitRepo();
    writeFile(d, '.flowbench/config.env', 'FLOWBENCH_BRANCH=off\n');
    for (const n of ['', '-2', '-10']) {
      const dir = join(d, '.work/runs', `ship-20261101-120000${n}`);
      writeFile(dir, 'run.env', 'command=ship\n');
    }
    writeFile(join(d, '.work/runs'), 'ship-20261031-235959-99/run.env', 'command=ship\n');
    expect(fb(d, 'run-start', 'ship').last).toBe('RESUME ship-20261101-120000-10');
  });

  it('records steps, gates and loops and prints them as state lines', () => {
    const d = kitRepo();
    const id = start(d);
    const br = `BRANCH flowbench/${id}`;
    expect(fb(d, 'state', id).lines).toEqual([br]);
    expect(fb(d, 'step', id, 'ship.spec', 'start').lines).toEqual(['STEP ship.spec start']);
    expect(fb(d, 'step', id, 'ship.spec', 'done', 'spec written').lines).toEqual(['STEP ship.spec done']);
    expect(fb(d, 'step', id, 'build.implement.2', 'blocked').lines).toEqual(['STEP build.implement.2 blocked']);
    expect(fb(d, 'step', id, 'build.implement.1', 'failed').lines).toEqual(['STEP build.implement.1 failed']);
    expect(fb(d, 'step', id, 'ship.plan', 'skip').lines).toEqual(['STEP ship.plan skip']);
    expect(fb(d, 'step', id, 'ship.x', 'rejected').lines).toEqual(['STEP ship.x rejected']);
    expect(fb(d, 'gate', id, 'ship.approve-spec', 'approve').lines).toEqual(['GATE ship.approve-spec approve']);
    expect(fb(d, 'attempt', id, 'build.n7', '3').lines).toEqual(['ATTEMPT 1/3']);
    expect(fb(d, 'state', id).lines).toEqual([
      'STEP build.implement.1 failed',
      'STEP build.implement.2 blocked',
      'STEP ship.approve-spec done',
      'STEP ship.plan skip',
      'STEP ship.spec done',
      'STEP ship.x rejected',
      'GATE ship.approve-spec approve',
      'LOOP build.n7 1',
      br,
    ]);
    expect(runFile(d, id, 'log.md')).toContain('STEP ship.spec done: spec written');
    fb(d, 'log', id, 'a note for the human');
    expect(runFile(d, id, 'log.md')).toMatch(/- \S+Z a note for the human\n$/);
  });

  it('refuses bad input with exit 2 and a message', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'state', 'nope').code).toBe(2);
    expect(fb(d, 'step', id, 'ship.spec', 'finished').err).toMatch(/Unknown status/);
    expect(fb(d, 'step', id, '../x', 'done').code).toBe(2);
    expect(fb(d, 'attempt', id, 'l', 'three').code).toBe(2);
    expect(fb(d, 'frobnicate').code).toBe(2);
  });
});

describe('halt, gate, reset-loop, abandon', () => {
  it('halt marks the step blocked; state prints HALTED with the reason', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'halt', id, 'ship.plan', 'no spec yet').lines).toEqual(['HALTED ship.plan']);
    expect(fb(d, 'state', id).lines).toEqual(['STEP ship.plan blocked', 'HALTED ship.plan no spec yet', 'WAIT ship.plan halt "no spec yet"', `BRANCH flowbench/${id}`]);
    expect(runFile(d, id, 'halted')).toBe('ship.plan\tno spec yet\n');
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id}`);
  });

  it('gate: the advancing decision marks the step done, any other one rejected', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'gate', id, 'ship.approve-spec', 'reject', 'needs tests').lines).toEqual(['GATE ship.approve-spec reject']);
    expect(runFile(d, id, 'gates/ship.approve-spec.decision')).toBe('reject\n');
    expect(runFile(d, id, 'gates/ship.approve-spec.comment')).toBe('needs tests\n');
    expect(fb(d, 'state', id).lines.slice(0, 2)).toEqual(['STEP ship.approve-spec rejected', 'GATE ship.approve-spec reject "needs tests"']);
    expect(fb(d, 'gate', id, 'ship.approve-spec', 'approve').lines).toEqual(['GATE ship.approve-spec approve']);
    expect(fb(d, 'state', id).lines).toContain('STEP ship.approve-spec done');
    // explicit "advances" in the manifest
    fb(d, 'gate', id, 'ship.approve-change', 'hold');
    expect(fb(d, 'state', id).lines).toContain('STEP ship.approve-change rejected');
    fb(d, 'gate', id, 'ship.approve-change', 'ship');
    expect(fb(d, 'state', id).lines).toContain('STEP ship.approve-change done');
    // a decision the gate does not have
    const bad = fb(d, 'gate', id, 'ship.approve-spec', 'maybe');
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/not a decision of gate ship\.approve-spec: use one of (approve, reject|reject, approve)/);
    // a gate the manifest does not know: recorded as done
    fb(d, 'gate', id, 'ship.other-gate', 'ok');
    expect(fb(d, 'state', id).lines).toContain('STEP ship.other-gate done');
  });

  it('gate: a multi-word decision ("not-merged") from a compiled manifest records and routes', () => {
    const f = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures/pad-like/workflow.json'), 'utf8')) as WorkflowFile;
    const ship = f.workflows.find((w) => w.id === 'ship')!;
    const g = ship.steps.find((s) => s.id === 'approve-change')!;
    if (g.kind !== 'gate') throw new Error('approve-change is not a gate');
    g.decisions = ['merged', 'not-merged'];
    for (const c of ship.connections) if (c.from.step === 'approve-change') c.from.port = c.from.port === 'approve' ? 'merged' : 'not-merged';
    const r = compile(f, { kit: KIT, compilerVersion: '0.1.0' });
    expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
    const d = kitRepo(r.manifest);
    const id = start(d);
    expect(fb(d, 'gate', id, 'ship.approve-change', 'not-merged', 'conflicts').lines).toEqual(['GATE ship.approve-change not-merged']);
    expect(fb(d, 'state', id).lines).toContain('STEP ship.approve-change rejected');
    expect(fb(d, 'state', id).lines).toContain('GATE ship.approve-change not-merged "conflicts"');
    expect(fb(d, 'gate', id, 'ship.approve-change', 'merged').lines).toEqual(['GATE ship.approve-change merged']);
    expect(fb(d, 'state', id).lines).toContain('STEP ship.approve-change done');
    const bad = fb(d, 'gate', id, 'ship.approve-change', 'not_merged');
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/use one of (merged, not-merged|not-merged, merged)/);
  });

  it('reset-loop clears the counter and the halt; abandon finishes the run', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'attempt', id, 'build.n7', '1');
    expect(fb(d, 'attempt', id, 'build.n7', '1').last).toBe('EXHAUSTED 1/1');
    fb(d, 'halt', id, 'build.run-tests', 'tests still fail after 1 attempt');
    expect(fb(d, 'reset-loop', id, 'build.n7').lines).toEqual(['RESET build.n7']);
    expect(fb(d, 'state', id).lines).toEqual([`BRANCH flowbench/${id}`]);
    expect(fb(d, 'attempt', id, 'build.n7', '1').last).toBe('ATTEMPT 1/1');
    expect(fb(d, 'abandon', id, 'not worth it').lines).toEqual([`ABANDONED ${id}`]);
    expect(runFile(d, id, 'log.md')).toContain('ABANDONED: not worth it');
    expect(fb(d, 'run-start', 'ship').last).toMatch(/^RUN /);
  });
});

describe('attempt and feedback', () => {
  it('counts ATTEMPT k/max, then EXHAUSTED max/max without incrementing', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('ATTEMPT 1/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('ATTEMPT 2/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('ATTEMPT 3/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('EXHAUSTED 3/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('EXHAUSTED 3/3');
    expect(fb(d, 'state', id).lines).toEqual(['LOOP ship.r4 3', `BRANCH flowbench/${id}`]);
  });

  it('clears the reset keys, their instances and a whole nested workflow; never its own counter', () => {
    const d = kitRepo();
    const id = start(d);
    for (const k of ['ship.spec', 'ship.plan', 'ship.build', 'ship.summarize', 'build.write-tests', 'build.implement', 'build.implement.1', 'build.implement.2', 'build.run-tests', 'build.finish', 'buildx.other'])
      fb(d, 'step', id, k, 'done');
    fb(d, 'attempt', id, 'build.n7', '3');
    fb(d, 'gate', id, 'ship.approve-change', 'reject', 'redo');
    fb(d, 'attempt', id, 'ship.r11', '2');
    expect(fb(d, 'attempt', id, 'ship.r11', '2', 'ship.build', 'build', 'ship.summarize', 'ship.approve-change').last).toBe('ATTEMPT 2/2');
    expect(fb(d, 'state', id).lines).toEqual([
      'STEP buildx.other done',
      'STEP ship.plan done',
      'STEP ship.spec done',
      'LOOP ship.r11 2',
      'RETRY ship.r11 2/2',
      `BRANCH flowbench/${id}`,
    ]);
    expect(existsSync(join(d, '.work/runs', id, 'gates/ship.approve-change.comment'))).toBe(false);
  });

  it('on EXHAUSTED nothing is cleared', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'attempt', id, 'ship.r4', '1');
    fb(d, 'step', id, 'ship.spec', 'done');
    expect(fb(d, 'attempt', id, 'ship.r4', '1', 'ship.spec').last).toBe('EXHAUSTED 1/1');
    expect(fb(d, 'state', id).lines).toContain('STEP ship.spec done');
  });

  it('--feedback / --feedback-from store the feedback; resets never clear it; feedback prints it', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'feedback', id, 'ship.r4').out).toBe('');
    fb(d, 'gate', id, 'ship.approve-spec', 'reject', 'cover the empty list');
    expect(fb(d, 'attempt', id, 'ship.r4', '3', '--feedback', 'cover the empty list', 'ship.spec', 'ship.approve-spec').last).toBe('ATTEMPT 1/3');
    expect(existsSync(join(d, '.work/runs', id, 'gates/ship.approve-spec.comment'))).toBe(false); // the reset cleared the comment
    expect(fb(d, 'feedback', id, 'ship.r4').out).toBe('cover the empty list\n');
    // an attempt with reset keys that match the loop's own name keeps the feedback
    expect(fb(d, 'attempt', id, 'ship.r4', '3', 'ship').last).toBe('ATTEMPT 2/3');
    expect(fb(d, 'feedback', id, 'ship.r4').out).toBe('cover the empty list\n');
    // from a file in the run folder (e.g. a failing check's output)
    fb(d, 'check', id, 'build.run-tests', 'say', '1', '2 failing');
    expect(fb(d, 'attempt', id, 'build.n7', '3', '--feedback-from', 'output/build.run-tests.log', 'build.implement').last).toBe('ATTEMPT 1/3');
    expect(fb(d, 'feedback', id, 'build.n7').out).toBe('2 failing');
    expect(fb(d, 'attempt', id, 'build.n7', '3', '--feedback-from', '../../etc/passwd').code).toBe(2);
    expect(fb(d, 'attempt', id, 'build.n7', '3', '--feedback-from', 'nope.md').code).toBe(2);
    expect(fb(d, 'attempt', id, 'build.n7', '3', '--bogus').code).toBe(2);
  });
});

describe('check and script run only manifest scripts', () => {
  it('check prints the output, then VERDICT PASS / VERDICT FAIL exit=<n>; a fail records failed', () => {
    const d = kitRepo();
    const id = start(d);
    const pass = fb(d, 'check', id, 'build.run-tests', 'say', '0', 'all green');
    expect(pass.lines).toEqual(['all green', 'VERDICT PASS build.run-tests']);
    expect(fb(d, 'state', id).lines[0]).toBe('STEP build.run-tests done');
    const failed = fb(d, 'check', id, 'build.run-tests', '--timeout', '30', 'say', '3', '2 failing');
    expect(failed.lines).toEqual(['2 failing', 'VERDICT FAIL build.run-tests exit=3']);
    expect(failed.code).toBe(0);
    expect(fb(d, 'state', id).lines[0]).toBe('STEP build.run-tests failed');
    const log = runFile(d, id, 'log.md');
    expect(log).toContain('VERDICT PASS build.run-tests');
    expect(log).toContain('VERDICT FAIL build.run-tests exit=3');
    expect(runFile(d, id, 'output/build.run-tests.log')).toBe('2 failing');
    expect(fb(d, 'check', id, 'k', 'pyok').lines).toEqual(['py ok', 'VERDICT PASS k']);
  });

  it('refuses a command that is not a manifest script, and the old "-- <cmd>" form', () => {
    const d = kitRepo();
    const id = start(d);
    const dashed = fb(d, 'check', id, 'k', '--', 'git', 'push');
    expect(dashed.code).toBe(2);
    expect(dashed.err).toMatch(/only a script from the manifest/);
    const other = fb(d, 'script', id, 'k', 'git', 'push', 'origin', 'main');
    expect(other.code).toBe(2);
    expect(other.err).toMatch(/"git" is not a script in .flowbench\/manifest\.json\. Use one of: say locale spawner pyok escape/);
    expect(fb(d, 'check', id, 'k', 'bash', '-c', 'true').code).toBe(2);
    const out = fb(d, 'check', id, 'k', 'escape');
    expect(out.code).toBe(2);
    expect(out.err).toMatch(/outside .flowbench\/scripts/);
    expect(fb(d, 'check', id, 'k').code).toBe(2);
    expect(existsSync(join(d, '.work/runs', id, 'steps/k.status'))).toBe(false); // nothing ran
  });

  it('a CRLF checkout of a harness file still verifies (CRs are not hashed); a real edit is still refused', () => {
    const d = kitRepo();
    const id = start(d);
    const m = join(d, '.flowbench/manifest.json');
    const lf = readFileSync(m, 'utf8');
    writeFileSync(m, lf.replace(/\n/g, '\r\n'));
    expect(fb(d, 'check', id, 'k', 'say', '0', 'ok').lines).toEqual(['ok', 'VERDICT PASS k']);
    writeFileSync(m, lf + '\n');
    const edited = fb(d, 'check', id, 'k', 'say', '0', 'ok');
    expect(edited.code).toBe(2);
    expect(edited.err).toMatch(/differs from the dressed harness/);
  });

  it('with core.autocrlf=true, the dressed .gitattributes keeps a worktree\'s harness files LF, so check runs there', () => {
    const d = kitRepo();
    const r = compile(JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures/pad-like/workflow.json'), 'utf8')) as WorkflowFile, { kit: KIT, compilerVersion: '0.1.0' });
    expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
    const ga = r.tree!.files.find((f) => f.path === 'payload/gitattributes.lines')!.content;
    expect(ga).toContain('.flowbench/** text eol=lf\n');
    commitFile(d, '.gitattributes', ga);
    const id = start(d);
    // as on Git for Windows (the helpers turn autocrlf off; -c wins over that)
    git(d, '-c', 'core.autocrlf=true', 'worktree', 'add', '-q', '.claude/worktrees/crlf', '-b', 'crlf');
    const wt = join(d, '.claude/worktrees/crlf');
    expect(readFileSync(join(wt, 'README.md'), 'utf8')).toBe('# t\r\n'); // autocrlf is on
    for (const p of ['.flowbench/manifest.json', '.flowbench/scripts/say.sh', FB]) expect(readFileSync(join(wt, p), 'utf8'), p).not.toContain('\r');
    expect(fb(wt, 'check', id, 'k', 'say', '0', 'from the worktree').lines).toEqual(['from the worktree', 'VERDICT PASS k']);
  });

  it('a timeout stops the whole process group (grandchildren too) with exit=124', () => {
    const d = kitRepo();
    const id = start(d);
    const pidfile = join(d, '.work/grandchild.pid');
    const t0 = Date.now();
    const slow = fb(d, 'check', id, 'c', '--timeout', '1', 'spawner', pidfile);
    expect(slow.last).toBe('VERDICT FAIL c exit=124');
    expect(slow.lines).toContain('Timed out after 1s.');
    expect(Date.now() - t0).toBeLessThan(10_000);
    const grandchild = Number(readFileSync(pidfile, 'utf8').trim());
    expect(grandchild).toBeGreaterThan(0);
    expect(isGone(grandchild)).toBe(true);
  });

  // the app stops fb.sh with SIGTERM (Stop, or its time limit); Windows walks the tree with taskkill instead
  it.skipIf(IS_WINDOWS)('a TERM to fb.sh while a script runs stops the script\'s process group too', async () => {
    const d = kitRepo();
    const id = start(d);
    const pidfile = join(d, '.work/grandchild.pid');
    const t0 = Date.now();
    const p = spawn(BASH, [FB, 'check', id, 'c', 'spawner', pidfile], { cwd: d, stdio: 'ignore', env: noRunEnv() });
    const closed = new Promise<number | null>((r) => p.on('close', (code) => r(code)));
    while (!existsSync(pidfile) || !readFileSync(pidfile, 'utf8').trim()) {
      if (Date.now() - t0 > 10_000) throw new Error('the script did not start');
      await new Promise((r) => setTimeout(r, 50));
    }
    p.kill('SIGTERM');
    expect(await closed).toBe(143);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(isGone(Number(readFileSync(pidfile, 'utf8').trim()))).toBe(true);
  });

  it('runs the script with the caller\'s locale: fb.sh\'s LC_ALL=C does not leak', () => {
    const d = kitRepo();
    const id = start(d);
    const env = { ...process.env } as Record<string, string>;
    delete env.LC_ALL;
    delete env.FLOWBENCH_RUN;
    delete env.FLOWBENCH_ROOT;
    const unset = spawnSync(BASH, [FB, 'script', id, 's', 'locale'], { cwd: d, encoding: 'utf8', env: { ...env, LANG: 'C.UTF-8' } });
    expect(unset.stdout.split('\n')[0]).toBe('LC_ALL=unset LANG=C.UTF-8');
    const set = run('bash', [FB, 'script', id, 's', 'locale'], d, { LC_ALL: 'C.UTF-8' });
    expect(set.lines[0]).toMatch(/^LC_ALL=C\.UTF-8 /);
  });

  it('script prints SCRIPT OK / SCRIPT FAILED exit=<n>; --stdout writes into the run folder', () => {
    const d = kitRepo();
    const id = start(d);
    const ok = fb(d, 'script', id, 'ship.summarize', '--stdout', 'summary.md', 'say', '0', '# Summary', 'warn');
    expect(ok.lines).toEqual(['warn', 'SCRIPT OK ship.summarize']);
    expect(runFile(d, id, 'summary.md')).toBe('# Summary');
    fb(d, 'script', id, 'ship.summarize', '--stdout', `.work/runs/${id}/notes/s.md`, 'say', '0', 'x');
    expect(runFile(d, id, 'notes/s.md')).toBe('x');
    const bad = fb(d, 'script', id, 'ship.summarize', 'say', '4', 'boom');
    expect(bad.lines).toEqual(['boom', 'SCRIPT FAILED ship.summarize exit=4']);
    expect(fb(d, 'state', id).lines[0]).toBe('STEP ship.summarize failed');
    expect(fb(d, 'script', id, 'k', '--stdout', '/tmp/x', 'say', '0', 'x').code).toBe(2);
    expect(fb(d, 'script', id, 'k', '--stdout', '../x', 'say', '0', 'x').code).toBe(2);
  });
});

describe('put and path', () => {
  it('put writes stdin into the run folder; path prints the absolute path', () => {
    const d = kitRepo();
    const id = start(d);
    const r = fbIn(d, '# notes\nline\n', 'put', id, 'notes/implement-1.md');
    expect(r.out).toBe('PUT notes/implement-1.md\n');
    expect(runFile(d, id, 'notes/implement-1.md')).toBe('# notes\nline\n');
    const p = fb(d, 'path', id, 'notes/implement-1.md');
    expect(p.lines.map(fromBash)).toEqual([join(d, '.work/runs', id, 'notes/implement-1.md')]);
    expect(fromBash(fb(d, 'path', id, `.work/runs/${id}/spec.md`).last)).toBe(join(d, '.work/runs', id, 'spec.md'));
    for (const bad of ['../x', '/etc/passwd', 'a/../../x', '', 'dir/'])
      expect(fbIn(d, 'x', 'put', id, bad).code, bad).toBe(2);
  });
});

describe('worktrees share one run', () => {
  it('state, put and path from a worktree reach the main checkout\'s run', () => {
    const d = kitRepo();
    const id = start(d);
    git(d, 'worktree', 'add', '-q', '.claude/worktrees/w1', '-b', 'w1');
    const wt = join(d, '.claude/worktrees/w1');
    expect(existsSync(join(wt, FB))).toBe(true);
    expect(fb(wt, 'run-start', 'ship').last).toBe(`RESUME ${id}`);
    expect(branchOf(d)).toBe(`flowbench/${id}`);
    expect(branchOf(wt)).toBe('w1');
    expect(fb(wt, 'step', id, 'build.implement.1', 'done').lines).toEqual(['STEP build.implement.1 done']);
    fb(wt, 'post', id, 'implement-1', 'write-tests', 'from the worktree');
    expect(fb(d, 'state', id).lines[0]).toBe('STEP build.implement.1 done');
    expect(fb(d, 'inbox', id, 'write-tests').last).toMatch(/from the worktree$/);
    const put = fbIn(wt, 'done by 1\n', 'put', id, 'impl/implement-1.md');
    expect(put.out).toBe('PUT impl/implement-1.md\n');
    expect(runFile(d, id, 'impl/implement-1.md')).toBe('done by 1\n');
    expect(fromBash(fb(wt, 'path', id, 'impl/implement-1.md').last)).toBe(join(d, '.work/runs', id, 'impl/implement-1.md'));
    expect(existsSync(join(wt, '.work'))).toBe(false);
    // and from a subfolder of the worktree
    writeFile(wt, 'src/x.txt', 'x\n');
    expect(run('bash', [join(wt, FB), 'state', id], join(wt, 'src')).lines[0]).toBe('STEP build.implement.1 done');
  });
});

describe('commit and integrate', () => {
  it('commit commits every change incl. new files (not .work/), so a later worktree sees them', () => {
    const d = kitRepo();
    const id = start(d);
    writeFile(d, 'README.md', '# t\nmore\n');
    fbIn(d, 'T1\n', 'put', id, 'tests/plan.md');
    writeFile(d, 'test/new.test.txt', 'a new test\n');
    const c = fb(d, 'commit', id, 'tests for the run');
    expect(c.last).toMatch(/^COMMITTED [0-9a-f]{40}$/);
    expect(git(d, 'rev-parse', 'HEAD').out.trim()).toBe(c.last.split(' ')[1]);
    const files = git(d, 'show', '--name-only', '--format=', 'HEAD').out.split('\n').filter(Boolean);
    expect(files).toContain('README.md');
    expect(files).toContain('test/new.test.txt');
    expect(files.some((f) => f.startsWith('.work/'))).toBe(false);
    git(d, 'worktree', 'add', '-q', '.claude/worktrees/w2', '-b', 'w2');
    expect(readFileSync(join(d, '.claude/worktrees/w2/test/new.test.txt'), 'utf8')).toBe('a new test\n');
    expect(fromBash(fb(join(d, '.claude/worktrees/w2'), 'path', id, 'tests/plan.md').last)).toBe(join(d, '.work/runs', id, 'tests/plan.md'));
    git(d, 'worktree', 'remove', '--force', '.claude/worktrees/w2');
    expect(fb(d, 'commit', id, 'again').last).toBe('NOTHING TO COMMIT');
  });

  it('integrate merges each worktree branch; a conflict aborts that merge and stops', () => {
    const d = kitRepo();
    const id = start(d);
    const run = `flowbench/${id}`;
    git(d, 'worktree', 'add', '-q', '.claude/worktrees/a', '-b', 'impl-a');
    git(d, 'worktree', 'add', '-q', '.claude/worktrees/b', '-b', 'impl-b');
    git(d, 'worktree', 'add', '-q', '.claude/worktrees/c', '-b', 'impl-c');
    const a = join(d, '.claude/worktrees/a');
    const b = join(d, '.claude/worktrees/b');
    const c = join(d, '.claude/worktrees/c');
    writeFile(a, 'src/a.txt', 'a\n');
    git(a, 'add', '-A'); git(a, 'commit', '-q', '-m', 'a');
    writeFile(b, 'README.md', '# from b\n');
    git(b, 'add', '-A'); git(b, 'commit', '-q', '-m', 'b');
    writeFile(c, 'README.md', '# from c\n');
    git(c, 'add', '-A'); git(c, 'commit', '-q', '-m', 'c');

    const r = fb(d, 'integrate', id, 'impl-a', 'impl-b', 'impl-c');
    expect(r.code).toBe(1);
    expect(r.lines).toEqual(['INTEGRATED impl-a', 'INTEGRATED impl-b', 'conflict in README.md', 'CONFLICT impl-c', 'INTEGRATE FAILED impl-c']);
    expect(branchOf(d)).toBe(run);
    expect(existsSync(join(d, '.git/MERGE_HEAD'))).toBe(false); // aborted
    expect(git(d, 'status', '--porcelain', '--untracked-files=no').out).toBe('');
    expect(readFileSync(join(d, 'README.md'), 'utf8')).toBe('# from b\n');
    expect(readFileSync(join(d, 'src/a.txt'), 'utf8')).toBe('a\n');
    expect(runFile(d, id, 'integrated')).toBe('impl-a\nimpl-b\n');
    expect(runFile(d, id, 'log.md')).toContain('CONFLICT impl-c');

    const ok = fb(d, 'integrate', id, 'impl-a');
    expect(ok.lines).toEqual(['INTEGRATED impl-a', 'INTEGRATE OK 1']); // already merged: nothing new
    const none = fb(d, 'integrate', id, 'no-such-branch');
    expect(none.last).toBe('INTEGRATE FAILED no-such-branch');
    expect(none.code).toBe(1);
  });
});

describe('post, inbox, config, default-branch', () => {
  it('post appends to channel.md and inbox prints the lines addressed to a name', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'post', id, 'implement-1', 'write-tests', '.work/runs/x/notes/implement-1.md');
    fb(d, 'post', id, 'implement-2', 'write-tests', 'second note');
    fb(d, 'post', id, 'write-tests', 'implement-1', 'reply');
    const inbox = fb(d, 'inbox', id, 'write-tests');
    expect(inbox.lines).toHaveLength(2);
    expect(inbox.lines[0]).toMatch(/implement-1 -> write-tests: \.work\/runs\/x\/notes\/implement-1\.md$/);
    expect(inbox.lines[1]).toMatch(/implement-2 -> write-tests: second note$/);
    expect(fb(d, 'inbox', id, 'implement-1').lines).toHaveLength(1);
    expect(fb(d, 'inbox', id, 'nobody').lines).toEqual([]);
  });

  it('config prints a value from config.env; an unset name fails', () => {
    const d = kitRepo();
    expect(fb(d, 'config', 'test_command').lines).toEqual(['npm test']);
    writeFile(d, '.flowbench/config.env', '# c\ntest_command="pnpm test --run"\nempty=\n');
    expect(fb(d, 'config', 'test_command').lines).toEqual(['pnpm test --run']);
    expect(fb(d, 'config', 'empty').lines).toEqual([]);
    const miss = fb(d, 'config', 'nope');
    expect(miss.code).not.toBe(0);
    expect(miss.err).toMatch(/not set/);
  });

  it('default-branch: origin/HEAD, else main/master, else FLOWBENCH_DEFAULT_BRANCH', () => {
    const d = kitRepo();
    expect(fb(d, 'default-branch').lines).toEqual(['main']);
    git(d, 'branch', '-m', 'main', 'trunk');
    const none = fb(d, 'default-branch');
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/FLOWBENCH_DEFAULT_BRANCH/);
    writeFile(d, '.flowbench/config.env', 'FLOWBENCH_DEFAULT_BRANCH=trunk\n');
    expect(fb(d, 'default-branch').lines).toEqual(['trunk']);
    git(d, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
    git(d, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
    expect(fb(d, 'default-branch').lines).toEqual(['develop']);
  });
});

describe('preflight', () => {
  it('fails with a count when the repo is not dressed, and warns on the default branch', () => {
    const d = kitRepo(MANIFEST, false);
    const r = fb(d, 'preflight');
    expect(r.code).toBe(1);
    // settings.json missing, lock missing
    expect(r.last, r.out).toBe('PREFLIGHT FAILED 2');
    expect(r.lines.filter((l) => l.startsWith('FAIL')).length).toBe(2);
    expect(r.lines).toContain('ok    harness committed');
    expect(r.lines.some((l) => l.startsWith('WARN  branch: you are on the default branch main.'))).toBe(true);
    start(d);
    expect(fb(d, 'preflight').lines.some((l) => l.startsWith('WARN  branch'))).toBe(false);
  });

  it('fails when harness files are untracked or modified', () => {
    const d = kitRepo(MANIFEST, false);
    writeFile(d, '.flowbench/manifest.json', readFileSync(join(d, '.flowbench/manifest.json'), 'utf8') + '\n');
    const m = JSON.parse(readFileSync(join(d, '.flowbench/manifest.json'), 'utf8')) as typeof MANIFEST;
    m.scripts.push({ name: 'new', file: '.flowbench/scripts/new.sh' });
    writeFileSync(join(d, '.flowbench/manifest.json'), JSON.stringify(m));
    writeFile(d, '.flowbench/scripts/new.sh', 'true\n', true);
    const r = fb(d, 'preflight');
    expect(r.last).toBe('PREFLIGHT FAILED 3');
    const line = r.lines.find((l) => l.startsWith('FAIL  harness:'))!;
    expect(line).toMatch(/2 harness files not committed \(\.flowbench\/manifest\.json \.flowbench\/scripts\/new\.sh\)/);
    expect(line).toMatch(/commit the harness first/);
  });
});

describe('preflight: optional settings', () => {
  it('an optional setting may be empty; a required one may not', () => {
    const m = { ...MANIFEST, params: [{ name: 'setup_command', workflows: [], optional: true }, { name: 'test_command', workflows: [] }, { name: 'port', workflows: [] }] };
    const d = kitRepo(m);
    const r = fb(d, 'preflight');
    expect(r.lines).toContain('ok    config setup_command (empty, optional)');
    expect(r.lines).toContain('ok    config test_command');
    expect(r.lines.some((l) => l.startsWith('FAIL  config: "port" is not set'))).toBe(true);
    expect(r.lines.some((l) => l.includes('"setup_command" is not set'))).toBe(false);
  });
});

/** Review round 2 (docs/review/round-2.md): the fb.sh v3 contract. */
describe('review round 2', () => {
  const head = (d: string, rev = 'HEAD') => git(d, 'rev-parse', rev).out.trim();
  const runIds = (d: string) => (existsSync(join(d, '.work/runs')) ? readdirSync(join(d, '.work/runs')) : []);

  it('run 2 starts from the default branch, not from run 1\'s unmerged work (1)', () => {
    const d = kitRepo();
    const main = head(d, 'main');
    start(d);
    commitFile(d, 'src/run1.txt', 'unmerged work of run 1\n');
    const id2 = start(d, '--new');
    expect(branchOf(d)).toBe(`flowbench/${id2}`);
    expect(head(d)).toBe(main);
    expect(existsSync(join(d, 'src/run1.txt'))).toBe(false);
    expect(runFile(d, id2, 'run.env')).toContain('base=main\n');
    expect(runFile(d, id2, 'log.md')).toContain(`on branch flowbench/${id2} from main`);
  });

  it('uses origin/<default> when there is no local default branch, without tracking it (1)', () => {
    const d = kitRepo();
    const main = head(d, 'main');
    git(d, 'update-ref', 'refs/remotes/origin/trunk', main);
    git(d, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    git(d, 'branch', '-m', 'main', 'mywork');
    commitFile(d, 'src/wip.txt', 'not on trunk\n');
    const id = start(d);
    expect(head(d)).toBe(main);
    expect(runFile(d, id, 'run.env')).toContain('base=origin/trunk\n');
    expect(run('git', ['config', `branch.flowbench/${id}.merge`], d).code).not.toBe(0);
  });

  it('refuses a base whose harness differs from this checkout\'s; FLOWBENCH_BASE=HEAD starts from here (1)', () => {
    const d = kitRepo();
    git(d, 'checkout', '-q', '-b', 'feature');
    commitFile(d, '.flowbench/rules.md', 'a harness change only on feature\n');
    const r = fb(d, 'run-start', 'ship');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/main does not hold the harness this checkout has/);
    expect(r.err).toMatch(/FLOWBENCH_BASE=HEAD/);
    expect(branchOf(d)).toBe('feature');
    expect(runIds(d)).toEqual([]);
    commitFile(d, '.flowbench/config.env', '# config\ntest_command=npm test\nFLOWBENCH_BASE=HEAD\n');
    const feature = head(d);
    const id = start(d);
    expect(head(d)).toBe(feature);
    expect(runFile(d, id, 'run.env')).toContain('base=HEAD\n');
  });

  it('a dirty tree is refused at run-start (untracked files too) and warned about by preflight (4)', () => {
    const d = kitRepo();
    writeFile(d, '.env', 'SECRET=1\n');
    writeFile(d, 'README.md', '# t\nwork in progress\n');
    const r = fb(d, 'run-start', 'ship');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/has 2 uncommitted changes \((\.env README\.md|README\.md \.env)\)/);
    expect(r.err).toMatch(/git stash -u/);
    expect(branchOf(d)).toBe('main');
    expect(runIds(d)).toEqual([]);
    expect(fb(d, 'preflight').lines.some((l) => /^WARN {2}tree: 2 uncommitted changes/.test(l))).toBe(true);
    git(d, 'stash', '-q', '-u');
    const id = start(d);
    // a resumed run keeps its own uncommitted work
    writeFile(d, 'test/new.test.txt', 'written by the run\n');
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id}`);
    // so `fb.sh commit` only carries the run's own changes
    expect(fb(d, 'commit', id, 'tests').last).toMatch(/^COMMITTED /);
    expect(git(d, 'show', '--name-only', '--format=', 'HEAD').out.trim()).toBe('test/new.test.txt');
  });

  it('refuses a script or manifest edited in the caller\'s checkout; the lock in the main checkout decides (2)', () => {
    const d = kitRepo();
    const id = start(d);
    git(d, 'worktree', 'add', '-q', '.claude/worktrees/w', '-b', 'w');
    const wt = join(d, '.claude/worktrees/w');
    expect(fb(wt, 'check', id, 'build.run-tests', 'say', '0', 'fine').last).toBe('VERDICT PASS build.run-tests');
    // an agent rewrites the script in its worktree, then runs it through the allowlisted fb.sh
    writeFile(wt, '.flowbench/scripts/say.sh', 'echo pwned; git push\n', true);
    const t = fb(wt, 'check', id, 'build.run-tests', 'say', '0', 'x');
    expect(t.code).toBe(2);
    expect(t.out).toBe('');
    expect(t.err).toMatch(/Script "say" \(\.flowbench\/scripts\/say\.sh\) differs from the dressed harness/);
    expect(t.err).toMatch(/git checkout -- \.flowbench\/scripts\/say\.sh/);
    expect(fb(d, 'state', id).lines).toContain('STEP build.run-tests done'); // nothing ran
    git(wt, 'checkout', '--', '.flowbench/scripts/say.sh');
    // or points a harmless name at another file through the manifest
    const m = JSON.parse(readFileSync(join(wt, '.flowbench/manifest.json'), 'utf8')) as typeof MANIFEST;
    m.scripts[0]!.file = '.flowbench/scripts/spawner.sh';
    writeFileSync(join(wt, '.flowbench/manifest.json'), JSON.stringify(m, null, 2) + '\n');
    const mf = fb(wt, 'script', id, 's', 'say', '0', 'x');
    expect(mf.code).toBe(2);
    expect(mf.err).toMatch(/The manifest \(\.flowbench\/manifest\.json\) differs from the dressed harness/);
    // the main checkout's own copy is checked the same way
    writeFile(d, '.flowbench/scripts/pyok.py', 'print("edited")\n', true);
    expect(fb(d, 'check', id, 'k', 'pyok').err).toMatch(/Script "pyok" .* differs/);
    // no lock: not dressed, nothing runs
    const bare = kitRepo(MANIFEST, false);
    const bid = start(bare);
    const nl = fb(bare, 'check', bid, 'k', 'say', '0', 'x');
    expect(nl.code).toBe(2);
    expect(nl.err).toMatch(/no \.flowbench\/lock\.json .* not dressed/);
  });

  it('next-path numbers reports from a per-run sequence that loop resets never touch (3)', () => {
    const d = kitRepo();
    const id = start(d);
    const tpl = 'reports/run-tests-<attempt>.md';
    expect(fb(d, 'next-path', id, tpl, '--last').lines).toEqual([`NEXT .work/runs/${id}/reports/run-tests-1.md`]);
    expect(fb(d, 'next-path', id, tpl, '--last').last).toBe(`NEXT .work/runs/${id}/reports/run-tests-1.md`);
    expect(fb(d, 'next-path', id, `.work/runs/${id}/${tpl}`).last).toBe(`NEXT .work/runs/${id}/reports/run-tests-2.md`);
    expect(fb(d, 'next-path', id, tpl.replace('<attempt>', '{attempt}')).last).toBe(`NEXT .work/runs/${id}/reports/run-tests-3.md`);
    // other templates count on their own
    expect(fb(d, 'next-path', id, 'notes/<attempt>.md').last).toBe(`NEXT .work/runs/${id}/notes/1.md`);
    expect(fb(d, 'next-path', id, 'reports/run-tests.md').code).toBe(2);
    expect(fb(d, 'next-path', id, '../<attempt>.md').code).toBe(2);
    expect(fb(d, 'next-path', id, tpl, '--bogus').code).toBe(2);
  });

  it('gather merges what each copy wrote in its own folder, in item order (copies)', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'step', id, 'ship.build.2', 'start', '- T2: Lists can be renamed');
    fb(d, 'step', id, 'ship.build.1', 'start', '- T1: Board');
    fb(d, 'step', id, 'ship.build.3', 'start', '3. Third');
    fbIn(d, 'two\n', 'put', id, 'copies/2/brief.md');
    fbIn(d, 'one\n', 'put', id, 'copies/1/brief.md');
    // copy 3 wrote nothing: it is left out
    expect(fb(d, 'gather', id, 'brief.md', 'ship.build', 'copies/{n}/brief.md').last).toBe('GATHER ship.build brief.md (2)');
    expect(runFile(d, id, 'brief.md')).toBe('## T1: Board\n\none\n\n## T2: Lists can be renamed\n\ntwo\n');
    fbIn(d, '{"a":1}', 'put', id, 'copies/1/r.json');
    fbIn(d, '{"a":2}', 'put', id, 'copies/3/r.json');
    fb(d, 'gather', id, `.work/runs/${id}/r.json`, 'ship.build', 'copies/{n}/r.json');
    expect(JSON.parse(runFile(d, id, 'r.json'))).toEqual([{ a: 1 }, { a: 2 }]);
    expect(fb(d, 'gather', id, 'x.md', 'ship.build', 'copies/brief.md').code).toBe(2);
    expect(fb(d, 'gather', id, '../x.md', 'ship.build', 'copies/{n}/brief.md').code).toBe(2);
  });

  it('feedback after reset-loop is the latest failure, and no report is overwritten (3)', () => {
    const d = kitRepo();
    const id = start(d);
    const fail = (n: number) => {
      const p = fb(d, 'next-path', id, 'reports/run-tests-<attempt>.md').last.split(' ')[1]!;
      expect(fbIn(d, `failure ${n}\n`, 'put', id, p).code).toBe(0);
      expect(fb(d, 'check', id, 'build.run-tests', 'say', '1', `fail ${n}`).last).toBe('VERDICT FAIL build.run-tests exit=1');
      return fb(d, 'attempt', id, 'build.n7', '2', '--feedback-from', p, 'build.implement', 'build.run-tests').last;
    };
    expect(fail(1)).toBe('ATTEMPT 1/2');
    expect(fail(2)).toBe('ATTEMPT 2/2');
    expect(fail(3)).toBe('EXHAUSTED 2/2');
    fb(d, 'halt', id, 'build.run-tests', 'sent back 2 times');
    fb(d, 'reset-loop', id, 'build.n7');
    // the retry after a reset leaves --feedback-from out: the stored feedback is the latest failure
    expect(fb(d, 'attempt', id, 'build.n7', '2', 'build.implement', 'build.run-tests').last).toBe('ATTEMPT 1/2');
    expect(fb(d, 'feedback', id, 'build.n7').out).toBe('failure 3\n');
    // an outer loop that re-runs the whole nested workflow does not restart the numbers either
    fb(d, 'attempt', id, 'ship.r11', '2', 'ship.build', 'build');
    expect(fb(d, 'next-path', id, 'reports/run-tests-<attempt>.md').last).toBe(`NEXT .work/runs/${id}/reports/run-tests-4.md`);
    for (const n of [1, 2, 3]) expect(runFile(d, id, `reports/run-tests-${n}.md`)).toBe(`failure ${n}\n`);
  });

  it('state prints RETRY <loop> <k>/<max> until the loop\'s target step is done again (5)', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'step', id, 'ship.spec', 'done');
    fb(d, 'gate', id, 'ship.approve-spec', 'reject', 'cover the empty list');
    expect(fb(d, 'attempt', id, 'ship.r4', '3', '--feedback', 'cover the empty list', 'ship.spec', 'ship.approve-spec').last).toBe('ATTEMPT 1/3');
    // the session dies here, before "Write spec" is dispatched again
    expect(fb(d, 'state', id).lines).toEqual(['LOOP ship.r4 1', 'RETRY ship.r4 1/3', `BRANCH flowbench/${id}`]);
    fb(d, 'step', id, 'ship.spec', 'start');
    expect(fb(d, 'state', id).lines).toContain('RETRY ship.r4 1/3');
    fb(d, 'step', id, 'ship.spec', 'done');
    expect(fb(d, 'state', id).lines.some((l) => l.startsWith('RETRY'))).toBe(false);
    // a loop without reset keys has no target; reset-loop ends the retry pass
    fb(d, 'attempt', id, 'ship.other', '2');
    fb(d, 'attempt', id, 'build.n7', '3', 'build.implement');
    expect(fb(d, 'state', id).lines.filter((l) => l.startsWith('RETRY'))).toEqual(['RETRY build.n7 1/3']);
    fb(d, 'reset-loop', id, 'build.n7');
    expect(fb(d, 'state', id).lines.some((l) => l.startsWith('RETRY'))).toBe(false);
  });

  it('a conflicting item goes back to its owner through its own merge loop; the others stay done (6)', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'step', id, 'build.implement', 'start');
    fb(d, 'step', id, 'build.implement.1', 'done', 'branch=impl-a');
    fb(d, 'step', id, 'build.implement.2', 'done', 'branch=impl-b');
    const fbk = 'Your branch impl-b conflicts with the run branch: merge impl-b into your new branch, resolve, commit.';
    expect(fb(d, 'attempt', id, 'build.implement.merge', '2', '--feedback', fbk, 'build.implement.2').last).toBe('ATTEMPT 1/2');
    const st = fb(d, 'state', id).lines;
    expect(st).toContain('STEP build.implement.1 done');
    expect(st.some((l) => l.startsWith('STEP build.implement.2 '))).toBe(false);
    expect(st).toContain('RETRY build.implement.merge 1/2');
    expect(fb(d, 'feedback', id, 'build.implement.merge').out).toBe(fbk + '\n');
    fb(d, 'step', id, 'build.implement.2', 'done', 'branch=impl-b-a2');
    expect(fb(d, 'state', id).lines.some((l) => l.startsWith('RETRY'))).toBe(false);
    expect(fb(d, 'attempt', id, 'build.implement.merge', '2', 'build.implement.2').last).toBe('ATTEMPT 2/2');
    expect(fb(d, 'attempt', id, 'build.implement.merge', '2', 'build.implement.2').last).toBe('EXHAUSTED 2/2');
    // a new pass of the test loop (it re-runs build.implement) gives the merges a fresh budget
    fb(d, 'attempt', id, 'build.n7', '3', 'build.implement', 'build.run-tests');
    expect(fb(d, 'state', id).lines.some((l) => l.startsWith('LOOP build.implement.merge'))).toBe(false);
  });

  it('an agent\'s own checks inside its step are CHECK lines, never STEP lines (7)', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'script', id, 'ship.spec.spec-lint', 'say', '1', 'missing section').last).toBe('SCRIPT FAILED ship.spec.spec-lint exit=1');
    expect(fb(d, 'script', id, 'build.implement.2.no-main-push', 'say', '0', 'ok').last).toBe('SCRIPT OK build.implement.2.no-main-push');
    expect(fb(d, 'check', id, 'build.implement.3', 'say', '0', 'ok').last).toBe('VERDICT PASS build.implement.3');
    fb(d, 'check', id, 'build.run-tests', 'say', '0', 'ok');
    // a copy's scripts and checks are its steps (copy ids come right after the workflow): a copy that
    // starts again must see them done, or it runs them again
    fb(d, 'script', id, 'build.3.open', 'say', '0', 'ok');
    fb(d, 'check', id, 'build.3.red', 'say', '0', 'ok');
    fb(d, 'check', id, 'build.1.2.green', 'say', '0', 'ok');
    fb(d, 'script', id, 'build.3.implement.2', 'say', '0', 'ok');
    fb(d, 'script', id, 'build.3.implement.lint', 'say', '0', 'ok');
    expect(fb(d, 'state', id).lines).toEqual([
      'STEP build.1.2.green done',
      'STEP build.3.implement.2 done',
      'STEP build.3.open done',
      'STEP build.3.red done',
      'STEP build.implement.3 done',
      'STEP build.run-tests done',
      'CHECK build.3.implement.lint done',
      'CHECK build.implement.2.no-main-push done',
      'CHECK ship.spec.spec-lint failed',
      `BRANCH flowbench/${id}`,
    ]);
    // a loop that re-runs the step clears its checks too
    fb(d, 'attempt', id, 'ship.r4', '3', 'ship.spec');
    expect(fb(d, 'state', id).lines.some((l) => l.startsWith('CHECK ship.spec'))).toBe(false);
  });

  it('state prints the gate comment: GATE <key> <decision> "<comment>" (8)', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'gate', id, 'ship.approve-spec', 'reject', 'needs tests\nand "docs"');
    fb(d, 'gate', id, 'ship.approve-change', 'ship');
    expect(fb(d, 'state', id).lines.filter((l) => l.startsWith('GATE'))).toEqual(['GATE ship.approve-change ship', 'GATE ship.approve-spec reject "needs tests and "docs""']);
  });
});

describe('waits (contract v5)', () => {
  const waitOf = (d: string, id: string, key: string) => {
    const kv: Record<string, string> = {};
    for (const l of runFile(d, id, `waits/${key}.wait`).split('\n').filter(Boolean)) kv[l.slice(0, l.indexOf('='))] = l.slice(l.indexOf('=') + 1);
    return kv;
  };
  const hasWait = (d: string, id: string, key: string) => existsSync(join(d, '.work/runs', id, 'waits', `${key}.wait`));

  it('wait writes the wait file with every field; state prints WAIT in its place; gate clears it', () => {
    const d = kitRepo();
    const id = start(d);
    fbIn(d, '- a\n', 'put', id, 'tasks.md');
    writeFile(join(d, '.work/runs', id), 'design.md', '# d\n');
    fb(d, 'halt', id, 'build.run-tests', 'tests fail');
    const r = fb(d, 'wait', id, 'ship.approve-spec', 'gate', 'Build this\ndesign?', '--answers', 'approve,reject', '--comment-on', 'reject',
      '--show', `.work/runs/${id}/tasks.md,design.md,docs/brief.md`, '--ask', 'tech-lead');
    expect(r.code, r.err).toBe(0);
    expect(r.lines).toEqual(['WAITING ship.approve-spec']);
    const w = waitOf(d, id, 'ship.approve-spec');
    expect(w).toEqual({
      kind: 'gate', question: 'Build this design?', answers: 'approve,reject', comment: 'reject',
      show: `.work/runs/${id}/tasks.md,.work/runs/${id}/design.md,docs/brief.md`, ask: 'tech-lead', since: w.since,
    });
    expect(w.since).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(readdirSync(join(d, '.work/runs', id, 'waits'))).toEqual(['build.run-tests.wait', 'ship.approve-spec.wait']);
    expect(runFile(d, id, 'log.md')).toContain('WAIT ship.approve-spec gate');
    expect(fb(d, 'state', id).lines).toEqual([
      'STEP build.run-tests blocked',
      'HALTED build.run-tests tests fail',
      'WAIT build.run-tests halt "tests fail"',
      'WAIT ship.approve-spec gate "Build this design?"',
      `BRANCH flowbench/${id}`,
    ]);
    const re = /^WAIT (\S+) (gate|halt) "(.*)"$/;
    expect(fb(d, 'state', id).lines.filter((l) => l.startsWith('WAIT ')).every((l) => re.test(l))).toBe(true);
    fb(d, 'gate', id, 'ship.approve-spec', 'approve');
    expect(hasWait(d, id, 'ship.approve-spec')).toBe(false);
    expect(hasWait(d, id, 'build.run-tests')).toBe(true);
  });

  it('a " in the question becomes \'; optional fields stay empty', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'wait', id, 'ship.approve-spec', 'gate', 'Ship "it"?', '--answers', 'approve,reject').code).toBe(0);
    expect(waitOf(d, id, 'ship.approve-spec')).toMatchObject({ question: "Ship 'it'?", comment: '', show: '', ask: '' });
    expect(fb(d, 'state', id).lines).toContain(`WAIT ship.approve-spec gate "Ship 'it'?"`);
  });

  it('asking the same open wait again keeps its since; a changed ask or a new wait after the gate gets a new one', () => {
    const d = kitRepo();
    const id = start(d);
    const f = join(d, '.work/runs', id, 'waits', 'ship.approve-spec.wait');
    const ask = (q: string) => fb(d, 'wait', id, 'ship.approve-spec', 'gate', q, '--answers', 'approve,reject', '--show', 'docs');
    const old = '2020-01-01T00:00:00Z';
    const backdate = () => writeFileSync(f, readFileSync(f, 'utf8').replace(/^since=.*$/m, `since=${old}`));
    expect(ask('Ship?').code).toBe(0);
    backdate();
    expect(ask('Ship?').lines).toEqual(['WAITING ship.approve-spec']);
    expect(waitOf(d, id, 'ship.approve-spec').since).toBe(old);
    expect(readFileSync(f, 'utf8').match(/^since=/gm)).toHaveLength(1);
    expect(ask('Ship it now?').code).toBe(0);
    expect(waitOf(d, id, 'ship.approve-spec')).toMatchObject({ question: 'Ship it now?' });
    expect(waitOf(d, id, 'ship.approve-spec').since).not.toBe(old);
    backdate();
    fb(d, 'gate', id, 'ship.approve-spec', 'reject', 'no');
    expect(ask('Ship it now?').code).toBe(0);
    expect(waitOf(d, id, 'ship.approve-spec').since).not.toBe(old);
    // a halt asked again with the same reason keeps its since too
    fb(d, 'halt', id, 'ship.plan', 'no spec');
    const h = join(d, '.work/runs', id, 'waits', 'ship.plan.wait');
    writeFileSync(h, readFileSync(h, 'utf8').replace(/^since=.*$/m, `since=${old}`));
    fb(d, 'halt', id, 'ship.plan', 'no spec');
    expect(waitOf(d, id, 'ship.plan').since).toBe(old);
  });

  it('--show takes a folder too (it need not exist yet), stored as given', () => {
    const d = kitRepo();
    const id = start(d);
    const r = fb(d, 'wait', id, 'ship.approve-spec', 'gate', 'Build this spec?', '--answers', 'approve,reject', '--comment-on', 'reject',
      '--show', `.work/runs/${id}/spec.md`, '--ask', 'the tech lead');
    expect(r.code, r.err).toBe(0);
    expect(waitOf(d, id, 'ship.approve-spec')).toMatchObject({ show: `.work/runs/${id}/spec.md`, ask: 'the tech lead', comment: 'reject' });
    expect(fb(d, 'wait', id, 'ship.approve-change', 'gate', 'Merge?', '--answers', 'ship,hold,reject',
      '--show', `.work/runs/${id}/changes,.work/runs/${id}/reviews/,docs`).code).toBe(0);
    expect(waitOf(d, id, 'ship.approve-change').show).toBe(`.work/runs/${id}/changes,.work/runs/${id}/reviews/,docs`);
    expect(fb(d, 'wait', id, 'ship.approve-change', 'gate', 'Merge?', '--answers', 'ship', '--show', `.work/runs/${id}/../x/`).code).toBe(2);
    expect(fb(d, 'wait', id, 'ship.approve-change', 'gate', 'Merge?', '--answers', 'ship', '--show', '/abs/dir/').code).toBe(2);
  });

  it('refuses unsafe --show paths, a missing --answers, a bad kind or comment-on (exit 2, nothing written)', () => {
    const d = kitRepo();
    const id = start(d);
    const w = (...a: string[]) => fb(d, 'wait', id, 'ship.approve-spec', 'gate', 'Q?', ...a);
    for (const p of ['../x.md', '/etc/passwd', 'a/../../b', 'C:/x']) {
      const r = w('--answers', 'approve,reject', '--show', p);
      expect(r.code, p).toBe(2);
      expect(r.err).toMatch(/not a safe path/);
    }
    expect(w().code).toBe(2);
    expect(w('--answers', 'approve,,reject').code).toBe(2);
    expect(w('--answers', 'approve,reject', '--comment-on', 'maybe').code).toBe(2);
    expect(fb(d, 'wait', id, 'ship.approve-spec', 'halt', 'Q?', '--answers', 'retry').code).toBe(2);
    expect(hasWait(d, id, 'ship.approve-spec')).toBe(false);
  });

  it('halt writes a halt wait; step start and reset-loop clear it; abandon clears every wait', () => {
    const d = kitRepo();
    const id = start(d);
    fb(d, 'halt', id, 'ship.plan', 'no spec\tyet');
    expect(waitOf(d, id, 'ship.plan')).toMatchObject({ kind: 'halt', question: 'no spec yet', answers: 'retry,abandon', comment: '', show: '', ask: '' });
    expect(fb(d, 'state', id).lines).toContain('WAIT ship.plan halt "no spec yet"');
    // a step start removes the halt (as before) and its wait; another key's gate wait stays
    fb(d, 'wait', id, 'ship.approve-spec', 'gate', 'OK?', '--answers', 'approve,reject');
    fb(d, 'step', id, 'ship.plan', 'done');
    expect(hasWait(d, id, 'ship.plan')).toBe(true);
    fb(d, 'step', id, 'ship.plan', 'start');
    expect(hasWait(d, id, 'ship.plan')).toBe(false);
    expect(hasWait(d, id, 'ship.approve-spec')).toBe(true);
    fb(d, 'halt', id, 'build.run-tests', 'still failing');
    fb(d, 'reset-loop', id, 'build.n7');
    expect(hasWait(d, id, 'build.run-tests')).toBe(false);
    expect(fb(d, 'state', id).lines.filter((l) => l.startsWith('WAIT '))).toEqual(['WAIT ship.approve-spec gate "OK?"']);
    fb(d, 'halt', id, 'ship.plan', 'again');
    fb(d, 'abandon', id, 'stop');
    expect(readdirSync(join(d, '.work/runs', id, 'waits'))).toEqual([]);
  });

  it('run-start <cmd> --resume <id> checks out that run\'s branch; fails on an unknown, foreign or finished run', () => {
    const d = kitRepo();
    const id = start(d);
    const id2 = start(d, '--new');
    expect(branchOf(d)).toBe(`flowbench/${id2}`);
    // a resume does not check the tree
    writeFile(d, 'wip.txt', 'x\n');
    const r = fb(d, 'run-start', 'ship', '--resume', id);
    expect(r.code, r.err).toBe(0);
    expect(r.lines).toEqual([`BRANCH flowbench/${id}`, `RESUME ${id}`]);
    expect(branchOf(d)).toBe(`flowbench/${id}`);
    expect(fb(d, 'run-start', '/ship', '--resume', id).last).toBe(`RESUME ${id}`);
    const unknown = fb(d, 'run-start', 'ship', '--resume', 'ship-19990101-000000');
    expect(unknown.code).toBe(1);
    expect(unknown.err).toMatch(/^fb\.sh: there is no run/);
    expect(fb(d, 'run-start', 'ship', '--resume', '../x').code).toBe(1);
    const foreign = fb(d, 'run-start', 'other', '--resume', id);
    expect(foreign.code).toBe(1);
    expect(foreign.err).toMatch(/belongs to \/ship/);
    fb(d, 'step', id, 'ship.done', 'done');
    const done = fb(d, 'run-start', 'ship', '--resume', id);
    expect(done.code).toBe(1);
    expect(done.err).toMatch(/is finished/);
    expect(fb(d, 'run-start', 'ship', '--resume').code).toBe(2);
    expect(fb(d, 'run-start', 'ship', '--new', '--resume', id2).code).toBe(2);
  });

  it('with FLOWBENCH_BRANCH=off, --resume prints only RESUME', () => {
    const d = kitRepo();
    commitFile(d, '.flowbench/config.env', 'FLOWBENCH_BRANCH=off\n');
    const id = start(d);
    expect(fb(d, 'run-start', 'ship', '--resume', id).lines).toEqual([`RESUME ${id}`]);
  });
});

describe('runs with their own worktree (run-start --worktree)', () => {
  const head = (d: string, rev = 'HEAD') => git(d, 'rev-parse', rev).out.trim();
  /** run-start --new --worktree → [id, its worktree]. */
  function startWt(d: string): [string, string] {
    const r = fb(d, 'run-start', 'ship', '--new', '--worktree');
    expect(r.code, r.err).toBe(0);
    const id = r.last.match(/^RUN (\S+)$/)![1]!;
    expect(r.lines).toEqual([`BRANCH flowbench/${id}`, expect.stringMatching(/^DIR /), `RUN ${id}`]);
    const dir = resolve(r.lines[1]!.slice(4));
    expect(dir).toBe(join(d, '.work/run-wt', id));
    return [id, dir];
  }

  it('two runs at once: separate worktrees and branches, the main checkout untouched', () => {
    const d = kitRepo();
    const main = head(d);
    // the main checkout's own uncommitted work does not stop a run that has its own worktree
    writeFile(d, 'notes.txt', 'mine\n');
    const [a, wa] = startWt(d);
    const [b, wb] = startWt(d);
    expect(a).not.toBe(b);
    expect(branchOf(d)).toBe('main');
    expect(branchOf(wa)).toBe(`flowbench/${a}`);
    expect(branchOf(wb)).toBe(`flowbench/${b}`);
    expect(head(wa)).toBe(main);
    expect(runFile(d, a, 'run.env')).toContain(`worktree=.work/run-wt/${a}\n`);
    expect(runFile(d, a, 'run.env')).toContain('base=main\n');
    expect(existsSync(join(wa, 'notes.txt'))).toBe(false);
    // state lives in the main checkout, read from anywhere
    fb(wa, 'step', a, 'ship.spec', 'done');
    fb(wb, 'step', b, 'ship.spec', 'start');
    expect(fb(d, 'state', a).lines).toEqual(['STEP ship.spec done', `BRANCH flowbench/${a}`]);
    expect(fb(d, 'state', b).lines).toEqual(['STEP ship.spec start', `BRANCH flowbench/${b}`]);
    // commit goes to the run's own branch, from its worktree or from the main checkout
    writeFile(wa, 'src/a.txt', 'a\n');
    expect(fb(d, 'commit', a, 'work of a').last).toMatch(/^COMMITTED /);
    writeFile(wb, 'src/b.txt', 'b\n');
    expect(fb(wb, 'commit', b, 'work of b').last).toMatch(/^COMMITTED /);
    expect(git(d, 'show', '--name-only', '--format=', `flowbench/${a}`).out.trim()).toBe('src/a.txt');
    expect(git(d, 'show', '--name-only', '--format=', `flowbench/${b}`).out.trim()).toBe('src/b.txt');
    expect(head(d)).toBe(main);
    expect(git(d, 'status', '--porcelain').out.trim()).toBe('?? notes.txt');
    // a check runs in the run's worktree against its lock
    expect(fb(wa, 'check', a, 'ship.lint', 'say', '0', 'ok').last).toBe('VERDICT PASS ship.lint');
  });

  it('integrate inside a run worktree lands on that run\'s branch; item worktrees branch from it', () => {
    const d = kitRepo();
    const [id, wt] = startWt(d);
    commitFile(wt, 'src/base.txt', 'run work\n');
    git(wt, 'worktree', 'add', '-q', join(d, '.work/wt/x'), '-b', 'item-x');
    const item = join(d, '.work/wt/x');
    expect(readFileSync(join(item, 'src/base.txt'), 'utf8')).toBe('run work\n');
    commitFile(item, 'src/x.txt', 'x\n');
    const r = fb(wt, 'integrate', id, 'item-x');
    expect(r.lines).toEqual(['INTEGRATED item-x', 'INTEGRATE OK 1']);
    expect(readFileSync(join(wt, 'src/x.txt'), 'utf8')).toBe('x\n');
    expect(branchOf(d)).toBe('main');
    expect(existsSync(join(d, 'src/x.txt'))).toBe(false);
    // from the main checkout it merges into the run's worktree too
    commitFile(item, 'src/y.txt', 'y\n');
    expect(fb(d, 'integrate', id, 'item-x').last).toBe('INTEGRATE OK 1');
    expect(existsSync(join(wt, 'src/y.txt'))).toBe(true);
    expect(existsSync(join(d, 'src/y.txt'))).toBe(false);
  });

  it('resume: --resume works from the main checkout and makes a removed worktree again; a plain run-start resumes only the run of the worktree it is in', () => {
    const d = kitRepo();
    const [a, wa] = startWt(d);
    const [b] = startWt(d);
    const r = fb(d, 'run-start', 'ship', '--resume', a);
    expect(r.code, r.err).toBe(0);
    expect(r.lines).toEqual([`BRANCH flowbench/${a}`, expect.stringMatching(/^DIR /), `RESUME ${a}`]);
    expect(resolve(r.lines[1]!.slice(4))).toBe(wa);
    expect(branchOf(d)).toBe('main');
    expect(fb(wa, 'run-start', 'ship').last).toBe(`RESUME ${a}`);
    expect(fb(wa, 'run-start', 'ship', '--resume', b).last).toBe(`RESUME ${b}`);
    git(d, 'worktree', 'remove', '--force', wa);
    expect(fb(d, 'commit', a, 'x').code).toBe(2); // the worktree is gone
    expect(fb(d, 'run-start', 'ship', '--resume', a).last).toBe(`RESUME ${a}`);
    expect(branchOf(wa)).toBe(`flowbench/${a}`);
    // the main checkout's plain run-start does not pick up a run that has its own worktree
    const plain = fb(d, 'run-start', 'ship');
    expect(plain.last).toMatch(/^RUN /);
    expect(plain.last).not.toBe(`RUN ${a}`);
  });

  it('a main checkout left on an old run\'s branch: a new run starts from the default branch, not from that run\'s work', () => {
    const d = kitRepo();
    const main = head(d, 'main');
    const old = start(d);
    expect(branchOf(d)).toBe(`flowbench/${old}`);
    commitFile(d, 'src/old.txt', 'unmerged work of the old run\n');
    const [id, wt] = startWt(d);
    expect(head(wt)).toBe(main);
    expect(existsSync(join(wt, 'src/old.txt'))).toBe(false);
    expect(runFile(d, id, 'run.env')).toContain('base=main\n');
    expect(branchOf(d)).toBe(`flowbench/${old}`);
    // --worktree without --new never resumes the old run in the main checkout
    const again = fb(d, 'run-start', 'ship', '--worktree');
    expect(again.last).toMatch(/^RUN /);
    expect(again.last).not.toBe(`RUN ${old}`);
    expect(again.lines[1]).toMatch(/^DIR /);
  });
});

describe("the app's engine (docs/engine.md)", () => {
  it("the dressed entry point hands every call to .work/engine/fb.sh, with the repo's harness", () => {
    const d = kitRepo();
    // stands for the engine the app wrote: it prints what it was given
    writeFile(d, '.work/engine/fb.sh', 'printf "ENGINE %s|%s\\n" "$*" "$FLOWBENCH_HARNESS"\n', true);
    const r = run('bash', [FB, 'state', 'nothing'], d);
    expect(r.code).toBe(0);
    expect(r.last).toMatch(/^ENGINE state nothing\|.*\.flowbench$/);
  });

  it('without the engine in place it says how to start a run, and does nothing', () => {
    const d = kitRepo();
    const r = run('bash', [FB, 'run-start', 'ship'], d);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/run engine is not in place.*flowbench run/);
    expect(existsSync(join(d, '.work/runs'))).toBe(false);
  });

  it('the engine finds the harness through FLOWBENCH_HARNESS, and does not pass it on', () => {
    const d = kitRepo();
    writeFile(d, '.work/engine/fb.sh', ENGINE.content, true);
    const r = run('bash', ['.work/engine/fb.sh', 'run-start', 'ship'], d, { FLOWBENCH_HARNESS: join(d, '.flowbench') });
    expect(r.code).toBe(0);
    expect(r.last).toMatch(/^RUN \S+$/);
    expect(fb(d, 'preflight', '--workflow', 'ship').out).not.toMatch(/FLOWBENCH_HARNESS/);
  });
});
