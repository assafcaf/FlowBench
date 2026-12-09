/**
 * Every way a worker's call to the machine can end, proven one by one (standard R6, R9). The pure
 * readers of an end (git's, a process's, a thrown value) take crafted inputs, so the ends a real
 * machine shows rarely (a signal, a timeout, a value that is not an Error) are proven, not hoped for.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { absent, asError, settle, unlessAbsent } from '../src/fail.js';
import { GIT_OUTPUT_LIMIT, GIT_TIMEOUT_MS, KILL_GRACE_MS, SIGNALLED_CODE, Workspace, commitAll, endOf, git, gitOk, gitResult, gitSaid, runGit, killTree, markStepProcess, run, runScript, STEP_OOM_SCORE, scriptEnv, type Git, type GitEnd, type GitResult, type ProcessControl } from '../src/index.js';
import { BASH, dress, repo, sh, tmp } from './support.js';

const coded = (code: string): Error => Object.assign(new Error(`failed with ${code}`), { code });

/** A read that throws `e`, whatever it is (Node's APIs throw Errors; a `catch` must still take anything). */
const throwing =
  (e: unknown) =>
  (): string => {
    throw e;
  };

describe('a thrown value', () => {
  it('is the same Error when it is one, and an Error with its words when it is not', () => {
    const e = new Error('x');
    expect(asError(e)).toBe(e);
    expect(asError('words')).toEqual(new Error('A value that is not an Error was thrown: words'));
    expect(asError(undefined).message).toBe('A value that is not an Error was thrown: undefined');
  });

  it('means "not there" only for ENOENT and ENOTDIR', () => {
    expect(absent(coded('ENOENT'))).toBe(true);
    expect(absent(coded('ENOTDIR'))).toBe(true);
    expect(absent(coded('EACCES'))).toBe(false);
    expect(absent(new Error('no code'))).toBe(false);
    expect(absent({ code: 'ENOENT' })).toBe(false);
  });

  it('a read that fails for any reason but absence is thrown, as an Error', () => {
    expect(unlessAbsent(() => 'v')).toBe('v');
    expect(unlessAbsent(throwing(coded('ENOENT')))).toBeUndefined();
    expect(() => unlessAbsent(throwing(coded('EACCES')))).toThrow('failed with EACCES');
    expect(() => unlessAbsent(throwing('not an error'))).toThrow('A value that is not an Error was thrown: not an error');
  });

  it('a step settles to its value, or to its failure as an Error', async () => {
    await expect(settle(() => 1)).resolves.toBe(1);
    await expect(settle(throwing(7))).rejects.toThrow('A value that is not an Error was thrown: 7');
  });
});

describe('how a git command ended (W9)', () => {
  const bounds = { timeoutMs: GIT_TIMEOUT_MS, outputLimit: GIT_OUTPUT_LIMIT };
  const end = (o: Partial<GitEnd>): GitEnd => ({ timedOut: false, overflowed: false, status: 0, signal: null, stdout: '', stderr: '', ...o });

  it('an exit, whatever its code, is a result', () => {
    expect(gitResult(end({ status: 1, stdout: 'o', stderr: 'e' }), '/r', ['diff'], bounds)).toEqual({ code: 1, stdout: 'o', stderr: 'e' });
  });
  it('a git past its time or its output bound is named as that', () => {
    expect(() => gitResult(end({ timedOut: true, status: null, signal: 'SIGKILL' }), '/r', ['merge'], bounds)).toThrow(`git merge in /r ran past ${String(GIT_TIMEOUT_MS / 1000)} s and was ended.`);
    expect(() => gitResult(end({ overflowed: true, status: null, signal: 'SIGKILL' }), '/r', ['log'], bounds)).toThrow(`git log in /r printed more than ${String(GIT_OUTPUT_LIMIT)} bytes and was ended.`);
  });
  it('a git that could not start says why', () => {
    expect(() => gitResult(end({ startError: coded('ENOENT'), status: -2 }), '/r', ['status'], bounds)).toThrow('git status in /r could not run: failed with ENOENT');
  });
  it('a git ended by a signal names it, and says so when Node named none', () => {
    expect(() => gitResult(end({ status: null, signal: 'SIGKILL' }), '/r', ['add'], bounds)).toThrow('git add in /r was ended by SIGKILL.');
    expect(() => gitResult(end({ status: null, signal: null }), '/r', ['add'], bounds)).toThrow('git add in /r was ended by a signal Node did not name.');
  });
  it('what git said: its last error line, else its last output line, else its exit code', () => {
    expect(gitSaid({ code: 1, stdout: 'a\nb\n', stderr: 'x\r\ny\n' })).toBe('y');
    expect(gitSaid({ code: 1, stdout: 'a\nb\n', stderr: ' \n' })).toBe('b');
    expect(gitSaid({ code: 3, stdout: '', stderr: '' })).toBe('git exited 3');
  });
  it('a git that must succeed gives its output, or fails with what it was for', async () => {
    const say = (r: GitResult): Git => () => Promise.resolve(r);
    expect(await gitOk(say({ code: 0, stdout: 'out', stderr: '' }), '/r', ['x'], 'X')).toBe('out');
    await expect(gitOk(say({ code: 2, stdout: '', stderr: 'bad\n' }), '/r', ['x'], 'Could not X')).rejects.toThrow('Could not X: bad');
  });
  it('the machine\'s git runs, and one in a folder that is not there could not run', async () => {
    expect((await git(tmp(), ['--version'])).stdout).toMatch(/^git version/);
    await expect(git(join(tmp(), 'gone'), ['status'])).rejects.toThrow(/git status in .* could not run/);
  });
  it('a git that prints past its bound is ended and fails', async () => {
    await expect(runGit(tmp(), ['--version'], { timeoutMs: GIT_TIMEOUT_MS, outputLimit: 4 })).rejects.toThrow(/git --version in .* printed more than 4 bytes and was ended\./);
  });
  it('a git past its bound that cannot be ended is a failure that says so', async () => {
    await expect(runGit(tmp(), ['--version'], { timeoutMs: GIT_TIMEOUT_MS, outputLimit: 4 }, fakeControl('linux', coded('EPERM')))).rejects.toThrow(/git --version in .* ran past a bound and could not be ended: failed with EPERM/);
  });
  it('a git that runs past its time is ended and fails, and never holds the engine meanwhile', async () => {
    // a git alias that runs a shell which outlives its bound; its child keeps git's output open after git is killed
    const d = tmp();
    let pending = true;
    const r = runGit(d, ['-c', 'alias.wait=!sleep 60', 'wait'], { timeoutMs: 200, outputLimit: GIT_OUTPUT_LIMIT }).finally(() => {
      pending = false;
    });
    // the call returned at once: the engine's event loop is free while git runs (review F5)
    expect(pending).toBe(true);
    await expect(r).rejects.toThrow(/git -c in .* ran past 0\.2 s and was ended\./);
  });
  it('a git whose effect is given up is ended at once and fails as stopped (join: first, Stop)', async () => {
    const stop = new AbortController();
    const r = runGit(tmp(), ['-c', 'alias.wait=!sleep 60', 'wait'], { timeoutMs: GIT_TIMEOUT_MS, outputLimit: GIT_OUTPUT_LIMIT, signal: stop.signal });
    stop.abort();
    await expect(r).rejects.toThrow('Stopped.');
    const gone = new AbortController();
    gone.abort();
    await expect(runGit(tmp(), ['--version'], { timeoutMs: GIT_TIMEOUT_MS, outputLimit: GIT_OUTPUT_LIMIT, signal: gone.signal })).rejects.toThrow('Stopped.');
  });
  it('a git move given up while it waits for its turn never starts; one under way gets the signal', async () => {
    const p = repo();
    const seen: Array<AbortSignal | undefined> = [];
    let started: () => void = () => undefined;
    const running = new Promise<void>((r) => (started = r));
    const ws = new Workspace(p, (cwd, args, signal) => {
      seen.push(signal);
      started();
      return git(cwd, args);
    });
    const stop = new AbortController();
    const first = ws.perform({ kind: 'commit', message: 'm' }, stop.signal);
    const second = ws.perform({ kind: 'commit', message: 'm' }, stop.signal);
    await running;
    stop.abort();
    await expect(first).resolves.toEqual({ kind: 'commit' });
    await expect(second).rejects.toThrow('Stopped.');
    expect(seen.every((s) => s === stop.signal)).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
  });
});

/** Real git, except that the command `args` start with gives back `answer`. */
const gitExcept =
  (start: readonly string[], answer: GitResult): Git =>
  (cwd, args) =>
    start.every((a, i) => args[i] === a) ? Promise.resolve(answer) : git(cwd, args);

describe('git answers the workspace does not expect', () => {
  it('a staged-files check that neither says yes nor no is a failure with git\'s words', async () => {
    const { dir } = repo();
    await expect(commitAll(dir, 'x', gitExcept(['diff', '--cached'], { code: 128, stdout: '', stderr: 'fatal: index broken\n' }))).rejects.toThrow(`Could not read what is staged in ${dir}: fatal: index broken`);
  });

  it('a merge git refuses with no conflict (an untracked file in the way) is an error, and the run branch is left as it was', async () => {
    const p = repo();
    sh(p.dir, 'checkout', '-qb', 'side');
    writeFileSync(join(p.dir, 'x.md'), 'side\n');
    sh(p.dir, 'add', 'x.md');
    sh(p.dir, 'commit', '-qm', 'side');
    sh(p.dir, 'checkout', '-q', 'run-1');
    writeFileSync(join(p.dir, 'x.md'), 'mine, untracked\n');
    const head = sh(p.dir, 'rev-parse', 'HEAD');
    const ws = new Workspace(p);
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['side'] })).rejects.toThrow(/^Could not merge side: /);
    expect(sh(p.dir, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('a merge that fails with no conflict and no words says git\'s exit code', async () => {
    const p = repo();
    const ws = new Workspace(p, gitExcept(['merge', '--no-ff'], { code: 1, stdout: '', stderr: '' }));
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['main'] })).rejects.toThrow('Could not merge main: git exited 1');
  });

  /** A git whose merges stop half-way, with `conflicts` unmerged, and that answers `abort` and the MERGE_HEAD check as told. */
  const halfMerge = (o: { conflicts: string; abort: number; mergeHead: number }): Git => {
    let merged = false;
    return (cwd, args) => {
      const ok = (code: number, stderr = '') => Promise.resolve({ code, stdout: '', stderr });
      if (args[0] === 'merge' && args[1] === '--abort') return ok(o.abort, 'fatal: cannot abort\n');
      if (args[0] === 'merge') {
        merged = true;
        return ok(1, 'CONFLICT\n');
      }
      if (args[0] === 'diff') return Promise.resolve({ code: 0, stdout: o.conflicts, stderr: '' });
      // before its merge, the checkout is not merging
      if (args.includes('MERGE_HEAD')) return merged ? ok(o.mergeHead, 'fatal: broken refs\n') : ok(1);
      return git(cwd, args);
    };
  };

  it('a merge stopped with no conflicts (a hook refused it, say) is undone and is an error', async () => {
    const ws = new Workspace(repo(), halfMerge({ conflicts: '', abort: 0, mergeHead: 0 }));
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['main'] })).rejects.toThrow('Could not merge main: CONFLICT');
  });

  it('a checkout git cannot say is merging or not is an error naming it', async () => {
    const p = repo();
    const ws = new Workspace(p, halfMerge({ conflicts: 'shared.md\n', abort: 0, mergeHead: 128 }));
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['main'] })).rejects.toThrow(`Could not tell whether ${p.dir} is merging: fatal: broken refs`);
  });

  it('a conflict git cannot undo is an error naming the branch', async () => {
    const p = repo();
    const failing = halfMerge({ conflicts: 'shared.md\n', abort: 128, mergeHead: 0 });
    const ws = new Workspace(p, failing);
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['main'] })).rejects.toThrow('Could not undo the merge of main: fatal: cannot abort');
  });
});

describe('a missing gather part (W7)', () => {
  it('names each part when three or fewer are missing', async () => {
    const p = repo();
    const ws = new Workspace(p);
    ws.write('.work/runs/r1/c1.md', 'one');
    expect(await ws.perform({ kind: 'gather', inst: 'main:g', out: 'o.md', tpl: 'c{n}.md', copies: [{ n: 1 }, { n: 2 }] })).toEqual({
      kind: 'gather',
      ok: false,
      error: 'Nothing to merge from .work/runs/r1/c2.md: the copy did not write it.',
    });
  });
});

describe('a script the machine cannot run', () => {
  it('a Python script on a machine with no Python is the platform\'s failure', async () => {
    const p = repo();
    dress(p.dir, { py: { file: '.flowbench/scripts/py.py', body: 'print(1)\n' } });
    const step = { kind: 'check' as const, inst: 'main:a', name: 'n', script: 'py', args: [] };
    await expect(runScript(new Workspace(p), step, new AbortController().signal, { env: {}, tools: { platform: process.platform, bash: BASH, python: null } })).rejects.toThrow(/needs Python/);
  });
});

describe('a file that cannot be read for a reason other than absence', () => {
  it('fails the snapshot instead of reading as "not written"', async () => {
    const p = repo();
    const ws = new Workspace(p);
    // a name no file system takes (a NUL byte): Node refuses it on every platform, and it is not "not there"
    await expect(ws.perform({ kind: 'snapshot', inst: 'main:a', paths: ['bad\0name.md'] })).rejects.toThrow(/null bytes/);
  });
});

/** A machine where nothing is killed for real: it writes down what was asked. */
function fakeControl(platform: NodeJS.Platform, failWith?: unknown): ProcessControl & { asked: string[]; pending: Array<() => void> } {
  const asked: string[] = [];
  const pending: Array<() => void> = [];
  return {
    platform,
    asked,
    pending,
    signalGroup: (pid, s) => {
      asked.push(`${s} ${String(pid)}`);
      if (failWith !== undefined) throwing(failWith)();
    },
    later: (ms, f) => {
      asked.push(`after ${String(ms)} ms`);
      pending.push(f);
    },
    taskkill: (pid, onError) => {
      asked.push(`taskkill ${String(pid)}`);
      if (failWith instanceof Error) onError(failWith);
    },
  };
}

describe('ending a process and what it started (W18)', () => {
  const errors: Error[] = [];
  const onError = (e: Error) => errors.push(e);

  it('on POSIX asks its group to end, then kills it after the grace time', () => {
    const ctl = fakeControl('linux');
    killTree(42, onError, ctl);
    expect(ctl.asked).toEqual(['SIGTERM 42', `after ${String(KILL_GRACE_MS)} ms`]);
    for (const f of ctl.pending.splice(0)) f();
    expect(ctl.asked).toEqual(['SIGTERM 42', `after ${String(KILL_GRACE_MS)} ms`, 'SIGKILL 42']);
    expect(errors.splice(0)).toEqual([]);
  });

  it('a group already gone is not a failure; any other failure to signal is reported', () => {
    killTree(42, onError, fakeControl('darwin', coded('ESRCH')));
    expect(errors.splice(0)).toEqual([]);
    const ctl = fakeControl('linux', coded('EPERM'));
    killTree(42, onError, ctl);
    for (const f of ctl.pending.splice(0)) f();
    expect(errors.splice(0).map((e) => e.message)).toEqual(['failed with EPERM', 'failed with EPERM']);
    killTree(42, onError, fakeControl('linux', 'odd'));
    expect(errors.splice(0).map((e) => e.message)).toEqual(['A value that is not an Error was thrown: odd']);
  });

  it('on Windows ends its tree at once, reporting a failure to', () => {
    const ctl = fakeControl('win32', coded('ENOENT'));
    killTree(42, onError, ctl);
    expect(ctl.asked).toEqual(['taskkill 42']);
    expect(errors.splice(0).map((e) => e.message)).toEqual(['failed with ENOENT']);
  });

  it('a process that never started has nothing to end', () => {
    const ctl = fakeControl('linux');
    killTree(undefined, onError, ctl);
    expect(ctl.asked).toEqual([]);
  });
});

describe('how a process ended (W15)', () => {
  it('an exit is its code; a signal is a failure code and a note that names it', () => {
    expect(endOf(0, null)).toEqual({ code: 0, note: '' });
    expect(endOf(3, null)).toEqual({ code: 3, note: '' });
    expect(endOf(null, 'SIGKILL')).toEqual({ code: SIGNALLED_CODE, note: '\nEnded by SIGKILL.\n' });
    expect(endOf(null, null)).toEqual({ code: SIGNALLED_CODE, note: '\nEnded by a signal Node did not name.\n' });
  });
});

describe('a command whose platform fails it', () => {
  const env = scriptEnv(process.env);
  const never = new AbortController().signal;

  it('an output file that cannot be written is an error, never a result', async () => {
    const d = tmp();
    mkdirSync(join(d, 'out.txt'));
    await expect(run([BASH, '-c', 'echo x'], d, { signal: never, env, toFile: join(d, 'out.txt') })).rejects.toThrow(/EISDIR/);
  });

  it('a command stopped before it starts is ended at once', async () => {
    const stop = new AbortController();
    stop.abort();
    const r = await run([BASH, '-c', 'sleep 30'], tmp(), { signal: stop.signal, env });
    expect(r.stopped).toBe(true);
    expect(r.output).toMatch(/\nStopped\.\n$/);
  });

  it('a stopped command that cannot be ended is the platform\'s failure', async () => {
    const stop = new AbortController();
    const p = run([BASH, '-c', 'exit 0'], tmp(), { signal: stop.signal, env, control: fakeControl('linux', coded('EPERM')) });
    stop.abort();
    await expect(p).rejects.toThrow('failed with EPERM');
  });

  it('a command that cannot start and is stopped is still the failure to start', async () => {
    const stop = new AbortController();
    const p = run(['/no/such/program'], tmp(), { signal: stop.signal, env });
    stop.abort();
    await expect(p).rejects.toThrow(/\/no\/such\/program could not start/);
  });
});

describe('a step under memory pressure (ADR-0061)', () => {
  it.skipIf(process.platform !== 'linux')("a script's process is the kernel's first choice under OOM, never the engine", async () => {
    // The engine's own score is read before and after, not compared with the step's: these tests may
    // themselves run inside a step (the gate as a workflow's script), whose score they then inherit (FLOW-153).
    const own = readFileSync('/proc/self/oom_score_adj', 'utf8').trim();
    const r = await run([BASH, '-c', 'sleep 0.3; cat /proc/$$/oom_score_adj'], tmp(), { signal: new AbortController().signal, env: { PATH: process.env['PATH'] ?? '' } });
    expect(r.output.trim()).toBe(String(STEP_OOM_SCORE));
    expect(readFileSync('/proc/self/oom_score_adj', 'utf8').trim()).toBe(own);
  });

  it('marks only on Linux, and a process already gone is no news', () => {
    const wrote: Array<[string, string]> = [];
    markStepProcess(42, 'linux', (p, t) => wrote.push([p, t]));
    markStepProcess(42, 'darwin', (p, t) => wrote.push([p, t]));
    markStepProcess(undefined, 'linux', (p, t) => wrote.push([p, t]));
    expect(wrote).toEqual([['/proc/42/oom_score_adj', String(STEP_OOM_SCORE)]]);
    expect(() => {
      markStepProcess(42, 'linux', () => {
        throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      });
    }).not.toThrow();
  });
});
