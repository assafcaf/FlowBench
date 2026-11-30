/**
 * The run engine belongs to the app, not to the repo (docs/engine.md). A dressed repo holds the
 * compiled workflow; the engine (fb.sh) that runs it is the one this app was built with, written
 * to `<main checkout>/.work/engine/fb.sh` before the app calls it. `.work/` is git-ignored, so the
 * repo never commits it. A dressed copy of fb.sh from kit 0.6 on hands every call to that file, so
 * agents and the orchestrator get the app's engine too. Older copies (kit 0.5 and before) do not,
 * so a run's own worktree gets the app's engine in their place (`adoptLegacyCopy`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { KIT } from '@flowbench/kit';

const KIT_FB = 'payload/flowbench/bin/fb.sh';

/** The engine this app runs every run with: fb.sh of the kit it was built with. */
export const ENGINE = { version: KIT.version, content: KIT.files[KIT_FB]!.content } as const;

/** Where the engine lives in a checkout (relative to the main checkout). */
export const ENGINE_PATH = '.work/engine/fb.sh';
/** The dressed copy in a repo. */
export const DRESSED_FB = '.flowbench/bin/fb.sh';
/** A line only copies that hand their calls to the app's engine have. */
const DELEGATES = /^FB_ENGINE="\$FB_MAIN\/\.work\/engine\/fb\.sh"$/m;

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

/** Write `content` to `file` unless it holds it already (write to a side file, then rename, so a reader never sees half). */
function writeIfChanged(file: string, content: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return false;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  chmodSync(tmp, 0o755);
  renameSync(tmp, file);
  return true;
}

/** Put the app's engine in place for the checkout `dir` belongs to; returns its absolute path. */
export function installEngine(dir: string): string {
  const file = join(mainCheckout(dir), ENGINE_PATH);
  try {
    writeIfChanged(file, ENGINE.content);
  } catch (e) {
    // Windows may refuse to replace a file a running fb.sh has open: use the one there, write next call
    if (!existsSync(file)) throw e;
  }
  return file;
}

/** Whether a dressed fb.sh text hands its calls to the app's engine (kit 0.6 on). */
export const delegates = (text: string): boolean => DELEGATES.test(text);

/**
 * A run worktree dressed by an older kit carries an fb.sh that runs itself. Give that worktree the
 * app's engine in its place, and tell git to leave the file alone there (skip-worktree), so the
 * run never commits it. Only a run's own worktree: the person's checkout is never touched. Returns
 * whether it changed anything.
 */
export function adoptLegacyCopy(runCheckout: string): boolean {
  const file = join(runCheckout, DRESSED_FB);
  if (!existsSync(file)) return false;
  const text = readFileSync(file, 'utf8');
  if (delegates(text) || text === ENGINE.content) return false;
  writeIfChanged(file, ENGINE.content);
  try {
    execFileSync('git', ['update-index', '--skip-worktree', '--', DRESSED_FB], { cwd: runCheckout, stdio: 'ignore', windowsHide: true });
  } catch {
    /* not tracked here: nothing for git to commit anyway */
  }
  return true;
}
