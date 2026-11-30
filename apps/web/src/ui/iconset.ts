/**
 * The drawn icon set (round 2, design-system F1): one family on a 24-unit grid, drawn with round
 * caps and joins and rendered at 16 or 20 px with a 1.5 px stroke (Icon.tsx scales the stroke).
 * No icon font, no Unicode glyphs.
 *
 * Most drawings are Lucide icons copied in as path data (https://lucide.dev, ISC licence below);
 * the FlowBench mark, the agent step, the sub-workflow block, the "to do" ring and the panel
 * toggles are drawn here in the same style. Every meaning has its own drawing: entity types,
 * block kinds and shell actions never share one (test/ui/glyphs.test.ts).
 *
 * Lucide licence (ISC): Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as
 * part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or
 * without fee is hereby granted, provided that the above copyright notice and this permission
 * notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL
 * WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR
 * CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
 * WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
import type { StepKind } from '@flowbench/schema';
import type { IconName } from './icons';
import type { EntityKind } from './types';

/** A path (`d`), a circle `{ c: [cx, cy, r] }` or a rect `{ r: [x, y, w, h, rx] }`; `fill` paints it solid. */
export type Shape = string | { c: [number, number, number]; fill?: boolean } | { r: [number, number, number, number, number]; fill?: boolean } | { d: string; fill: true };
export type Drawing = readonly Shape[];

/* ───────── entity types (Library + workflow) ───────── */
export const TYPE_DRAW: Record<EntityKind | 'workflow', Drawing> = {
  // Lucide bot: an agent is a worker with its own role.
  agent: ['M12 8V4H8', { r: [4, 8, 16, 12, 2] }, 'M2 14h2', 'M20 14h2', 'M15 13v2', 'M9 13v2'],
  // Lucide graduation-cap: a skill is know-how an agent has learned.
  skill: ['M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z', 'M22 10v6', 'M6 12.5V16a6 3 0 0 0 12 0v-3.5'],
  // Lucide scale: a rule is a law the agent keeps.
  rule: ['m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z', 'm2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z', 'M7 21h10', 'M12 3v18', 'M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2'],
  // Lucide file-text: an artifact type is a document a step writes.
  artifact: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4', 'M10 9H8', 'M16 13H8', 'M16 17H8'],
  // Lucide square-terminal: a Library script.
  script: ['m7 11 2-2-2-2', 'M11 13h4', { r: [3, 3, 18, 18, 2] }],
  // Lucide plug: a plugin connects agents to an outside system (Jira, GitHub…).
  plugin: ['M12 22v-5', 'M9 8V2', 'M15 8V2', 'M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z'],
  // Lucide workflow: two boxes joined by a hand-off.
  workflow: [{ r: [3, 3, 8, 8, 2] }, 'M7 11v4a2 2 0 0 0 2 2h4', { r: [13, 13, 8, 8, 2] }],
};

/* ───────── block kinds (canvas, palette, outline) ───────── */
export const STEP_DRAW: Record<StepKind, Drawing> = {
  // Lucide play: where a run starts.
  trigger: ['M6 3v18l14-9z'],
  // Drawn here: the agent's bot set in a block frame (a use of an agent, not the agent).
  agent: [{ r: [2, 2, 20, 20, 5] }, { r: [7, 10, 10, 7, 1.5] }, 'M12 10V7', 'M10.5 13.5v.5', 'M13.5 13.5v.5'],
  // Lucide terminal: a block that runs a script.
  script: ['m4 17 6-6-6-6', 'M12 19h8'],
  // Lucide split: one way in, the exit code picks the way out.
  check: ['M16 3h5v5', 'M8 3H3v5', 'M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3', 'm15 9 6-6'],
  // Lucide diamond: a person decides.
  gate: ['M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z'],
  // Drawn here: a workflow (two joined boxes) inside a block frame.
  workflow: [{ r: [2, 2, 20, 20, 5] }, { r: [6, 6, 5, 5, 1] }, 'M8.5 11v2.5a2 2 0 0 0 2 2H13', { r: [13, 13, 5, 5, 1] }],
  // Lucide flag: where the run finishes.
  end: ['M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z', 'M4 22v-7'],
};

/* ───────── shell and actions (never a type hue) ───────── */
export const SHELL_DRAW: Record<IconName, Drawing> = {
  // Drawn here: the FlowBench mark, an F drawn as wires ending in two stations.
  logo: ['M6 21V3h10', 'M6 12h7', { c: [18, 3, 2.5], fill: true }, { c: [15.5, 12, 2.5], fill: true }],
  // Lucide box: the project, the unit that is versioned, compiled and dressed.
  project: ['M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z', 'm3.3 7 8.7 5 8.7-5', 'M12 22V12'],
  // Lucide library: shelves.
  library: ['m16 6 4 14', 'M12 6v14', 'M8 8v12', 'M4 4v16'],
  // Lucide braces: compile to files.
  compile: ['M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1', 'M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1'],
  // Lucide shirt: dress a repo.
  dress: ['M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z'],
  // Lucide sparkles: the Assistant (AI), never a Library skill.
  assistant: ['M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z', 'M20 3v4', 'M22 5h-4'],
  // Lucide pencil
  edit: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'],
  // Lucide undo-2 / redo-2
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'],
  redo: ['m15 14 5-5-5-5', 'M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13'],
  // Lucide history: saved versions.
  versions: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5', 'M12 7v5l4 2'],
  // Lucide download / upload
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  import: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', 'M12 3v12'],
  // Lucide book-open: the worked example.
  example: ['M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z', 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'],
  // Lucide contrast
  theme: [{ c: [12, 12, 10] }, { d: 'M12 18a6 6 0 0 0 0-12v12z', fill: true }],
  // Lucide panel-left-close / panel-left-open
  collapse: [{ r: [3, 3, 18, 18, 2] }, 'M9 3v18', 'm16 15-3-3 3-3'],
  expand: [{ r: [3, 3, 18, 18, 2] }, 'M9 3v18', 'm14 9 3 3-3 3'],
  // Lucide settings-2
  settings: ['M20 7h-9', 'M14 17H5', { c: [17, 17, 3] }, { c: [7, 7, 3] }],
  // Lucide search
  search: [{ c: [11, 11, 8] }, 'm21 21-4.3-4.3'],
  // Canvas tools (round 2 editor), Lucide shapes.
  fit: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  tidy: [{ r: [3, 3, 7, 7, 1] }, { r: [14, 3, 7, 7, 1] }, { r: [3, 14, 7, 7, 1] }, { r: [14, 14, 7, 7, 1] }],
  minimap: ['M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z', 'M15 5.764v15', 'M9 3.236v15'],
  outline: ['M3 12h.01', 'M3 18h.01', 'M3 6h.01', 'M8 12h13', 'M8 18h13', 'M8 6h13'],
  keys: [{ r: [2, 4, 20, 16, 2] }, 'M10 8h.01', 'M12 12h.01', 'M14 8h.01', 'M16 12h.01', 'M18 8h.01', 'M6 8h.01', 'M7 16h10', 'M8 12h.01'],
  zoomIn: [{ c: [11, 11, 8] }, 'm21 21-4.35-4.35', 'M11 8v6', 'M8 11h6'],
  zoomOut: [{ c: [11, 11, 8] }, 'm21 21-4.35-4.35', 'M8 11h6'],
  retry: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'],
  message: [{ r: [2, 4, 20, 16, 2] }, 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7'],
  peek: ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0', { c: [12, 12, 3] }],
  // Lucide plus / minus / x / ellipsis
  add: ['M5 12h14', 'M12 5v14'],
  minus: ['M5 12h14'],
  close: ['M18 6 6 18', 'm6 6 12 12'],
  more: [{ c: [12, 12, 1], fill: true }, { c: [19, 12, 1], fill: true }, { c: [5, 12, 1], fill: true }],
  // Lucide chevron-right (a fold's caret), chevron-down (a menu), arrow-right (a link onward)
  caret: ['m9 18 6-6-6-6'],
  menu: ['m6 9 6 6 6-6'],
  arrow: ['M5 12h14', 'm12 5 7 7-7 7'],
  // States: Lucide check, triangle-alert, circle-x, loader-circle, circle
  check: ['M20 6 9 17l-5-5'],
  warn: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  error: [{ c: [12, 12, 10] }, 'm15 9-6 6', 'm9 9 6 6'],
  running: ['M21 12a9 9 0 1 1-6.219-8.56'],
  idle: [{ c: [12, 12, 9] }],
  // Drawn here: a dashed ring, something still to do.
  todo: ['M10.1 2.18a9.9 9.9 0 0 1 3.8 0', 'M17.6 3.71a10 10 0 0 1 2.69 2.7', 'M21.82 10.1a9.9 9.9 0 0 1 0 3.8', 'M20.29 17.6a10 10 0 0 1-2.7 2.69', 'M13.9 21.82a9.9 9.9 0 0 1-3.8 0', 'M6.4 20.29a10 10 0 0 1-2.69-2.7', 'M2.18 13.9a9.9 9.9 0 0 1 0-3.8', 'M3.71 6.4a10 10 0 0 1 2.7-2.69'],
  // Lucide corner-down-right: "used in".
  uses: ['m15 10 5 5-5 5', 'M4 4v7a4 4 0 0 0 4 4h12'],
  // Lucide inbox: nothing here yet.
  empty: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
  // Drawn here: the side panels of the editor (Blocks on the left, Inspector on the right).
  panelLeft: [{ r: [3, 3, 18, 18, 2] }, { r: [3, 3, 6, 18, 2], fill: true }],
  panelRight: [{ r: [3, 3, 18, 18, 2] }, { r: [15, 3, 6, 18, 2], fill: true }],
  // Lucide folder / folder-open / file: files in a compiled tree.
  folder: ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'],
  folderOpen: ['m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2'],
  file: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4'],
  // Lucide file-cog: a settings file that merges into the repo's own.
  fileConfig: ['M14 2v4a2 2 0 0 0 2 2h4', 'M4.677 21.5a2 2 0 0 0 1.313.5H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v2.5', { c: [6, 14, 3] }, 'm7.5 11.4.3-.9', 'm4.2 17.5.3-.9', 'm8.4 16.4-.9-.4', 'm3.6 11.6.9.4'],
  // Lucide copy
  copy: [{ r: [8, 8, 14, 14, 2] }, 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  // Lucide lock: the saved version, read-only.
  lock: [{ r: [3, 11, 18, 11, 2] }, 'M7 11V7a5 5 0 0 1 10 0v4'],
  // Lucide paperclip: attach a file to the Assistant.
  attach: ['m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48'],
  // Lucide arrow-up: send a message.
  send: ['m5 12 7-7 7 7', 'M12 19V5'],
  // Lucide square (filled): stop the Assistant.
  stop: [{ r: [6, 6, 12, 12, 2], fill: true }],
  // Lucide maximize-2 / minimize-2
  fullscreen: ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'],
  exitFullscreen: ['m14 10 7-7', 'M20 10h-6V4', 'm3 21 7-7', 'M4 14h6v6'],
  // Lucide circle-help
  help: [{ c: [12, 12, 10] }, 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'],
  // Lucide shield-check: a dry run first.
  safe: ['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z', 'm9 12 2 2 4-4'],
  // Lucide package: the harness as a .zip.
  package: ['M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z', 'M12 22V12', 'm3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7', 'm7.5 4.27 9 5.15'],
  // Lucide repeat-2: a loop back.
  loop: ['m2 9 3-3 3 3', 'M13 18H7a2 2 0 0 1-2-2V6', 'm22 15-3 3-3-3', 'M11 6h6a2 2 0 0 1 2 2v10'],
  // Lucide git-compare-arrows: what changed.
  diff: [{ c: [5, 6, 3] }, 'M12 6h5a2 2 0 0 1 2 2v7', 'm15 9-3-3 3-3', { c: [19, 18, 3] }, 'M12 18H7a2 2 0 0 1-2-2V9', 'm9 15 3 3-3 3'],
  // Lucide git-branch: dressed on its own branch.
  branch: ['M6 3v12', { c: [18, 6, 3] }, { c: [6, 18, 3] }, 'M18 9a9 9 0 0 1-9 9'],
  // Lucide external-link
  // Lucide key-round: a credential the environment holds.
  key: ['M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z', { c: [16.5, 7.5, 0.5], fill: true }],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  // Lucide messages-square: earlier chats with the Assistant.
  chats: ['M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z', 'M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1'],
  // Lucide list-video: the runs, a list of things played through (a nav icon, not a state).
  runs: ['M12 12H3', 'M16 6H3', 'M12 18H3', 'm16 12 5 3-5 3v-6Z'],
  // Lucide bell: what runs ask of you, across projects (GitHub's notifications mark; the inbox tray is "empty").
  inbox: ['M10.268 21a2 2 0 0 0 3.464 0', 'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326'],
  // Lucide circle-slash: blocks nothing writes.
  blocked: [{ c: [12, 12, 10] }, 'M9 15 15 9'],
};
