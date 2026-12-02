/**
 * Whether a program can be started here: an absolute path that is an executable file, or a name
 * found on `PATH` (with `PATHEXT` on Windows). Asynchronous, because readiness asks it while the
 * engine serves (A7).
 */
import { access, constants, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';

async function runnable(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    // Windows has no execute bit: a file is runnable by its extension, which the caller chose
    if (platform !== 'win32') await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The program's full path, or undefined when it cannot be found. */
export async function findProgram(command: string, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): Promise<string | undefined> {
  const exts = platform === 'win32' ? ['', ...(env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM').split(';').filter((e) => e !== '')] : [''];
  const names = exts.map((e) => command + e);
  if (isAbsolute(command)) {
    for (const n of names) if (await runnable(n, platform)) return n;
    return undefined;
  }
  // a relative path with a folder in it is not looked up on PATH: the engine never runs from its own cwd by accident
  if (command.includes('/') || command.includes('\\')) return undefined;
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(platform === 'win32' ? ';' : delimiter).filter((d) => d !== '');
  for (const d of dirs) for (const n of names) if (await runnable(join(d, n), platform)) return join(d, n);
  return undefined;
}
