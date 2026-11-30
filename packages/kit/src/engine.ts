/**
 * The run engine is the app's (docs/engine.md): `installEngine` writes ENGINE to
 * `<main checkout>/.work/engine/fb.sh` (git-ignored), where every dressed entry point
 * (.flowbench/bin/fb.sh) hands its calls. Shared by the app and the CLI (`flowbench run`).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { ENGINE } from './kit.generated.js';

/** Where the engine lives, relative to the main checkout. */
export const ENGINE_PATH = '.work/engine/fb.sh';

/** The main checkout of `dir` (the parent of the common .git dir), so every worktree finds one engine; `dir` outside git. */
export function mainCheckout(dir: string): string {
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    if (common) {
      const abs = resolve(dir, common);
      if (basename(abs) === '.git') return dirname(abs);
    }
  } catch {
    /* not a git checkout */
  }
  return dir;
}

/** Write `content` to `file` unless it holds it already (a side file, then rename, so a reader never sees half). */
export function writeIfChanged(file: string, content: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return false;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  chmodSync(tmp, 0o755);
  renameSync(tmp, file);
  return true;
}

/** Put the engine in place for the checkout `dir` belongs to; returns its absolute path. */
export function installEngine(dir: string, content: string = ENGINE.content): string {
  const file = join(mainCheckout(dir), ENGINE_PATH);
  try {
    writeIfChanged(file, content);
  } catch (e) {
    // Windows may refuse to replace a file a running fb.sh has open: use the one there, write next call
    if (!existsSync(file)) throw e;
  }
  return file;
}
