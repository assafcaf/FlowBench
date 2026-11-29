/**
 * One glyph per meaning, app-wide (expert review 2026-11-29: design-system F1, content F1).
 * Entity and block glyphs stay in ui/types.ts (ENTITY / STEP); this table is for shell and action
 * icons, and must never reuse an entity glyph. Use ICON.x instead of typing a glyph in JSX.
 */
export const ICON = {
  logo: 'F',
  project: '▣',
  library: '▦',
  compile: '{}',
  dress: '⇪',
  assistant: '✳',
  edit: '✎',
  undo: '↶',
  redo: '↷',
  versions: '◷',
  download: '⤓',
  import: '⤒',
  example: '⟲',
  theme: '◐',
  collapse: '«',
  expand: '»',
  settings: '⚙',
  search: '⌕',
  add: '+',
  more: '⋯',
  close: '×',
  check: '✓',
  warn: '!',
  error: '×',
} as const;
export type IconName = keyof typeof ICON;
