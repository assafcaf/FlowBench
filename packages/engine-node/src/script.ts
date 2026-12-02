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
import type { Workspace } from './workspace.js';

/** The most of a script's output kept for the run (its end): 1 MiB of text. */
export const OUTPUT_LIMIT = 1 << 20;
/** How long a stopped script has to end before it is killed. */
export const KILL_GRACE_MS = 2_000;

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
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return undefined;
    return { why: `${name} could not be read: ${e instanceof Error ? e.message : String(e)}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { why: `${name} is not valid JSON (${e instanceof Error ? e.message : String(e)}). Dress the repo again.` };
  }
  const r = schema.safeParse(raw);
  return r.success ? r.data : { why: `${name} is not in the harness's format. Dress the repo again.` };
}

const isWhy = (x: unknown): x is { why: string } => typeof x === 'object' && x !== null && 'why' in x;

/** The file of script `name`, checked against the dressed harness; a `why` says why it cannot run. */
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

/**
 * What runs a script, by its extension (assumption W19); a file with no known extension runs as
 * itself. `bash` is the machine's bash, found by whoever starts the engine (on Windows, Git Bash).
 */
export function interpreter(abs: string, bash: string): [string, ...string[]] | { why: string } {
  if (/\.(sh|bash)$/.test(abs)) return [bash, abs];
  if (/\.(mjs|cjs|js)$/.test(abs)) return [process.execPath, abs];
  if (/\.py$/.test(abs)) {
    for (const c of ['python3', 'python']) if (spawnSync(c, ['-c', 'import sys'], { windowsHide: true }).status === 0) return [c, abs];
    return { why: 'This script needs Python: install python3 and run it again.' };
  }
  return [abs];
}

/** A process that is already gone is the one failure of a kill that is not a failure. */
const gone = (e: unknown) => e instanceof Error && 'code' in e && e.code === 'ESRCH';

/** End a process and what it started: asked first, then killed after the grace time. */
function killTree(pid: number | undefined, onError: (e: unknown) => void): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', onError);
    return;
  }
  const signal = (s: NodeJS.Signals) => {
    try {
      process.kill(-pid, s);
    } catch (e) {
      if (!gone(e)) onError(e);
    }
  };
  signal('SIGTERM');
  setTimeout(() => {
    signal('SIGKILL');
  }, KILL_GRACE_MS).unref();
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

/** Run a command in `cwd`: its exit code and output (only stderr when stdout goes to `toFile`). */
export function run(argv: readonly [string, ...string[]], cwd: string, o: { timeout?: number; toFile?: string; signal: AbortSignal; env: Readonly<Record<string, string>> }): Promise<Ran> {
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
    let failed: unknown;
    const onKillError = (e: unknown) => {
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
            killTree(p.pid, onKillError);
          }, o.timeout * 1000)
        : undefined;
    const stop = () => {
      killTree(p.pid, onKillError);
    };
    o.signal.addEventListener('abort', stop);
    let ended = false;
    const end = (code: number) => {
      if (ended) return;
      ended = true;
      if (timer) clearTimeout(timer);
      o.signal.removeEventListener('abort', stop);
      if (timedOut) out.add(`\nTimed out after ${String(o.timeout)}s.\n`);
      const finish = () => {
        if (failed !== undefined) fail(failed instanceof Error ? failed : new Error('The command failed with a value that is not an Error.'));
        else done({ code: timedOut ? 124 : code, output: out.value(), timedOut });
      };
      if (file) file.end(finish);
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
      if (code === null) out.add(`\nEnded by ${signal ?? 'a signal'}.\n`);
      end(code ?? 1);
    });
  });
}

/** A script step or an output check. A script that cannot start is the platform's failure (thrown), never the step's. */
export async function runScript(ws: Workspace, e: Extract<EffectInput, { kind: 'script' | 'check' }>, signal: AbortSignal, o: { env: Readonly<Record<string, string>>; bash: string }): Promise<EffectResult> {
  const abs = scriptFile(ws.place.checkout, e.script);
  if (typeof abs !== 'string') throw new Error(abs.why);
  const argv = interpreter(abs, o.bash);
  if (!Array.isArray(argv)) throw new Error(argv.why);
  const cwd = e.kind === 'check' && e.cwd !== undefined ? e.cwd : ws.place.checkout;
  const args = e.args.map((a) => ws.atRunFiles(a));
  const r = await run([...argv, ...args], cwd, { signal, env: o.env, ...(e.kind === 'script' && e.timeout !== undefined ? { timeout: e.timeout } : {}), ...(e.kind === 'script' && e.stdout !== undefined ? { toFile: ws.where(e.stdout) } : {}) });
  if (signal.aborted) throw new Error('Stopped.');
  if (e.kind === 'check') return { kind: 'check', passed: r.code === 0, output: r.output };
  const report = e.report !== undefined ? ws.read(e.report) : undefined;
  return { kind: 'script', passed: r.code === 0, output: r.output, ...(report !== undefined ? { report } : {}) };
}
