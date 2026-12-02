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
import type { Workspace } from './workspace.js';

/** The most of a script's output kept for the run (its end): 1 MiB of text. */
export const OUTPUT_LIMIT = 1 << 20;
/** How long a stopped script has to end before it is killed (W18). */
export const KILL_GRACE_MS = 2_000;
/** The exit code a script that ran past its time limit is given, as `timeout(1)` does (W15). */
export const TIMED_OUT_CODE = 124;
/** The exit code a script ended by a signal it did not send itself is given (W15). */
export const SIGNALLED_CODE = 1;

/** The variables a script gets from the machine (W17); the rest it gets only when the run's project sets them. */
export const PASSED_ENV = ['PATH', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'WINDIR', 'TERM'] as const;

/** The environment a script runs with: the passed variables of `machine`, then the project's own. */
export function scriptEnv(machine: NodeJS.ProcessEnv, project: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASSED_ENV) {
    const v = machine[k];
    if (v !== undefined) env[k] = v;
  }
  return { ...env, ...project };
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

/** What runs a script, by its extension (W19); a file with no known extension runs as itself. */
export function interpreter(abs: string, tools: MachineTools): [string, ...string[]] | { why: string } {
  if (/\.(sh|bash)$/.test(abs)) return [tools.bash, abs];
  if (/\.(mjs|cjs|js)$/.test(abs)) return [process.execPath, abs];
  if (/\.py$/.test(abs)) return tools.python === null ? { why: 'This script needs Python, and this machine has none: install python3 and start the engine again.' } : [tools.python, abs];
  return [abs];
}

/** How the workers end a process and what it started. The machine's own, or a test's stand-in. */
export interface ProcessControl {
  platform: NodeJS.Platform;
  /** Send a signal to the process group led by `pid` (POSIX). */
  signalGroup(pid: number, signal: NodeJS.Signals): void;
  /** Call `f` once after `ms`, without keeping the engine alive for it. */
  later(ms: number, f: () => void): void;
  /** End the process tree of `pid` (Windows); a failure goes to `onError`. */
  taskkill(pid: number, onError: (e: Error) => void): void;
}

export const machineControl: ProcessControl = {
  platform: process.platform,
  signalGroup: (pid, signal) => {
    process.kill(-pid, signal);
  },
  later: (ms, f) => {
    setTimeout(f, ms).unref();
  },
  taskkill: (pid, onError) => {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', onError);
  },
};

/** A process that is already gone is the one failure of a kill that is not a failure. */
const gone = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'ESRCH';

/**
 * End a process and what it started: on POSIX its group is asked (SIGTERM), then killed (SIGKILL)
 * after KILL_GRACE_MS; on Windows its tree is ended at once. A process that never started (no pid)
 * has nothing to end. Any failure but "already gone" goes to `onError`.
 */
export function killTree(pid: number | undefined, onError: (e: Error) => void, ctl: ProcessControl = machineControl): void {
  if (pid === undefined) return;
  if (ctl.platform === 'win32') {
    ctl.taskkill(pid, onError);
    return;
  }
  const signal = (s: NodeJS.Signals) => {
    try {
      ctl.signalGroup(pid, s);
    } catch (e) {
      if (!gone(e)) onError(asError(e));
    }
  };
  signal('SIGTERM');
  ctl.later(KILL_GRACE_MS, () => {
    signal('SIGKILL');
  });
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
}

/** Run a command in `cwd`: its exit code and output (only stderr when stdout goes to `toFile`). */
export function run(argv: readonly [string, ...string[]], cwd: string, o: RunOptions): Promise<Ran> {
  const ctl = o.control ?? machineControl;
  return new Promise((done, fail) => {
    const [cmd, ...args] = argv;
    const p = spawn(cmd, args, { cwd, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...o.env } });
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
            killTree(p.pid, onKillError, ctl);
          }, o.timeout * 1000)
        : undefined;
    const stop = () => {
      killTree(p.pid, onKillError, ctl);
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
      const finish = () => {
        if (failed !== undefined) fail(failed);
        else done({ code: timedOut ? TIMED_OUT_CODE : code, output: out.value(), timedOut });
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
  const args = e.args.map((a) => ws.atRunFiles(a));
  const r = await run([...argv, ...args], cwd, { signal, env: o.env, ...(e.kind === 'script' && e.timeout !== undefined ? { timeout: e.timeout } : {}), ...(e.kind === 'script' && e.stdout !== undefined ? { toFile: ws.where(e.stdout) } : {}) });
  if (signal.aborted) throw new Error('Stopped.');
  if (e.kind === 'check') return { kind: 'check', passed: r.code === 0, output: r.output };
  const report = e.report !== undefined ? ws.read(e.report) : undefined;
  return { kind: 'script', passed: r.code === 0, output: r.output, ...(report !== undefined ? { report } : {}) };
}
