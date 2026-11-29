export {
  BAK_SUFFIX,
  BASE_DIR,
  CLAUDE_MD_PATH,
  DRESS_ACTIONS,
  GITIGNORE_PATH,
  LOCK_PATH,
  NEW_SUFFIX,
  SETTINGS_PATH,
  baseCopies,
  harnessInfo,
  lockChanged,
  planDress,
  planIsNoop,
  planUndress,
} from './plan.js';
export { diffTrees, type TreeChange, type TreeDiff, type TreeDiffEntry } from './diff.js';
export { blockBegin, blockEnd, merge3 } from './text.js';
