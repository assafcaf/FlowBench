/**
 * The run engine belongs to the app, not to the repo (docs/engine.md). A dressed repo holds the
 * compiled workflow; the engine (fb.sh) that runs it is the one this app was built with, written
 * to `<main checkout>/.work/engine/fb.sh` before the app calls it. `.work/` is git-ignored, so the
 * repo never commits it. A dressed copy of fb.sh from kit 0.6 on hands every call to that file, so
 * agents and the orchestrator get the app's engine too. Older copies (kit 0.5 and before) do not,
 * so a run's own worktree gets the app's engine in their place (`adoptLegacyCopy`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE as KIT_ENGINE, KIT } from '@flowbench/kit';
import { ENGINE_PATH, installEngine, mainCheckout, writeIfChanged } from '@flowbench/kit/node';

export { ENGINE_PATH, installEngine, mainCheckout };

/** The engine this app runs every run with (@flowbench/kit engine/fb.sh). */
export const ENGINE = KIT_ENGINE;
/** The entry point dressed into a repo, and its text from this kit (it hands every call to the engine). */
export const DRESSED_FB = '.flowbench/bin/fb.sh';
export const ENTRY = KIT.files['payload/flowbench/bin/fb.sh']!.content;
/** A line only entry points that hand their calls to the app's engine have (kit 0.6 on). */
const DELEGATES = /^FB_ENGINE="\$FB_MAIN\/\.work\/engine\/fb\.sh"$/m;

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
  if (delegates(text)) return false;
  writeIfChanged(file, ENTRY);
  try {
    execFileSync('git', ['update-index', '--skip-worktree', '--', DRESSED_FB], { cwd: runCheckout, stdio: 'ignore', windowsHide: true });
  } catch {
    /* not tracked here: nothing for git to commit anyway */
  }
  return true;
}
