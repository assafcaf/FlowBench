/**
 * One glyph per meaning, app-wide (expert review 2026-11-29: design-system F1, content F1).
 * Entity and block glyphs stay in ui/types.ts (ENTITY / STEP); this table is for shell and action
 * icons, and must never reuse an entity or block glyph (test/ui/glyphs.test.ts checks it). Use
 * ICON.x instead of typing a glyph in JSX. Nav icons render in --fg-2, never a type hue.
 */
export const ICON = {
  /** The FlowBench mark: a letter, not the workflow glyph. */
  logo: 'F',
  project: '▣',
  /** The Library nav item: shelves, not the agent glyph. */
  library: '▦',
  compile: '{}',
  dress: '⇪',
  /** The Assistant (AI chat panel): its own mark, never the skill glyph. */
  assistant: '✳',
  edit: '✎',
  undo: '↶',
  redo: '↷',
  versions: '◷',
  download: '⤓',
  import: '⤒',
  example: '⟲',
  theme: '◐',
  collapse: '⇤',
  expand: '⇥',
  settings: '⚙',
  search: '⌕',
  add: '+',
  more: '⋯',
  close: '×',
  minus: '−',
  /** A fold's caret (rotates when open); ▾ marks a menu; → a link that leaves the page. */
  caret: '▸',
  menu: '▾',
  arrow: '→',
  check: '✓',
  warn: '!',
  error: '✗',
  /** A state badge: running / idle (neutral). */
  running: '◌',
  idle: '○',
  /** "Used in": the uses of a Library entity. */
  uses: '↳',
  /** Canvas toolbar (round 2, canvas-first editor). */
  fit: '⤢',
  tidy: '⇶',
  minimap: '▭',
  outline: '☰',
  keys: '⌨',
  zoomIn: '⊕',
  zoomOut: '⊖',
  /** Wire marks: a loop's retry, a message's envelope. */
  retry: '↺',
  message: '✉',
  /** A sub-workflow's peek (look inside without leaving). */
  peek: '◫',
  /** Empty states with nothing more specific to show. */
  empty: '∅',
} as const;
export type IconName = keyof typeof ICON;
