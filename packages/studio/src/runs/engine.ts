/**
 * The run engine belongs to the app, not to the repo (docs/engine.md). A dressed repo holds the
 * compiled workflow; the engine (fb.sh) that runs it is the one this app was built with, written
 * to `<main checkout>/.work/engine/fb.sh` before the app calls it. `.work/` is git-ignored, so the
 * repo never commits it. A dressed copy of fb.sh from kit 0.6 on hands every call to that file, so
 * the harness's preflight runs with the app's engine too. Runs themselves are the engine
 * service's (docs/cutover-spec.md).
 */
import { ENGINE as KIT_ENGINE, KIT } from '@flowbench/kit';
import { ENGINE_PATH, installEngine, mainCheckout } from '@flowbench/kit/node';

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
