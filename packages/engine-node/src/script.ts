/**
 * The script worker: runs one of the harness's own scripts (named in `.flowbench/manifest.json`,
 * unchanged from the dressed harness per `.flowbench/lock.json`), with its own time limit; Stop
 * ends it and everything it started.
 *
 * A script gets a stated environment (assumption W17), never the engine's own: the engine may hold
 * credentials no workflow should see. What it prints is kept up to a bound (W18), the end of it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { EffectInput, EffectResult } from '@flowbench/contracts';
import { z } from 'zod';
import { asError, unlessAbsent } from './fail.js';
import { KILL_GRACE_MS, killTree, machineControl, type ProcessControl } from './process.js';
import type { Workspace } from './workspace.js';

/** The most of a script's output kept for the run (its end): 1 MiB of text. */
export const OUTPUT_LIMIT = 1 << 20;
/** The exit code a script that ran past its time limit is given, as `timeout(1)` does (W15). */
export const TIMED_OUT_CODE = 124;
/** The exit code a script ended by a signal it did not send itself is given (W15). */
export const SIGNALLED_CODE = 1;

/** The variables a script gets from the machine (W17); the rest it gets only when the run's project sets them. */
export const PASSED_ENV = ['PATH', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'WINDIR', 'TERM'] as const;

/** The bash script that hands a script its arguments through the environment (see exactCommand). */
export const EXACT_ARGS_SH = join(import.meta.dirname, 'exact-args.sh');

/**
 * The command and environment with which a script gets its arguments exactly as given (W17).
 *
 * On Windows, Git Bash's runtime (MSYS) re-parses the command line a Windows process gives it with
 * its own rules: it expands globs and braces, and reads quotes and apostrophes its own way, so
 * `{run}`, `"q"` or `it's` would not reach the script as given. There a bash script is started
 * through EXACT_ARGS_SH with its arguments in the environment (FLOWBENCH_ARG_1.., FLOWBENCH_ARGC),
 * which reaches bash untouched, and `MSYS=noglob` keeps the script's own path from being globbed.
 * A project's own MSYS settings are kept. EXACT_ARGS_SH also ends the script's processes when the
 * engine closes its input (`stopByInput`, W18), since `taskkill /T` cannot find them. Everywhere
 * else, and for any other interpreter, the command line is exact already and the process tree is
 * ended from outside.
 */
export function exactCommand(command: readonly [string, ...string[]], args: readonly string[], env: Readonly<Record<string, string>>, tools: MachineTools): { argv: [string, ...string[]]; env: Record<string, string>; stopByInput: boolean } {
  if (tools.platform !== 'win32' || command[0] !== tools.bash) return { argv: [...command, ...args], env: { ...env }, stopByInput: false };
  const msys = env['MSYS'];
  const passed: Record<string, string> = { FLOWBENCH_ARGC: String(args.length) };
  for (const [i, a] of args.entries()) passed[`FLOWBENCH_ARG_${String(i + 1)}`] = `x${a}`; // the x keeps an empty argument from being an empty variable
  return { argv: [tools.bash, EXACT_ARGS_SH, ...command.slice(1)], env: { ...env, ...passed, MSYS: msys === undefined || msys === '' ? 'noglob' : `${msys} noglob` }, stopByInput: true };
}

/** The engine's own variables: its configuration and plumbing (QA P15-5). */
export const ENGINE_ENV_PREFIX = 'FLOWBENCH_';

type EnvLayer = Readonly<Record<string, string | undefined>>;

/**
 * The adapter names a harness's declared agent command may pass to the agent it starts: the agent's
 * name, which the compiled Codex hooks read to run only for their agent. The one exception to "no
 * engine variable", allowed only from that declaration, never inherited. Pi has its identity by
 * construction (its launcher in the harness, QA P15-5 part 2); Codex follows once it is proven how
 * its hooks load in an engine run (WEB19).
 */
export const ADAPTER_ENV: ReadonlySet<string> = new Set(['FLOWBENCH_AGENT']);

/**
 * The one way the environment of a process the workflow defines is made (QA P15-5): an agent, a
 * script, a check, a test command. The layers in order, later ones winning, with no engine variable
 * (`FLOWBENCH_*`, any case) left in it, whatever layer named one: the platform's plumbing never
 * reaches the workflow's processes, so a repository whose own code reads such a name behaves the
 * same inside a run as outside. The platform's own helpers find their run by where they sit.
 * `declared` is an agent command's own `env` as configured, applied last: from it, and only from it,
 * the `ADAPTER_ENV` names are kept.
 */
export function workflowEnv(layers: ReadonlyArray<EnvLayer>, o: { declared?: EnvLayer } = {}): Record<string, string> {
  const env: Record<string, string> = {};
  const put = (l: EnvLayer, keep: (k: string) => boolean): void => {
    for (const [k, v] of Object.entries(l)) if (v !== undefined && (!k.toUpperCase().startsWith(ENGINE_ENV_PREFIX) || keep(k))) env[k] = v;
  };
  for (const l of layers) put(l, () => false);
  if (o.declared !== undefined) put(o.declared, (k) => ADAPTER_ENV.has(k));
  return env;
}

/** The environment a script runs with: the passed variables of `machine`, then the project's own. */
export function scriptEnv(machine: NodeJS.ProcessEnv, project: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASSED_ENV) {
    const v = machine[k];
    if (v !== undefined) env[k] = v;
  }
  // ADR-0048 amendment 3: git never asks for a credential in a run
  return { ...workflowEnv([env, project]), GIT_TERMINAL_PROMPT: '0' };
}

const Manifest = z.object({ scripts: z.array(z.object({ name: z.string(), file: z.string() })).default([]) });
const Lock = z.object({ files: z.array(z.object({ path: z.string(), sha256: z.string() })).default([]) });

/** A harness file as JSON, proven; undefined when it is not there. Unreadable or malformed is an answer that says so. */
function harnessJson<S extends z.ZodType>(path: string, schema: S, name: string): z.infer<S> | undefined | { why: string } {
  let text: string | undefined;
  try {
    text = unlessAbsent(() => readFileSync(path, 'utf8'));
  } catch (e) {
    return { why: `${name} could not be read: ${asError(e).message}` };
  }
  if (text === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { why: `${name} is not valid JSON (${asError(e).message}). Dress the repo again.` };
  }
  const r = schema.safeParse(raw);
  return r.success ? r.data : { why: `${name} is not in the harness's format. Dress the repo again.` };
}

const isWhy = (x: unknown): x is { why: string } => typeof x === 'object' && x !== null && 'why' in x;

/** The file of script `name`, checked against the dressed harness (W10); a `why` says why it cannot run. */
export function scriptFile(checkout: string, name: string): string | { why: string } {
  const m = harnessJson(join(checkout, '.flowbench', 'manifest.json'), Manifest, '.flowbench/manifest.json');
  if (m === undefined) return { why: 'This repo has no .flowbench/manifest.json: dress it with the workflow first.' };
  if (isWhy(m)) return m;
  const file = m.scripts.find((s) => s.name === name)?.file;
  if (file === undefined) return { why: `"${name}" is not a script in .flowbench/manifest.json. Use one of: ${m.scripts.map((s) => s.name).join(', ') || 'none'}.` };
  if (!file.startsWith('.flowbench/scripts/') || file.split('/').includes('..')) return { why: `Script "${name}" points outside .flowbench/scripts/ (${file}). Dress the repo again.` };
  const abs = join(checkout, file);
  if (!existsSync(abs)) return { why: `Script "${name}" is missing: ${file}. Dress the repo again.` };
  const lock = harnessJson(join(checkout, '.flowbench', 'lock.json'), Lock, '.flowbench/lock.json');
  if (isWhy(lock)) return lock;
  const want = lock?.files.find((f) => f.path === file)?.sha256;
  if (want === undefined) return { why: `Script "${name}" (${file}) is not in .flowbench/lock.json, so it is not part of the dressed harness. Dress the repo again.` };
  const got = createHash('sha256').update(readFileSync(abs)).digest('hex');
  if (got !== want) return { why: `Script "${name}" (${file}) differs from the dressed harness, so it will not run. Undo the edit (git checkout -- ${file}) or dress the repo again.` };
  return abs;
}

/** The programs on this machine that run scripts, found once by whoever starts the engine. */
export interface MachineTools {
  /** The machine's platform: what can run as a program depends on it. */
  platform: NodeJS.Platform;
  /** The bash that runs `.sh` scripts: `bash` on PATH, or on Windows Git Bash (never WSL's). */
  bash: string;
  /** The Python that runs `.py` scripts, or null when the machine has none (a `.py` script then cannot run). */
  python: string | null;
}

/** The names a Python is looked for under, in order (W19). */
export const PYTHON_NAMES = ['python3', 'python'] as const;

/**
 * The first of `names` that runs Python, or null. A name is a Python when `-c "import sys"` exits 0:
 * on Windows, `python3` can be a store stub that only prints where to get Python.
 */
export function findPython(names: readonly string[] = PYTHON_NAMES): string | null {
  return names.find((c) => spawnSync(c, ['-c', 'import sys'], { windowsHide: true }).status === 0) ?? null;
}

/** What runs a script, by its extension (W19); a file with no known extension runs as itself, except on Windows, where it cannot. */
export function interpreter(abs: string, tools: MachineTools): [string, ...string[]] | { why: string } {
  if (/\.(sh|bash)$/.test(abs)) return [tools.bash, abs];
  if (/\.(mjs|cjs|js)$/.test(abs)) return [process.execPath, abs];
  if (/\.py$/.test(abs)) return tools.python === null ? { why: 'This script needs Python, and this machine has none: install python3 and start the engine again.' } : [tools.python, abs];
  // Windows runs only programs (.exe and the like) as themselves: a script there needs an extension above
  if (tools.platform === 'win32') return { why: `${abs} has no extension this machine can run a script by (.sh, .bash, .js, .mjs, .cjs, .py). Give the script one and dress the repo again.` };
  return [abs];
}

/** A process's end as an exit code, and a note for its output when a signal ended it (W15). */
export function endOf(code: number | null, signal: NodeJS.Signals | null): { code: number; note: string } {
  if (code !== null) return { code, note: '' };
  return { code: SIGNALLED_CODE, note: `\nEnded by ${signal ?? 'a signal Node did not name'}.\n` };
}

export interface Ran {
  code: number;
  output: string;
  timedOut: boolean;
  /** It was stopped (the signal was aborted) before it ended on its own. */
  stopped: boolean;
}

/** Keeps the end of a stream of text, at most `limit` characters, and says when it dropped the start. */
class Tail {
  private text = '';
  private dropped = false;
  constructor(private readonly limit: number) {}
  add(s: string): void {
    this.text += s;
    if (this.text.length > this.limit) {
      this.text = this.text.slice(this.text.length - this.limit);
      this.dropped = true;
    }
  }
  value(): string {
    return this.dropped ? `[the start of the output was cut; the last ${String(this.limit)} characters follow]\n${this.text}` : this.text;
  }
}

export interface RunOptions {
  /** Seconds the command may run; past it, it is ended and gets TIMED_OUT_CODE. */
  timeout?: number;
  /** Where its stdout goes; then its output is only its stderr. */
  toFile?: string;
  signal: AbortSignal;
  env: Readonly<Record<string, string>>;
  /** How it is ended when stopped or timed out: the machine's, unless a test stands in for it. */
  control?: ProcessControl;
  /**
   * The command ends itself and what it started when its input closes (EXACT_ARGS_SH, W18): then
   * stopping it closes its input, and only if it is still running KILL_GRACE_MS later is its tree
   * ended from outside.
   */
  stopByInput?: boolean;
}

/**
 * A failure of a command's input. Closing an input the command already let go of (EPIPE; EOF on
 * Windows) means it has ended, which is what closing it asks for; any other failure is the platform's.
 */
export function inputFailed(e: Error, fail: (e: Error) => void): void {
  if ('code' in e && (e.code === 'EPIPE' || e.code === 'EOF')) return;
  fail(e);
}

/** Run a command in `cwd`: its exit code and output (only stderr when stdout goes to `toFile`). */
export function run(argv: readonly [string, ...string[]], cwd: string, o: RunOptions): Promise<Ran> {
  const ctl = o.control ?? machineControl;
  return new Promise((done, fail) => {
    const [cmd, ...args] = argv;
    // input is a pipe so that closing it can stop a command that ends itself that way; any other
    // command finds it closed at once, as it would find an empty input
    const p = spawn(cmd, args, { cwd, detached: process.platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...o.env } });
    if (o.stopByInput !== true) p.stdin.end();
    const out = new Tail(OUTPUT_LIMIT);
    let file: ReturnType<typeof createWriteStream> | undefined;
    if (o.toFile !== undefined) {
      mkdirSync(dirname(o.toFile), { recursive: true });
      file = createWriteStream(o.toFile);
    }
    let timedOut = false;
    // the first failure of the platform (cannot start, cannot write the output file, cannot kill) wins
    let failed: Error | undefined;
    const onKillError = (e: Error) => {
      failed ??= e;
    };
    let exited = false;
    p.on('exit', () => {
      exited = true;
    });
    p.stdin.on('error', (e) => {
      inputFailed(e, onKillError);
    });
    // end the command and what it started: by closing its input when it ends itself that way, with
    // the outside end as the backstop; else from outside at once
    const halt = () => {
      if (o.stopByInput !== true) {
        killTree(p.pid, onKillError, ctl);
        return;
      }
      p.stdin.end();
      ctl.later(KILL_GRACE_MS, () => {
        if (!exited) killTree(p.pid, onKillError, ctl);
      });
    };
    p.stdout.on('data', (d: Buffer) => {
      if (file) file.write(d);
      else out.add(d.toString());
    });
    p.stderr.on('data', (d: Buffer) => {
      out.add(d.toString());
    });
    const timer =
      o.timeout !== undefined
        ? setTimeout(() => {
            timedOut = true;
            halt();
          }, o.timeout * 1000)
        : undefined;
    // a stopped command is said to be stopped in its output on every platform (Windows ends it with a code, not a signal)
    let stopped = false;
    const stop = () => {
      stopped = true;
      halt();
    };
    o.signal.addEventListener('abort', stop);
    // a signal that was already stopped fires no event: end the command now
    if (o.signal.aborted) stop();
    let ended = false;
    const end = (code: number) => {
      if (ended) return;
      ended = true;
      if (timer) clearTimeout(timer);
      o.signal.removeEventListener('abort', stop);
      if (timedOut) out.add(`\nTimed out after ${String(o.timeout)}s.\n`);
      if (stopped) out.add('\nStopped.\n');
      const finish = () => {
        if (failed !== undefined) fail(failed);
        else done({ code: timedOut ? TIMED_OUT_CODE : code, output: out.value(), timedOut, stopped });
      };
      // the file may fail after the command ends (it opens asynchronously): its end says how it went
      if (file)
        file.end((e?: Error | null) => {
          if (e) failed ??= e;
          finish();
        });
      else finish();
    };
    file?.on('error', (e) => {
      failed ??= e;
    });
    // a command that cannot start is the platform's failure, never the step's
    p.on('error', (e) => {
      failed ??= new Error(`${cmd} could not start: ${e.message}`);
      end(127);
    });
    p.on('close', (code, signal) => {
      const e = endOf(code, signal);
      out.add(e.note);
      end(e.code);
    });
  });
}

/** A script step or an output check. A script that cannot start is the platform's failure (thrown), never the step's (W11). */
export async function runScript(ws: Workspace, e: Extract<EffectInput, { kind: 'script' | 'check' }>, signal: AbortSignal, o: { env: Readonly<Record<string, string>>; tools: MachineTools }): Promise<EffectResult> {
  const abs = scriptFile(ws.place.checkout, e.script);
  if (typeof abs !== 'string') throw new Error(abs.why);
  const argv = interpreter(abs, o.tools);
  if (!Array.isArray(argv)) throw new Error(argv.why);
  const cwd = e.kind === 'check' && e.cwd !== undefined ? e.cwd : ws.place.checkout;
  // the arguments exactly as the plan gives them: a run path the workflow writes as
  // `.work/runs/<run>/…` names the run's file from where the script works (ADR-0035)
  const exact = exactCommand(argv, e.args, workflowEnv([o.env]), o.tools);
  const r = await run(exact.argv, cwd, { signal, env: exact.env, stopByInput: exact.stopByInput, ...(e.kind === 'script' && e.timeout !== undefined ? { timeout: e.timeout } : {}), ...(e.kind === 'script' && e.stdout !== undefined ? { toFile: ws.where(e.stdout) } : {}) });
  if (signal.aborted) throw new Error('Stopped.');
  if (e.kind === 'check') return { kind: 'check', passed: r.code === 0, output: r.output };
  const report = e.report !== undefined ? ws.read(e.report) : undefined;
  return { kind: 'script', passed: r.code === 0, output: r.output, ...(report !== undefined ? { report } : {}) };
}
