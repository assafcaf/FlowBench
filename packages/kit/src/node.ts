/** @flowbench/kit/node: the node fs adapter around core's dress planner (the same code
 *  bin/dress.mjs bundles), for the CLI. Node only: the browser imports `@flowbench/kit`. */
export { applyPlan, executablesOf, GIT_READ, hasLegacyBase, policyOf, readHarness, readTarget, targetOf } from './dress/fs.js';
export { fbBash, findBash, NoGitBashError } from './bash.js';
export { ENGINE_PATH, installEngine, mainCheckout, writeIfChanged } from './engine.js';
