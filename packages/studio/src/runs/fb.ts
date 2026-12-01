/**
 * The run kit as the server sees it: an injectable `fb.sh` runner, and readers for what a run
 * keeps on disk (`fb.sh state`, log.md, waits/*.wait). Parsers are pure; `readDisk` is the only
 * part that touches the run folder.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fbBash } from '@flowbench/kit/node';
import { installEngine } from './engine.js';
import type { StepStatus, WaitFile } from './types.js';

export interface FbResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** How long one fb.sh call may take, and what stops it early. */
export interface FbOptions {
  /** Milliseconds before the call is stopped; 0 = no limit. Default FB_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Stops the call (and everything it started) when aborted. */
  signal?: AbortSignal;
}

/** Runs fb.sh `<args>` for the dressed checkout `folder` (cwd); stdin is written when given. */
export type Fb = (folder: string, args: string[], stdin?: string, opts?: FbOptions) => Promise<FbResult>;

/** The limit for fb.sh's own bookkeeping calls. A script or check step sets its own (drive.ts scriptLimitMs). */
export const FB_TIMEOUT_MS = 60_000;

/**
 * Stop a process and everything it started. Windows: taskkill /T walks the process tree (Git
 * Bash's children are real Windows processes). Elsewhere: SIGTERM, which fb.sh traps to stop the
 * script it runs (a script runs in its own process group), then SIGKILL if it is still there.
 */
export function stopTree(p: ChildProcess): void {
  if (p.exitCode !== null || p.signalCode !== null || p.pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => p.kill());
    return;
  }
  p.kill('SIGTERM');
  const hard = setTimeout(() => p.kill('SIGKILL'), 5_000);
  hard.unref();
  p.once('close', () => clearTimeout(hard));
}

/**
 * The real runner: the app's own engine (engine.ts), never the copy dressed into the repo, run on
 * the checkout's harness (FLOWBENCH_HARNESS); bash is Git Bash on Windows, never WSL's.
 */
export const shellFb: Fb = (folder, args, stdin, opts = {}) =>
  new Promise((resolve) => {
    let bash: string;
    let engine: string;
    try {
      bash = fbBash();
      engine = installEngine(folder);
    } catch (e) {
      resolve({ code: 127, stdout: '', stderr: `fb.sh: ${(e as Error).message}\n` });
      return;
    }
    // Git for Windows' bash expands braces and globs in the arguments a Windows process passes it
    // ("copies/{n}/r.md" arrives as "copies/n/r.md"); noglob hands them over as written.
    const msys = process.platform === 'win32' ? { MSYS: [process.env.MSYS, 'noglob'].filter(Boolean).join(' ') } : {};
    const env = { ...process.env, ...msys, FLOWBENCH_HARNESS: join(folder, '.flowbench') };
    const p = spawn(bash, [engine, ...args], { cwd: folder, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const limit = opts.timeoutMs ?? FB_TIMEOUT_MS;
    const timer = limit > 0 ? setTimeout(() => stopTree(p), limit) : undefined;
    const onAbort = () => stopTree(p);
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    p.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
    p.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
    p.on('error', (e) => {
      done();
      resolve({ code: 127, stdout, stderr: `${stderr}${e.message}` });
    });
    p.on('close', (code) => {
      done();
      resolve({ code: code ?? 1, stdout, stderr });
    });
    p.stdin.end(stdin ?? '');
  });

/** What `fb.sh state <run>` prints, parsed. */
export interface FbState {
  steps: Record<string, StepStatus>;
  gates: Record<string, { decision: string; comment?: string }>;
  loops: Record<string, number>;
  retries: Array<{ loop: string; k: number; max: number }>;
  halted?: { key: string; reason?: string };
  waits: Array<{ key: string; kind: 'gate' | 'halt'; question: string }>;
  branch?: string;
}

/** The WAIT line of `fb.sh state` (contract v5). */
export const WAIT_LINE = /^WAIT (\S+) (gate|halt) "(.*)"$/;
const STATUSES = new Set(['start', 'done', 'failed', 'rejected', 'blocked', 'skip']);

export function parseState(text: string): FbState {
  const s: FbState = { steps: {}, gates: {}, loops: {}, retries: [], waits: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^STEP (\S+) (\S+)$/)) && STATUSES.has(m[2]!)) s.steps[m[1]!] = m[2] as StepStatus;
    else if ((m = line.match(/^GATE (\S+) (\S+)(?: "(.*)")?$/))) s.gates[m[1]!] = { decision: m[2]!, ...(m[3] ? { comment: m[3] } : {}) };
    else if ((m = line.match(/^LOOP (\S+) (\d+)$/))) s.loops[m[1]!] = Number(m[2]);
    else if ((m = line.match(/^RETRY (\S+) (\d+)\/(\d+)$/))) s.retries.push({ loop: m[1]!, k: Number(m[2]), max: Number(m[3]) });
    else if ((m = line.match(/^HALTED (\S+)(?: (.*))?$/))) s.halted = { key: m[1]!, ...(m[2] ? { reason: m[2] } : {}) };
    else if ((m = line.match(WAIT_LINE))) s.waits.push({ key: m[1]!, kind: m[2] as 'gate' | 'halt', question: m[3]! });
    else if ((m = line.match(/^BRANCH (\S+)$/))) s.branch = m[1]!;
  }
  return s;
}

/** log.md: `- <ISO> <text>` lines. */
export interface LogInfo {
  events: Array<{ at: string; text: string }>;
  startedAt?: string;
  finished?: { at: string; result: string };
  abandoned?: { at: string; reason?: string };
}

export function parseLog(text: string): LogInfo {
  const info: LogInfo = { events: [] };
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^- (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) (.*)$/);
    if (!m) continue;
    const at = m[1]!;
    const t = m[2]!.trimEnd();
    info.events.push({ at, text: t });
    if (/^run started\b/.test(t)) info.startedAt ??= at;
    let f: RegExpMatchArray | null;
    if ((f = t.match(/^Run finished: (.*)$/))) info.finished = { at, result: f[1]!.trim() };
    if ((f = t.match(/^ABANDONED(?:: (.*))?$/))) info.abandoned = { at, ...(f[1] ? { reason: f[1] } : {}) };
  }
  return info;
}

/** The last start of `key` and the last end line for it after that start (or the last end, with no start). */
export function timingOf(log: LogInfo, key: string): { startedAt?: string; endedAt?: string } {
  let startedAt: string | undefined;
  let endedAt: string | undefined;
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = new RegExp(`^STEP ${esc} start(?::|$)`);
  const end = new RegExp(`^(?:STEP ${esc} (?:done|failed|rejected|blocked|skip)|GATE ${esc} \\S+|HALTED ${esc})(?::|$| )`);
  for (const e of log.events) {
    if (start.test(e.text)) {
      startedAt = e.at;
      endedAt = undefined;
    } else if (end.test(e.text)) endedAt = e.at; // a gate may end with no start line
  }
  return { ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}) };
}

const list = (v: string | undefined): string[] => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** One `waits/<key>.wait` file (key=value lines). */
export function parseWait(key: string, text: string): WaitFile | null {
  const kv: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const i = raw.indexOf('=');
    if (i > 0) kv[raw.slice(0, i).trim()] = raw.slice(i + 1).trim();
  }
  if (kv.kind !== 'gate' && kv.kind !== 'halt') return null;
  return { key, kind: kv.kind, question: kv.question ?? '', answers: list(kv.answers), comment: list(kv.comment), show: list(kv.show), ask: kv.ask ?? '', since: kv.since ?? '' };
}

/** Files of the run folder that are fb.sh's own bookkeeping, not the run's work. */
const INTERNAL = new Set(['steps', 'loops', 'gates', 'waits', 'seq', 'checks', 'run.env']);
const MAX_FILES = 500;

export interface RunDisk {
  log: LogInfo;
  waits: WaitFile[];
  abandoned?: { at: string; reason?: string };
  /** Loop key → the step key it goes back to (`loops/<loop>.target`). */
  targets: Record<string, string>;
  files: Array<{ path: string; size: number; mtime: string }>;
}

export const runDirOf = (folder: string, runId: string): string => join(folder, '.work', 'runs', runId);

const read = (p: string): string => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

/** Reads log.md, the wait files, `abandoned`, loop targets and the file list of one run. */
export function readDisk(folder: string, runId: string): RunDisk {
  const dir = runDirOf(folder, runId);
  const log = parseLog(read(join(dir, 'log.md')));
  const waits: WaitFile[] = [];
  const wdir = join(dir, 'waits');
  if (existsSync(wdir)) {
    for (const f of readdirSync(wdir).sort()) {
      if (!f.endsWith('.wait')) continue;
      const w = parseWait(f.slice(0, -'.wait'.length), read(join(wdir, f)));
      if (w) waits.push(w);
    }
  }
  const targets: Record<string, string> = {};
  const ldir = join(dir, 'loops');
  if (existsSync(ldir)) {
    for (const f of readdirSync(ldir)) if (f.endsWith('.target')) targets[f.slice(0, -'.target'.length)] = read(join(ldir, f)).split(/\r?\n/)[0]!.trim();
  }
  let abandoned: RunDisk['abandoned'];
  const ab = read(join(dir, 'abandoned'));
  if (ab) {
    const [at, ...rest] = ab.split(/\r?\n/)[0]!.split('\t');
    const reason = rest.join(' ').trim();
    abandoned = { at: at!.trim() || log.abandoned?.at || '', ...(reason ? { reason } : {}) };
  }
  const files: RunDisk['files'] = [];
  const walk = (abs: string, rel: string) => {
    let names: string[];
    try {
      names = readdirSync(abs).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (files.length >= MAX_FILES) return;
      if (!rel && INTERNAL.has(n)) continue;
      const p = join(abs, n);
      const r = rel ? `${rel}/${n}` : n;
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) files.push({ path: posix.join('.work/runs', runId, r), size: st.size, mtime: st.mtime.toISOString() });
    }
  };
  walk(dir, '');
  return { log, waits, ...(abandoned ? { abandoned } : {}), targets, files };
}
