/** fb.sh behaviour (docs/fb-sh-contract.md), run in temp git repos. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileTree } from '@flowbench/schema';
import { KIT } from '../src/index.js';
import { FB, cleanTemps, fb, git, gitRepo, padTree, run, writeFile } from './helpers.js';

let tree: FileTree;
beforeAll(() => {
  tree = padTree();
});
afterAll(cleanTemps);

const content = (path: string) => tree.files.find((f) => f.path === path)!.content;

/** A git repo with fb.sh, the pad-like manifest and its config.env committed. */
function kitRepo(): string {
  const d = gitRepo({ 'README.md': '# t\n', '.gitignore': '.work/\n.claude/worktrees/\n' });
  writeFile(d, FB, KIT.files['payload/claude/flowbench/bin/fb.sh']!.content, true);
  writeFile(d, '.claude/flowbench/manifest.json', content('payload/claude/flowbench/manifest.json'));
  writeFile(d, '.claude/flowbench/config.env', content('payload/config.env'));
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'kit');
  return d;
}

function start(d: string): string {
  const r = fb(d, 'run-start', 'ship');
  expect(r.code).toBe(0);
  expect(r.last).toMatch(/^RUN \S+$/);
  return r.last.split(' ')[1]!;
}

describe('run-start and state', () => {
  it('starts, resumes an unfinished run, --new forces one, a finished run is not resumed', () => {
    const d = kitRepo();
    const id = start(d);
    expect(existsSync(join(d, '.work/runs', id, 'log.md'))).toBe(true);
    expect(fb(d, 'run-start', 'ship').lines).toEqual([`RESUME ${id}`]);
    expect(fb(d, 'run-start', '/ship').lines).toEqual([`RESUME ${id}`]);
    const n = fb(d, 'run-start', 'ship', '--new');
    expect(n.last).toMatch(/^RUN /);
    const id2 = n.last.split(' ')[1]!;
    expect(id2).not.toBe(id);
    // the newest unfinished run is resumed; finishing it (root End done) leaves the older one
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id2}`);
    expect(fb(d, 'step', id2, 'ship.done', 'done').lines).toEqual(['STEP ship.done done']);
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id}`);
    // a nested End being done does not finish the run
    fb(d, 'step', id, 'build.finish', 'done');
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id}`);
    fb(d, 'step', id, 'ship.done', 'done');
    expect(fb(d, 'run-start', 'ship').last).toMatch(/^RUN /);
  });

  it('records steps, gates and loops and prints them as state lines', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'state', id).lines).toEqual([]);
    expect(fb(d, 'step', id, 'ship.spec', 'start').lines).toEqual(['STEP ship.spec start']);
    expect(fb(d, 'step', id, 'ship.spec', 'done', 'spec written').lines).toEqual(['STEP ship.spec done']);
    expect(fb(d, 'step', id, 'build.implement.2', 'blocked').lines).toEqual(['STEP build.implement.2 blocked']);
    expect(fb(d, 'step', id, 'ship.plan', 'skip').lines).toEqual(['STEP ship.plan skip']);
    expect(fb(d, 'gate', id, 'ship.approve-spec', 'approve').lines).toEqual(['GATE ship.approve-spec approve']);
    expect(fb(d, 'attempt', id, 'build.n7', '3').lines).toEqual(['ATTEMPT 1/3']);
    expect(fb(d, 'state', id).lines).toEqual([
      'STEP build.implement.2 blocked',
      'STEP ship.approve-spec done',
      'STEP ship.plan skip',
      'STEP ship.spec done',
      'GATE ship.approve-spec approve',
      'LOOP build.n7 1',
    ]);
    const log = readFileSync(join(d, '.work/runs', id, 'log.md'), 'utf8');
    expect(log).toContain('STEP ship.spec done: spec written');
    fb(d, 'log', id, 'a note for the human');
    expect(readFileSync(join(d, '.work/runs', id, 'log.md'), 'utf8')).toMatch(/- \S+Z a note for the human\n$/);
  });

  it('refuses bad input with exit 2 and a message', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'state', 'nope').code).toBe(2);
    expect(fb(d, 'step', id, 'ship.spec', 'finished').err).toMatch(/Unknown status/);
    expect(fb(d, 'step', id, '../x', 'done').code).toBe(2);
    expect(fb(d, 'attempt', id, 'l', 'three').code).toBe(2);
    expect(fb(d, 'check', id, 'k', 'true').code).toBe(2);
    expect(fb(d, 'frobnicate').code).toBe(2);
  });
});

describe('halt and gate', () => {
  it('halt marks the step blocked and prints HALTED', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'halt', id, 'ship.plan', 'no spec').lines).toEqual(['HALTED ship.plan']);
    expect(fb(d, 'state', id).lines).toEqual(['STEP ship.plan blocked']);
    expect(readFileSync(join(d, '.work/runs', id, 'halted'), 'utf8')).toBe('ship.plan\tno spec\n');
    expect(fb(d, 'run-start', 'ship').last).toBe(`RESUME ${id}`);
  });

  it('gate records the decision and comment and marks the step done', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'gate', id, 'ship.approve-change', 'reject', 'needs tests').lines).toEqual(['GATE ship.approve-change reject']);
    expect(readFileSync(join(d, '.work/runs', id, 'gates/ship.approve-change.decision'), 'utf8')).toBe('reject\n');
    expect(readFileSync(join(d, '.work/runs', id, 'gates/ship.approve-change.comment'), 'utf8')).toBe('needs tests\n');
    expect(fb(d, 'state', id).lines).toEqual(['STEP ship.approve-change done', 'GATE ship.approve-change reject']);
    expect(fb(d, 'gate', id, 'ship.approve-change', 'approve').lines).toEqual(['GATE ship.approve-change approve']);
    expect(fb(d, 'state', id).lines).toContain('GATE ship.approve-change approve');
  });
});

describe('attempt', () => {
  it('counts ATTEMPT k/max, then EXHAUSTED max/max without incrementing', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('ATTEMPT 1/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('ATTEMPT 2/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('ATTEMPT 3/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('EXHAUSTED 3/3');
    expect(fb(d, 'attempt', id, 'ship.r4', '3').last).toBe('EXHAUSTED 3/3');
    expect(fb(d, 'state', id).lines).toEqual(['LOOP ship.r4 3']);
  });

  it('clears the reset keys, their instances and a whole nested workflow; never its own counter', () => {
    const d = kitRepo();
    const id = start(d);
    for (const k of ['ship.spec', 'ship.plan', 'ship.build', 'ship.summarize', 'build.write-tests', 'build.implement', 'build.implement.1', 'build.implement.2', 'build.run-tests', 'build.finish', 'buildx.other'])
      fb(d, 'step', id, k, 'done');
    fb(d, 'attempt', id, 'build.n7', '3');
    fb(d, 'gate', id, 'ship.approve-change', 'reject', 'redo');
    fb(d, 'attempt', id, 'ship.r11', '2'); // r11 = 1, so the next attempt is 2/2
    expect(fb(d, 'attempt', id, 'ship.r11', '2', 'ship.build', 'build', 'ship.summarize', 'ship.approve-change').last).toBe('ATTEMPT 2/2');
    expect(fb(d, 'state', id).lines).toEqual([
      'STEP buildx.other done',
      'STEP ship.plan done',
      'STEP ship.spec done',
      'LOOP ship.r11 2',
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
});

describe('check and script', () => {
  it('check prints the output, then VERDICT PASS / VERDICT FAIL exit=<n> as the last line', () => {
    const d = kitRepo();
    const id = start(d);
    const pass = fb(d, 'check', id, 'build.run-tests', '--', 'bash', '-c', 'echo all green');
    expect(pass.lines).toEqual(['all green', 'VERDICT PASS build.run-tests']);
    const failed = fb(d, 'check', id, 'build.run-tests', '--timeout', '30', '--', 'bash', '-c', 'printf "2 failing"; exit 3');
    expect(failed.lines).toEqual(['2 failing', 'VERDICT FAIL build.run-tests exit=3']);
    expect(failed.code).toBe(0);
    expect(fb(d, 'state', id).lines).toEqual(['STEP build.run-tests done']);
    const log = readFileSync(join(d, '.work/runs', id, 'log.md'), 'utf8');
    expect(log).toContain('VERDICT PASS build.run-tests');
    expect(log).toContain('VERDICT FAIL build.run-tests exit=3');
    expect(readFileSync(join(d, '.work/runs', id, 'output/build.run-tests.log'), 'utf8')).toBe('2 failing');
  });

  it('a missing command fails with exit=127 and a timeout with exit=124', () => {
    const d = kitRepo();
    const id = start(d);
    expect(fb(d, 'check', id, 'c', '--', 'no-such-command-here').last).toBe('VERDICT FAIL c exit=127');
    const t0 = Date.now();
    const slow = fb(d, 'check', id, 'c', '--timeout', '1', '--', 'sleep', '20');
    expect(slow.last).toBe('VERDICT FAIL c exit=124');
    expect(slow.lines).toContain('Timed out after 1s.');
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it('script prints SCRIPT OK / SCRIPT FAILED exit=<n>; --stdout sends stdout to a file', () => {
    const d = kitRepo();
    const id = start(d);
    const out = `.work/runs/${id}/summary.md`;
    const ok = fb(d, 'script', id, 'ship.summarize', '--stdout', out, '--', 'bash', '-c', 'echo "# Summary"; echo warn >&2');
    expect(ok.lines).toEqual(['warn', 'SCRIPT OK ship.summarize']);
    expect(readFileSync(join(d, out), 'utf8')).toBe('# Summary\n');
    const bad = fb(d, 'script', id, 'ship.summarize', '--', 'bash', '-c', 'echo boom; exit 4');
    expect(bad.lines).toEqual(['boom', 'SCRIPT FAILED ship.summarize exit=4']);
    expect(fb(d, 'check', id, 'k', '--stdout', 'x', '--', 'true').code).toBe(2);
  });
});

describe('post, inbox, config', () => {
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
    writeFile(d, '.claude/flowbench/config.env', '# c\ntest_command="pnpm test --run"\nempty=\n');
    expect(fb(d, 'config', 'test_command').lines).toEqual(['pnpm test --run']);
    expect(fb(d, 'config', 'empty').lines).toEqual([]);
    const miss = fb(d, 'config', 'nope');
    expect(miss.code).not.toBe(0);
    expect(miss.err).toMatch(/not set/);
  });
});

describe('worktrees share one run', () => {
  it('state written from a worktree is the main checkout\'s run', () => {
    const d = kitRepo();
    const id = start(d);
    git(d, 'worktree', 'add', '-q', '.claude/worktrees/w1', '-b', 'w1');
    const wt = join(d, '.claude/worktrees/w1');
    expect(existsSync(join(wt, FB))).toBe(true);
    expect(fb(wt, 'run-start', 'ship').lines).toEqual([`RESUME ${id}`]);
    expect(fb(wt, 'step', id, 'build.implement.1', 'done').lines).toEqual(['STEP build.implement.1 done']);
    fb(wt, 'post', id, 'implement-1', 'write-tests', 'from the worktree');
    expect(fb(d, 'state', id).lines).toEqual(['STEP build.implement.1 done']);
    expect(fb(d, 'inbox', id, 'write-tests').last).toMatch(/from the worktree$/);
    expect(existsSync(join(wt, '.work'))).toBe(false);
    // and from a subfolder of the worktree
    writeFile(wt, 'src/x.txt', 'x\n');
    expect(spawnFrom(join(wt, 'src'), join(wt, FB), 'state', id).lines).toEqual(['STEP build.implement.1 done']);
  });
});

const spawnFrom = (cwd: string, script: string, ...args: string[]) => run('bash', [script, ...args], cwd);

describe('preflight', () => {
  it('fails with a count when the repo is not dressed', () => {
    const d = kitRepo();
    const r = fb(d, 'preflight');
    expect(r.code).toBe(1);
    // 4 scripts missing, settings.json missing, lock missing
    expect(r.last).toBe('PREFLIGHT FAILED 6');
    expect(r.lines.filter((l) => l.startsWith('FAIL')).length).toBe(6);
  });
});
