/** The script worker: only the dressed harness's scripts run, with a stated environment and a bounded output. */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXACT_ARGS_SH, KILL_GRACE_MS, OUTPUT_LIMIT, type ProcessControl, inputFailed, machineControl, exactCommand, type MachineTools, PASSED_ENV, PYTHON_NAMES, Workspace, findPython, interpreter, run, runScript, scriptEnv, scriptFile } from '../src/index.js';
import { BASH, TOOLS, dress, repo, tmp } from './support.js';

const never = new AbortController().signal;
const env = scriptEnv(process.env);

describe('the environment a script gets (W17)', () => {
  it('passes only the named variables of the machine, then the project\'s own', () => {
    const got = scriptEnv({ PATH: '/bin', HOME: '/h', SECRET_TOKEN: 's', ANTHROPIC_API_KEY: 'k' }, { PROJECT_VAR: 'p', HOME: '/project' });
    expect(got).toEqual({ PATH: '/bin', HOME: '/project', PROJECT_VAR: 'p', GIT_TERMINAL_PROMPT: '0' });
    expect(PASSED_ENV).not.toContain('ANTHROPIC_API_KEY');
  });

  it('a script sees no variable the engine was not told to pass', async () => {
    process.env['FB_TEST_SECRET'] = 'leak';
    try {
      const r = await run([BASH, '-c', 'echo "[${FB_TEST_SECRET:-none}]"'], tmp(), { signal: never, env: scriptEnv(process.env) });
      expect(r.output).toBe('[none]\n');
    } finally {
      delete process.env['FB_TEST_SECRET'];
    }
  });
});

describe('arguments reach a script exactly', () => {
  const win: MachineTools = { platform: 'win32', bash: 'C:/bash.exe', python: 'py' };
  const odd = ['{run}', '*.md', 'a b', '"q"', "it's", '{a,b}', '', 'back\\slash', 'line\nbreak', '$HOME'];

  it('elsewhere, and for any interpreter but bash, the arguments go on the command line as they are', () => {
    expect(exactCommand(['/bin/bash', '/s.sh'], ['a'], { PATH: '/b' }, { ...win, platform: 'linux', bash: '/bin/bash' })).toEqual({ argv: ['/bin/bash', '/s.sh', 'a'], env: { PATH: '/b' }, stopByInput: false });
    expect(exactCommand(['node', '/s.mjs'], ['a'], { PATH: '/b' }, win)).toEqual({ argv: ['node', '/s.mjs', 'a'], env: { PATH: '/b' }, stopByInput: false });
  });

  it('on Windows, a bash script gets its arguments through the environment, and Git Bash globs nothing', () => {
    expect(exactCommand(['C:/bash.exe', 'C:/s.sh'], ['{run}', "it's"], { PATH: '/b' }, win)).toEqual({
      argv: ['C:/bash.exe', EXACT_ARGS_SH, 'C:/s.sh'],
      env: { PATH: '/b', FLOWBENCH_ARGC: '2', FLOWBENCH_ARG_1: 'x{run}', FLOWBENCH_ARG_2: "xit's", MSYS: 'noglob' },
      stopByInput: true,
    });
    expect(exactCommand(['C:/bash.exe', 'C:/s.sh'], [], { MSYS: '' }, win).env).toEqual({ FLOWBENCH_ARGC: '0', MSYS: 'noglob' });
    expect(exactCommand(['C:/bash.exe', 'C:/s.sh'], [], { MSYS: 'winsymlinks:nativestrict' }, win).env['MSYS']).toBe('winsymlinks:nativestrict noglob');
  });

  it('the hand-off script gives every argument exactly, and nothing of its own to the script', async () => {
    // the same bash script runs on every platform, so this proves it on Linux and Windows alike
    const d = tmp();
    const show = join(d, 'show.sh');
    writeFileSync(show, 'for a in "$@"; do printf \'[%s]\\n\' "$a"; done; env | grep -c "^FLOWBENCH_" || true\n');
    const c = exactCommand([BASH, show], odd, env, { ...win, bash: BASH });
    const r = await run(c.argv, d, { signal: never, env: c.env, stopByInput: c.stopByInput });
    expect(r.output).toBe(`${odd.map((a) => `[${a}]\n`).join('')}0\n`);
    const bad = await run(c.argv, d, { signal: never, env: { ...c.env, FLOWBENCH_ARGC: '1; rm' }, stopByInput: c.stopByInput });
    expect(bad).toMatchObject({ code: 127, output: 'exact-args.sh: FLOWBENCH_ARGC is not a whole number: 1; rm\n' });
  });

  it('braces, globs, spaces and quotes reach a bash script unchanged, on every platform', async () => {
    const p = repo();
    dress(p.dir, { args: { file: '.flowbench/scripts/args.sh', body: 'for a in "$@"; do printf \'[%s]\\n\' "$a"; done\n' } });
    const ws = new Workspace(p);
    const r = await runScript(ws, { kind: 'check', inst: 'main:a', name: 'n', script: 'args', args: odd }, never, { env, tools: TOOLS });
    expect(r).toEqual({ kind: 'check', passed: true, output: odd.map((a) => `[${a}]\n`).join('') });
  });
});

describe('which script runs', () => {
  const dir = () => {
    const d = tmp();
    mkdirSync(join(d, '.flowbench'), { recursive: true });
    return d;
  };

  it('needs a manifest, in the harness format, that names it', () => {
    const d = dir();
    expect(scriptFile(d, 'x')).toEqual({ why: 'This repo has no .flowbench/manifest.json: dress it with the workflow first.' });
    writeFileSync(join(d, '.flowbench', 'manifest.json'), '{oops');
    expect(scriptFile(d, 'x')).toMatchObject({ why: expect.stringMatching(/^\.flowbench\/manifest\.json is not valid JSON/) as unknown });
    writeFileSync(join(d, '.flowbench', 'manifest.json'), '{"scripts": "no"}');
    expect(scriptFile(d, 'x')).toEqual({ why: ".flowbench/manifest.json is not in the harness's format. Dress the repo again." });
    writeFileSync(join(d, '.flowbench', 'manifest.json'), '{}');
    expect(scriptFile(d, 'x')).toEqual({ why: '"x" is not a script in .flowbench/manifest.json. Use one of: none.' });
  });

  it('a manifest that cannot be read is said so', () => {
    const d = dir();
    mkdirSync(join(d, '.flowbench', 'manifest.json'));
    expect(scriptFile(d, 'x')).toMatchObject({ why: expect.stringMatching(/^\.flowbench\/manifest\.json could not be read/) as unknown });
  });

  it('runs only files in .flowbench/scripts/, there, locked, and unchanged', () => {
    const d = dir();
    dress(d, { ok: { file: '.flowbench/scripts/ok.sh', body: 'echo ok\n' } });
    const manifest = (file: string) => {
      writeFileSync(join(d, '.flowbench', 'manifest.json'), JSON.stringify({ scripts: [{ name: 's', file }, { name: 'ok', file: '.flowbench/scripts/ok.sh' }] }));
    };
    manifest('bin/s.sh');
    expect(scriptFile(d, 's')).toEqual({ why: 'Script "s" points outside .flowbench/scripts/ (bin/s.sh). Dress the repo again.' });
    manifest('.flowbench/scripts/../../s.sh');
    expect(scriptFile(d, 's')).toMatchObject({ why: expect.stringMatching(/points outside/) as unknown });
    manifest('.flowbench/scripts/s.sh');
    expect(scriptFile(d, 's')).toEqual({ why: 'Script "s" is missing: .flowbench/scripts/s.sh. Dress the repo again.' });
    writeFileSync(join(d, '.flowbench', 'scripts', 's.sh'), 'echo s\n');
    expect(scriptFile(d, 's')).toMatchObject({ why: expect.stringMatching(/is not in \.flowbench\/lock\.json/) as unknown });
    expect(scriptFile(d, 'ok')).toBe(join(d, '.flowbench', 'scripts', 'ok.sh'));
    writeFileSync(join(d, '.flowbench', 'scripts', 'ok.sh'), 'echo changed\n');
    expect(scriptFile(d, 'ok')).toMatchObject({ why: expect.stringMatching(/differs from the dressed harness/) as unknown });
    writeFileSync(join(d, '.flowbench', 'lock.json'), '[]');
    expect(scriptFile(d, 'ok')).toEqual({ why: ".flowbench/lock.json is not in the harness's format. Dress the repo again." });
  });

  it('chooses what runs it by the extension (W19)', () => {
    const tools = { platform: 'linux' as const, bash: '/bin/bash', python: 'py' };
    expect(interpreter('/x/a.sh', tools)).toEqual(['/bin/bash', '/x/a.sh']);
    expect(interpreter('/x/a.bash', tools)).toEqual(['/bin/bash', '/x/a.bash']);
    expect(interpreter('/x/a.mjs', tools)).toEqual([process.execPath, '/x/a.mjs']);
    expect(interpreter('/x/a.cjs', tools)).toEqual([process.execPath, '/x/a.cjs']);
    expect(interpreter('/x/a.js', tools)).toEqual([process.execPath, '/x/a.js']);
    expect(interpreter('/x/a.py', tools)).toEqual(['py', '/x/a.py']);
    expect(interpreter('/x/a', tools)).toEqual(['/x/a']);
    expect(interpreter('/x/a.sh.txt', tools)).toEqual(['/x/a.sh.txt']);
  });

  it('on Windows a script with no known extension cannot run, and says what to do', () => {
    const win = { platform: 'win32' as const, bash: 'b', python: 'py' };
    expect(interpreter('C:/x/a.sh', win)).toEqual(['b', 'C:/x/a.sh']);
    expect(interpreter('C:/x/a', win)).toEqual({ why: 'C:/x/a has no extension this machine can run a script by (.sh, .bash, .js, .mjs, .cjs, .py). Give the script one and dress the repo again.' });
  });

  it('a Python script on a machine with no Python is refused, saying what to install', () => {
    expect(interpreter('/x/a.py', { platform: 'linux', bash: 'b', python: null })).toEqual({ why: 'This script needs Python, and this machine has none: install python3 and start the engine again.' });
  });

  it('finds Python under the first name that runs it, or says there is none', () => {
    expect(findPython(['no-such-python-fb'])).toBeNull();
    // the CI machines (Ubuntu, Windows) and the dev containers have Python; a machine without it fails here, by design
    expect(findPython(['no-such-python-fb', ...PYTHON_NAMES])).toMatch(/^python3?$/);
  });
});

describe('running a command', () => {
  it('gives the exit code and stdout with stderr', async () => {
    const r = await run([BASH, '-c', 'echo out; echo err >&2; exit 3'], tmp(), { signal: never, env });
    expect(r).toEqual({ code: 3, output: 'out\nerr\n', timedOut: false, stopped: false });
  });

  it('keeps only the end of a long output, and says it cut the start (W18)', async () => {
    const r = await run([process.execPath, '-e', `process.stdout.write('a'.repeat(${String(OUTPUT_LIMIT)}) + 'END')`], tmp(), { signal: never, env });
    expect(r.output.endsWith('END')).toBe(true);
    expect(r.output).toMatch(/^\[the start of the output was cut; the last 1048576 characters follow\]\n/);
  });

  it('writes stdout to a file when told, keeping stderr', async () => {
    const d = tmp();
    const r = await run([BASH, '-c', 'echo to-file; echo e >&2'], d, { signal: never, env, toFile: join(d, 'out', 'o.txt') });
    expect(r.output).toBe('e\n');
    expect(readFileSync(join(d, 'out', 'o.txt'), 'utf8')).toBe('to-file\n');
  });

  it('ends a command that runs past its time, with code 124', async () => {
    const r = await run([BASH, '-c', 'sleep 30'], tmp(), { signal: never, env, timeout: 1 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBe(124);
    expect(r.output).toMatch(/Timed out after 1s\./);
  });

  it('ends a command when stopped', async () => {
    const stop = new AbortController();
    const p = run([BASH, '-c', 'sleep 30'], tmp(), { signal: stop.signal, env });
    stop.abort();
    const r = await p;
    expect(r.stopped).toBe(true);
    expect(r.output).toMatch(/\nStopped\.\n$/);
  });

  it('a command finds its input empty and closed', async () => {
    expect((await run([BASH, '-c', 'cat; echo done'], tmp(), { signal: never, env })).output).toBe('done\n');
  });

  it('a command that cannot start is an error, never an exit code', async () => {
    await expect(run(['/no/such/program'], tmp(), { signal: never, env })).rejects.toThrow(/\/no\/such\/program could not start/);
  });
});

describe('a script step', () => {
  it('passes or fails by exit code, with its report, and reaches run files from anywhere', async () => {
    const p = repo();
    dress(p.dir, { rep: { file: '.flowbench/scripts/rep.sh', body: 'echo "$1" > "$2"; echo done; exit "$3"\n' } });
    const ws = new Workspace(p);
    const step = (code: string) => ({ kind: 'script' as const, inst: 'main:s', script: 'rep', args: ['hello', '.work/runs/r1/report.md', code], check: false, report: '.work/runs/r1/report.md', try: 1 });
    expect(await runScript(ws, step('0'), never, { env, tools: TOOLS })).toEqual({ kind: 'script', passed: true, output: 'done\n', report: 'hello\n' });
    expect(await runScript(ws, step('1'), never, { env, tools: TOOLS })).toMatchObject({ kind: 'script', passed: false });
  });

  it('a check runs where the agent worked', async () => {
    const p = repo();
    mkdirSync(join(p.dir, 'sub', 'notes'), { recursive: true });
    writeFileSync(join(p.dir, 'sub', 'notes', 'a.md'), 'a');
    const ws = new Workspace(p);
    expect(await runScript(ws, { kind: 'check', inst: 'main:a', name: 'n', script: 'check-notes', args: ['1'], cwd: join(p.dir, 'sub') }, never, { env, tools: TOOLS })).toEqual({ kind: 'check', passed: true, output: 'ok\n' });
  });

  it('a script the harness does not hold, or that cannot run, is the platform failure', async () => {
    const p = repo();
    const ws = new Workspace(p);
    await expect(runScript(ws, { kind: 'check', inst: 'main:a', name: 'n', script: 'gone', args: [] }, never, { env, tools: TOOLS })).rejects.toThrow(/"gone" is not a script/);
    await expect(runScript(ws, { kind: 'check', inst: 'main:a', name: 'n', script: 'check-notes', args: [] }, never, { env, tools: { ...TOOLS, bash: '/no/bash' } })).rejects.toThrow(/could not start/);
  });

  it('a stopped script is never reported as passed or failed', async () => {
    const p = repo();
    dress(p.dir, { slow: { file: '.flowbench/scripts/slow.sh', body: 'sleep 30\n' } });
    const ws = new Workspace(p);
    const stop = new AbortController();
    const r = runScript(ws, { kind: 'script', inst: 'main:s', script: 'slow', args: [], check: false, try: 1, timeout: 60, stdout: '.work/runs/r1/o.txt' }, stop.signal, { env, tools: TOOLS });
    stop.abort();
    await expect(r).rejects.toThrow('Stopped.');
  });

  // a POSIX machine runs a file as itself; Windows refuses it (proven above, in "which script runs")
  it.skipIf(process.platform === 'win32')('a file with no known extension runs as itself', async () => {
    const p = repo();
    dress(p.dir, { bin: { file: '.flowbench/scripts/bin', body: '#!/bin/sh\necho self\n' } });
    chmodSync(join(p.dir, '.flowbench', 'scripts', 'bin'), 0o755);
    const ws = new Workspace(p);
    expect(await runScript(ws, { kind: 'check', inst: 'main:a', name: 'n', script: 'bin', args: [] }, never, { env, tools: TOOLS })).toEqual({ kind: 'check', passed: true, output: 'self\n' });
  });
});

describe('stopping a bash script through its hand-off script (W18)', () => {
  // the hand-off script runs on every platform, so this proves on Linux what Windows relies on:
  // Windows cannot find the processes a Git Bash script started, so the hand-off script ends them
  const win: MachineTools = { platform: 'win32', bash: BASH, python: null };
  /**
   * How long a sleep that holds the output runs if nothing ends it. It must outlive `testTimeout` on
   * every platform (30 s, or 120 s on Windows; `vitest.config.ts`), so a sleep that survives its kill
   * times the test out instead of ending on its own and letting the test pass.
   */
  const HELD_SLEEP_S = 600;
  /**
   * A bash script, started through the hand-off script, that leaves a `sleep` running and records its pid.
   * With `holdOutput` the sleep (of `HELD_SLEEP_S`) keeps the script's output open, so `run` ends only
   * once the sleep has ended too: that end is the signal it is gone (T8, R8), and a sleep that outlives
   * its kill fails the test by the test's own timeout.
   */
  function leaver(body: string, holdOutput = false): { argv: [string, ...string[]]; env: Record<string, string>; stopByInput: boolean; dir: string; pid: string } {
    const dir = tmp();
    const script = join(dir, 'leave.sh');
    writeFileSync(script, `${holdOutput ? `sleep ${String(HELD_SLEEP_S)} ` : 'sleep 30 >/dev/null '}2>/dev/null </dev/null &\necho $! > pid\n${body}`);
    return { ...exactCommand([BASH, script], [], env, win), dir, pid: join(dir, 'pid') };
  }
  /** Whether bash's process `pid` is running (bash's own pids: Git Bash's are not Windows'). A killed process a container's init never reaps stays a zombie: that is ended. */
  const alive = async (pid: string) => (await run([BASH, '-c', `kill -0 ${pid} 2>/dev/null || exit 1; ! grep -q '^State:[[:space:]]*Z' /proc/${pid}/status 2>/dev/null`], tmp(), { signal: never, env })).code === 0;

  it('a stop at once (as the engine may, while the script is still starting) ends the script and all it started', async () => {
    const c = leaver('wait\n', true);
    const stop = new AbortController();
    const p = run(c.argv, c.dir, { signal: stop.signal, env: c.env, stopByInput: true });
    stop.abort();
    const r = await p;
    expect(r).toMatchObject({ stopped: true, output: '\nStopped.\n' });
    const pid = unlessMissing(c.pid);
    if (pid !== undefined) expect(await alive(pid)).toBe(false);
  });

  it('a script past its time is ended with all it started, and says so without the shell\'s job notice', async () => {
    const c = leaver('wait\n', true);
    const r = await run(c.argv, c.dir, { signal: never, env: c.env, stopByInput: true, timeout: 1 });
    expect(r).toMatchObject({ timedOut: true, code: 124, output: '\nTimed out after 1s.\n' });
    expect(await alive(readFileSync(c.pid, 'utf8').trim())).toBe(false);
  });

  it('a script that ends on its own gives its exit code, and what it left running is left, as on POSIX', async () => {
    const c = leaver('echo bye\nexit 3\n');
    const r = await run(c.argv, c.dir, { signal: never, env: c.env, stopByInput: true });
    expect(r).toEqual({ code: 3, output: 'bye\n', timedOut: false, stopped: false });
    const pid = readFileSync(c.pid, 'utf8').trim();
    expect(await alive(pid)).toBe(true);
    await run([BASH, '-c', `kill ${pid}`], tmp(), { signal: never, env });
  });

  it('a command that does not end when its input closes is ended from outside after the grace time', async () => {
    const waits: number[] = [];
    const ctl: ProcessControl = {
      ...machineControl,
      later: (ms, f) => {
        waits.push(ms);
        f();
      },
    };
    const stop = new AbortController();
    const p = run([BASH, '-c', 'sleep 30'], tmp(), { signal: stop.signal, env, stopByInput: true, control: ctl });
    stop.abort();
    expect(await p).toMatchObject({ stopped: true });
    // the backstop's wait, then (on POSIX) the outside end's own wait before SIGKILL
    expect(waits[0]).toBe(KILL_GRACE_MS);
  });

  it('a command that ended by the grace time is not ended again', async () => {
    const asked: string[] = [];
    let backstop: (() => void) | undefined;
    const ctl: ProcessControl = {
      ...machineControl,
      signalGroup: (pid, s) => asked.push(`${s} ${String(pid)}`),
      taskkill: (pid) => asked.push(`taskkill ${String(pid)}`),
      later: (_ms, f) => {
        backstop = f;
      },
    };
    const c = leaver('wait\n');
    const stop = new AbortController();
    const p = run(c.argv, c.dir, { signal: stop.signal, env: c.env, stopByInput: true, control: ctl });
    stop.abort();
    expect(await p).toMatchObject({ stopped: true });
    expect(backstop).toBeDefined();
    backstop?.();
    expect(asked).toEqual([]);
  });

  it('an input the command already let go of is not a failure; any other failure of it is', () => {
    const errors: Error[] = [];
    const coded = (code: string) => Object.assign(new Error(code), { code });
    inputFailed(coded('EPIPE'), (e) => errors.push(e));
    inputFailed(coded('EOF'), (e) => errors.push(e));
    inputFailed(new Error('no code'), (e) => errors.push(e));
    inputFailed(coded('EACCES'), (e) => errors.push(e));
    expect(errors.map((e) => e.message)).toEqual(['no code', 'EACCES']);
  });
});

/** A file's text, trimmed; undefined when it was never written. */
function unlessMissing(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
}
