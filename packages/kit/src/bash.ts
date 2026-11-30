/**
 * The bash that runs fb.sh. Elsewhere it is `bash` on PATH. On Windows it must be Git Bash (the
 * bash that ships with Git for Windows), never the first `bash` on PATH: that is often
 * C:\Windows\System32\bash.exe, which starts WSL, where Linux git sees the repo with other
 * settings (core.autocrlf) and other paths (/mnt/d/...) than the Windows git the app uses.
 * FLOWBENCH_BASH overrides the search.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export class NoGitBashError extends Error {}

const isWsl = (p: string): boolean => /\\(system32|sysnative)\\bash\.exe$/i.test(p) || /\\WindowsApps\\bash\.exe$/i.test(p);

/** Git Bash next to the git on PATH: <root>/mingw64/libexec/git-core → <root>/bin/bash.exe. */
function fromGit(): string | undefined {
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    if (!exec) return undefined;
    const root = resolve(exec, '..', '..', '..');
    for (const c of [join(root, 'bin', 'bash.exe'), join(root, 'usr', 'bin', 'bash.exe')]) if (existsSync(c)) return c;
  } catch {
    /* no git on PATH */
  }
  return undefined;
}

/** Where to look, in order (pure, for tests). */
export function findBash(o: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; fromGit: () => string | undefined; exists: (p: string) => boolean }): string {
  const set = o.env.FLOWBENCH_BASH;
  if (set) {
    if (o.platform === 'win32' && isWsl(set)) throw new NoGitBashError(`FLOWBENCH_BASH points at ${set}, which runs WSL. Point it at Git Bash (…\\Git\\bin\\bash.exe).`);
    return set;
  }
  if (o.platform !== 'win32') return 'bash';
  const g = o.fromGit();
  if (g) return g;
  for (const r of [o.env.ProgramFiles, o.env['ProgramFiles(x86)'], o.env.LOCALAPPDATA && join(o.env.LOCALAPPDATA, 'Programs')]) {
    if (!r) continue;
    const c = join(r, 'Git', 'bin', 'bash.exe');
    if (o.exists(c)) return c;
  }
  throw new NoGitBashError('Git Bash was not found. Install Git for Windows (it brings Git Bash), or set FLOWBENCH_BASH to its bash.exe. The bash on PATH may be WSL, which sees the repo differently.');
}

let cached: string | undefined;
/** The bash to spawn for fb.sh (cached). Throws NoGitBashError on Windows without Git Bash. */
export function fbBash(): string {
  cached ??= findBash({ platform: process.platform, env: process.env, fromGit, exists: existsSync });
  return cached;
}
