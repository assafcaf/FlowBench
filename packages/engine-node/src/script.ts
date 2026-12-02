/**
 * The script worker: runs one of the harness's own scripts (named in `.flowbench/manifest.json`,
 * unchanged from the dressed harness per `.flowbench/lock.json`), with its own time limit; Stop
 * ends it and everything it started.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { EffectInput, EffectResult } from '@flowbench/contracts';
import { fbBash } from '@flowbench/kit/node';
import type { Workspace } from './workspace.js';

interface Manifest {
  scripts?: Array<{ name: string; file: string }>;
}
interface Lock {
  files?: Array<{ path: string; sha256: string }>;
}

const readJson = <T>(p: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch {
    return undefined;
  }
};

/** The file of script `name`, checked against the dressed harness; a string says why it cannot run. */
export function scriptFile(checkout: string, name: string): string | { why: string } {
  const m = readJson<Manifest>(join(checkout, '.flowbench', 'manifest.json'));
  if (!m) return { why: 'This repo has no .flowbench/manifest.json: dress it with the workflow first.' };
  const names = (m.scripts ?? []).map((s) => s.name);
  const file = m.scripts?.find((s) => s.name === name)?.file;
  if (!file) return { why: `"${name}" is not a script in .flowbench/manifest.json. Use one of: ${names.join(', ') || 'none'}.` };
  if (!file.startsWith('.flowbench/scripts/') || file.split('/').includes('..')) return { why: `Script "${name}" points outside .flowbench/scripts/ (${file}). Dress the repo again.` };
  const abs = join(checkout, file);
  if (!existsSync(abs)) return { why: `Script "${name}" is missing: ${file}. Dress the repo again.` };
  const lock = readJson<Lock>(join(checkout, '.flowbench', 'lock.json'));
  const want = lock?.files?.find((f) => f.path === file)?.sha256;
  if (!want) return { why: `Script "${name}" (${file}) is not in .flowbench/lock.json, so it is not part of the dressed harness. Dress the repo again.` };
  const got = createHash('sha256').update(readFileSync(abs)).digest('hex');
  if (got !== want) return { why: `Script "${name}" (${file}) differs from the dressed harness, so it will not run. Undo the edit (git checkout -- ${file}) or dress the repo again.` };
  return abs;
}

function interpreter(abs: string): string[] | { why: string } {
  if (/\.(sh|bash)$/.test(abs)) return [fbBash(), abs];
  if (/\.(mjs|cjs|js)$/.test(abs)) return [process.execPath, abs];
  if (/\.py$/.test(abs)) {
    for (const c of ['python3', 'python']) if (spawnSync(c, ['-c', 'import sys'], { windowsHide: true }).status === 0) return [c, abs];
    return { why: 'This script needs Python: install python3 and run it again.' };
  }
  return [abs];
}

/** End a process and what it started. */
function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
  else {
    try {
      process.kill(-pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* gone */
        }
      }, 2000).unref();
    } catch {
      /* gone */
    }
  }
}

export interface Ran {
  code: number;
  output: string;
  timedOut: boolean;
}

/** Run a command in `cwd`; its output (or only stderr when stdout goes to `toFile`), its exit code. */
export function run(argv: string[], cwd: string, o: { timeout?: number; toFile?: string; signal: AbortSignal; env?: NodeJS.ProcessEnv }): Promise<Ran> {
  return new Promise((done) => {
    const p = spawn(argv[0]!, argv.slice(1), { cwd, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: o.env ?? process.env });
    let out = '';
    let file = '';
    let timedOut = false;
    p.stdout.on('data', (d: Buffer) => (o.toFile ? (file += d.toString()) : (out += d.toString())));
    p.stderr.on('data', (d: Buffer) => (out += d.toString()));
    const timer = o.timeout ? setTimeout(() => ((timedOut = true), killTree(p.pid)), o.timeout * 1000) : undefined;
    const stop = () => killTree(p.pid);
    o.signal.addEventListener('abort', stop);
    const end = (code: number) => {
      if (timer) clearTimeout(timer);
      o.signal.removeEventListener('abort', stop);
      if (o.toFile) {
        mkdirSync(dirname(o.toFile), { recursive: true });
        writeFileSync(o.toFile, file);
      }
      if (timedOut) out += `${out && !out.endsWith('\n') ? '\n' : ''}Timed out after ${o.timeout}s.\n`;
      done({ code: timedOut ? 124 : code, output: out, timedOut });
    };
    p.on('error', (e) => {
      out += e.message;
      end(127);
    });
    p.on('close', (code) => end(code ?? 1));
  });
}

/** A script step or an output check. A script that cannot start is the platform's failure (thrown), never the step's. */
export async function runScript(ws: Workspace, e: Extract<EffectInput, { kind: 'script' | 'check' }>, signal: AbortSignal): Promise<EffectResult> {
  const abs = scriptFile(ws.place.checkout, e.script);
  if (typeof abs !== 'string') throw new Error(abs.why);
  const argv = interpreter(abs);
  if (!Array.isArray(argv)) throw new Error(argv.why);
  const cwd = (e.kind === 'check' ? e.cwd : undefined) ?? ws.place.checkout;
  const args = e.args.map((a) => ws.atRunFiles(a));
  const r = await run([...argv, ...args], cwd, { signal, ...(e.kind === 'script' && e.timeout ? { timeout: e.timeout } : {}), ...(e.kind === 'script' && e.stdout ? { toFile: ws.where(e.stdout) } : {}) });
  if (signal.aborted) throw new Error('Stopped.');
  if (e.kind === 'check') return { kind: 'check', passed: r.code === 0, output: r.output };
  const report = e.report ? ws.read(e.report) : undefined;
  return { kind: 'script', passed: r.code === 0, output: r.output, ...(report !== undefined ? { report } : {}) };
}
