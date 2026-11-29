/**
 * One icon per meaning, app-wide (expert review 2026-11-29: design-system F1, content F1).
 * The NAMES are the API: draw one with <Icon name="…"/> (ui/Icon.tsx), which renders the SVG from
 * ui/iconset.ts. The string values are only a plain-text fallback (a tooltip, a copied line);
 * never put them in JSX. Entity and block types are drawn by <TypeIcon> (ui/types.ts).
 * No drawing and no fallback is shared by two meanings (test/ui/glyphs.test.ts). Nav icons render
 * in --fg-2, never a type hue.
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
  fit: '⛶',
  tidy: '⇶',
  minimap: '▭',
  outline: '☰',
  keys: '⌨',
  zoomIn: '⊕',
  zoomOut: '⊖',
  /** Wire marks: a loop's retry, a message's envelope. */
  retry: '⟳',
  message: '✉',
  /** A sub-workflow's peek (look inside without leaving). */
  peek: '◫',
  /** Empty states with nothing more specific to show. */
  empty: '∅',
  todo: '◍',
  panelLeft: '◧',
  panelRight: '◨',
  folder: '⊏',
  folderOpen: '⊐',
  file: '▯',
  fileConfig: '▨',
  copy: '⎘',
  lock: '⊡',
  attach: '⌁',
  send: '↑',
  stop: '◼',
  fullscreen: '⤢',
  exitFullscreen: '⤡',
  help: '?',
  safe: '⛨',
  package: '⧈',
  loop: '↺',
  diff: '±',
  branch: '⑂',
  external: '↗',
  blocked: '⊘',
  chats: '⌸',
} as const;
export type IconName = keyof typeof ICON;
