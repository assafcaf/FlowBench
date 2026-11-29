/**
 * The bash the kit tests run, on every platform.
 *
 * On Windows a plain `spawn('bash')` can find WSL's C:\Windows\System32\bash.exe before Git Bash,
 * and WSL sees neither the Windows temp folders nor the Windows git. The kit targets Git Bash
 * (docs: "Portable bash (Linux, macOS bash 3.2, Git Bash on Windows)"), so the tests find it:
 * FLOWBENCH_BASH, else next to the git on PATH (`git --exec-path` is <git>/mingw64/libexec/git-core),
 * else the default install folders. The script path handed to bash is turned into its form
 * (/c/Users/...) with cygpath, and paths bash prints are turned back, so tests compare like with like.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const IS_WINDOWS = process.platform === 'win32';

function gitBashFromGit(): string | undefined {
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (!exec) return undefined;
    // <root>/mingw64/libexec/git-core (or clangarm64/…, mingw32/…) → <root>
    const root = resolve(exec, '..', '..', '..');
    for (const c of [join(root, 'bin', 'bash.exe'), join(root, 'usr', 'bin', 'bash.exe')]) if (existsSync(c)) return c;
  } catch {
    /* no git on PATH */
  }
  return undefined;
}

function findBash(): string {
  if (process.env.FLOWBENCH_BASH) return process.env.FLOWBENCH_BASH;
  if (!IS_WINDOWS) return 'bash';
  const fromGit = gitBashFromGit();
  if (fromGit) return fromGit;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')];
  for (const r of roots) {
    if (!r) continue;
    const c = join(r, 'Git', 'bin', 'bash.exe');
    if (existsSync(c)) return c;
  }
  return 'bash';
}

/** The bash executable to spawn. */
export const BASH = findBash();

/** Git's cygpath, next to Git Bash (Windows only). */
const CYGPATH = (() => {
  if (!IS_WINDOWS || BASH === 'bash') return undefined;
  const root = BASH.toLowerCase().endsWith(join('usr', 'bin', 'bash.exe')) ? resolve(dirname(BASH), '..', '..') : resolve(dirname(BASH), '..');
  const c = join(root, 'usr', 'bin', 'cygpath.exe');
  return existsSync(c) ? c : undefined;
})();

const cygpath = (flag: '-u' | '-w', p: string): string | undefined => {
  if (!CYGPATH) return undefined;
  const r = spawnSync(CYGPATH, [flag, p], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.replace(/\r?\n$/, '') : undefined;
};

const WIN_ABS = /^[A-Za-z]:[\\/]/;

/** A native path as bash sees it: C:\Users\x → /c/Users/x on Windows; unchanged elsewhere. */
export function toBash(p: string): string {
  if (!IS_WINDOWS || !WIN_ABS.test(p)) return p;
  return cygpath('-u', p) ?? `/${p[0]!.toLowerCase()}${p.slice(2).replace(/\\/g, '/')}`;
}

/** A path bash printed, as a native path: /c/Users/x → C:\Users\x on Windows; unchanged elsewhere. */
export function fromBash(p: string): string {
  if (!IS_WINDOWS) return p;
  const m = /^\/([A-Za-z])(\/.*)?$/.exec(p);
  if (!m && !WIN_ABS.test(p)) return p;
  return cygpath('-w', p) ?? (m ? `${m[1]!.toUpperCase()}:${(m[2] ?? '/').replace(/\//g, '\\')}` : p.replace(/\//g, '\\'));
}

/** Bash arguments: the script path in bash's form, so the script's own dirname/BASH_SOURCE work.
 *  Later arguments stay native: they mostly go on to node (install.sh), which wants C:\... */
export const bashArgs = (args: string[]): string[] => (args.length ? [toBash(args[0]!), ...args.slice(1)] : args);
