export {
  BAK_SUFFIX,
  BASE_DIR,
  BASE_SUFFIX,
  CLAUDE_MD_PATH,
  DRESS_ACTIONS,
  GITIGNORE_PATH,
  LEGACY_BASE_DIR,
  LOCK_PATH,
  NEW_SUFFIX,
  SETTINGS_PATH,
  baseCopies,
  baseKeyOf,
  basePath,
  harnessInfo,
  lockChanged,
  planDress,
  planIsNoop,
  planUndress,
} from './plan.js';
export { diffTrees, type TreeChange, type TreeDiff, type TreeDiffEntry } from './diff.js';
export { blockBegin, blockEnd, merge3 } from './text.js';
