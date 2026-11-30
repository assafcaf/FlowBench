/** The compile side of the preview, without React: compile cached on the source hash, the
 *  "last compile" baseline for +/~/- markers, the display tree, origin labels and a line diff.
 *  The kit comes from one import (switch it here only). */
import { compile, diffTrees, originKey, ownerOf, sourceHash, type TreeDiff, type TreeDiffEntry } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import type { CompileResult, FileEntry, FileTree, KitFiles, Origin, Slug, Step, WorkflowFile } from '@flowbench/schema';
import type { IconName } from '../ui/icons';

export { KIT };
/** The compiler version the CLI writes (= @flowbench/core's package version; a test keeps them equal). */
export const COMPILER_VERSION = '0.1.0';

const cache = new Map<string, CompileResult>();

/** compile(doc, {kit: KIT}) memoised by sourceHash(doc) (layout excluded, so moving blocks
 *  never recompiles). The same call the CLI makes, so the tree and its hash are the CLI's. */
export function compileDoc(doc: WorkflowFile, kit: KitFiles = KIT, targets?: string[]): CompileResult {
  const key = `${kit.version}:${sourceHash(doc)}:${targets?.join(',') ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = compile(doc, { kit, compilerVersion: COMPILER_VERSION, ...(targets?.length ? { targets } : {}) });
  cache.set(key, r);
  if (cache.size > 6) cache.delete(cache.keys().next().value!);
  return r;
}

/* ───────── baseline: the last compile this browser showed ───────── */

const BASE_KEY = 'flowbench.lastCompile.v1';
type Slim = Pick<FileEntry, 'path' | 'target' | 'content' | 'executable' | 'sha256' | 'policy'>;
interface SlimTree {
  hash: string;
  sourceHash: string;
  files: Slim[];
}
interface BaseStore {
  current?: SlimTree;
  previous?: SlimTree;
}

const slim = (t: FileTree): SlimTree => ({
  hash: t.hash,
  sourceHash: t.sourceHash,
  files: t.files.map(({ path, target, content, executable, sha256, policy }) => ({ path, ...(target ? { target } : {}), content, executable, sha256, policy })),
});
/** A slim tree back as a FileTree (no origins: only diffing reads it). */
const fat = (t: SlimTree): FileTree => ({ hash: t.hash, sourceHash: t.sourceHash, files: t.files.map((f) => ({ ...f, lines: [], sources: [] })) });

function readBase(): BaseStore {
  try {
    const raw = localStorage.getItem(BASE_KEY);
    return raw ? (JSON.parse(raw) as BaseStore) : {};
  } catch {
    return {};
  }
}
function writeBase(s: BaseStore) {
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify(s));
  } catch {
    /* the baseline is a convenience */
  }
}

/** The tree to compare with: the compile shown before this one (a new hash rolls the window). */
export function baselineFor(tree: FileTree, store: { read: () => BaseStore; write: (s: BaseStore) => void } = { read: readBase, write: writeBase }): FileTree | undefined {
  const s = store.read();
  if (s.current?.hash === tree.hash) return s.previous ? fat(s.previous) : undefined;
  store.write({ current: slim(tree), ...(s.current ? { previous: s.current } : {}) });
  return s.current ? fat(s.current) : undefined;
}

/* ───────── display tree ───────── */

export type Mark = '+' | '~' | '-' | '';

export interface TreeFile {
  /** Harness path (FileEntry.path): the id. */
  path: string;
  /** Path shown: where it lands in the repo, or the harness path for harness-only files. */
  shown: string;
  name: string;
  mark: Mark;
  entry?: FileEntry;
  /** Removed files only: the content they had. */
  before?: string;
}
export interface TreeDir {
  name: string;
  /** Full shown path of the folder (expansion key). */
  key: string;
  dirs: TreeDir[];
  files: TreeFile[];
}

const shownOf = (f: Pick<FileEntry, 'path' | 'target'>) => f.target ?? f.path;

/** Group files under two roots: what lands in the repo (target paths) and what stays in the harness. */
/** One section of the repo files: "shared" (every target uses it) or one target's own. */
export interface OwnerGroup {
  owner: string;
  dir: TreeDir;
}

export function displayTree(tree: FileTree, diff: TreeDiff, before?: FileTree): { repo: TreeDir; harness: TreeDir; files: TreeFile[]; groups: OwnerGroup[] } {
  const marks = new Map<string, TreeDiffEntry>(diff.entries.map((e) => [e.path, e]));
  const files: TreeFile[] = tree.files.map((f) => {
    const shown = shownOf(f);
    return { path: f.path, shown, name: shown.split('/').pop()!, mark: (marks.get(f.path)?.mark ?? '') as Mark, entry: f };
  });
  for (const e of diff.entries)
    if (e.change === 'removed') {
      const old = before?.files.find((f) => f.path === e.path);
      const shown = e.target ?? e.path;
      files.push({ path: e.path, shown, name: shown.split('/').pop()!, mark: '-', ...(old ? { before: old.content } : {}) });
    }
  const root = (name: string): TreeDir => ({ name, key: name, dirs: [], files: [] });
  const repo = root('repo');
  const harness = root('harness');
  for (const f of files) {
    const isRepo = f.entry ? !!f.entry.target : f.shown !== f.path;
    let d = isRepo ? repo : harness;
    const parts = f.shown.split('/');
    for (const p of parts.slice(0, -1)) {
      let n = d.dirs.find((x) => x.name === p);
      if (!n) d.dirs.push((n = { name: p, key: `${d.key}/${p}`, dirs: [], files: [] }));
      d = n;
    }
    d.files.push(f);
  }
  const sort = (d: TreeDir) => {
    d.dirs.sort((a, b) => (a.name < b.name ? -1 : 1));
    d.files.sort((a, b) => (a.name < b.name ? -1 : 1));
    d.dirs.forEach(sort);
  };
  sort(repo);
  sort(harness);
  // The same repo files again, by owner: shared first, then each target (each file once).
  const byOwner = new Map<string, TreeDir>();
  for (const f of files) {
    const isRepo = f.entry ? !!f.entry.target : f.shown !== f.path;
    if (!isRepo) continue;
    const owner = ownerOf(f.shown);
    let d: TreeDir | undefined = byOwner.get(owner);
    if (!d) byOwner.set(owner, (d = root(owner)));
    for (const p of f.shown.split('/').slice(0, -1)) {
      let n: TreeDir | undefined = d.dirs.find((x) => x.name === p);
      if (!n) d.dirs.push((n = { name: p, key: `${d.key}/${p}`, dirs: [], files: [] }));
      d = n;
    }
    d.files.push(f);
  }
  const rank = (o: string) => (o === 'shared' ? 0 : ['claude', 'codex', 'pi'].indexOf(o) + 1 || 9);
  const groups = [...byOwner.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([owner, dir]) => {
      sort(dir);
      return { owner, dir };
    });
  return { repo, harness, files, groups };
}

export function marksIn(d: TreeDir): Record<'+' | '~' | '-', number> {
  const n = { '+': 0, '~': 0, '-': 0 };
  const walk = (x: TreeDir) => {
    for (const f of x.files) if (f.mark) n[f.mark]++;
    x.dirs.forEach(walk);
  };
  walk(d);
  return n;
}

/* ───────── origins ───────── */

export { originKey };
/** One key per source (kind, workflow, id), fields folded: hover lights every line it wrote. */
export const sourceKey = (o: Origin) => `${o.kind}:${o.workflow ?? ''}:${o.id}`;

export interface OriginView {
  key: string;
  /** Short label for the gutter. */
  label: string;
  /** Tooltip: kind word + full name + field. */
  title: string;
  /** Glyph (plain-text fallback), the icon to draw, and the hue token (on the icon only). */
  glyph: string;
  icon: OriginIcon;
  hue: string;
  origin: Origin;
}

/** What a gutter chip draws: an entity type, a block kind, or a shell icon (ui/Icon.tsx). */
export type OriginIcon = { entity: 'agent' | 'skill' | 'rule' | 'artifact' | 'script' | 'plugin' | 'workflow' } | { step: Step['kind'] } | { icon: IconName };
const KIND_ICON: Record<Origin['kind'], OriginIcon> = {
  step: { step: 'agent' },
  connection: { icon: 'arrow' },
  workflow: { entity: 'workflow' },
  agent: { entity: 'agent' },
  skill: { entity: 'skill' },
  rule: { entity: 'rule' },
  artifact: { entity: 'artifact' },
  script: { entity: 'script' },
  plugin: { entity: 'plugin' },
  param: { icon: 'settings' },
  harness: { icon: 'package' },
  kit: { icon: 'fileConfig' },
  compiler: { icon: 'compile' },
};
const KIND_META: Record<Origin['kind'], { glyph: string; hue: string; word: string }> = {
  step: { glyph: '▣', hue: 'var(--fg-2)', word: 'Block' },
  connection: { glyph: '→', hue: 'var(--wire-strong)', word: 'Connection' },
  workflow: { glyph: '⧉', hue: 'var(--t-workflow)', word: 'Workflow' },
  agent: { glyph: '◉', hue: 'var(--t-agent)', word: 'Agent' },
  skill: { glyph: '✦', hue: 'var(--t-skill)', word: 'Skill' },
  rule: { glyph: '§', hue: 'var(--t-rules)', word: 'Rules' },
  artifact: { glyph: '▤', hue: 'var(--t-artifact)', word: 'Artifact type' },
  script: { glyph: '›_', hue: 'var(--t-script)', word: 'Script' },
  plugin: { glyph: '⏚', hue: 'var(--t-plugin)', word: 'Plugin' },
  param: { glyph: '{}', hue: 'var(--fg-3)', word: 'Param' },
  harness: { glyph: '⌂', hue: 'var(--fg-3)', word: 'Harness' },
  kit: { glyph: '⚙', hue: 'var(--fg-3)', word: 'Kit' },
  compiler: { glyph: '·', hue: 'var(--fg-3)', word: 'Compiler' },
};
const STEP_GLYPH: Record<string, string> = { trigger: '▶', agent: '◉', script: '›_', check: '›?', gate: '◆', workflow: '⧉', end: '■' };

/** Label an origin with names from the doc (step and workflow names, connection ends). */
export function viewOrigin(o: Origin, doc: WorkflowFile): OriginView {
  const m = KIND_META[o.kind];
  const wf = o.workflow ? doc.workflows.find((w) => w.id === o.workflow) : undefined;
  let label = o.id;
  let glyph = m.glyph;
  let icon = KIND_ICON[o.kind];
  let hue = m.hue;
  if (o.kind === 'step') {
    const s = wf?.steps.find((x) => x.id === o.id);
    label = s?.name ?? o.id;
    glyph = STEP_GLYPH[s?.kind ?? ''] ?? m.glyph;
    if (s) icon = { step: s.kind };
    if (s?.kind === 'agent') hue = 'var(--t-agent)';
  } else if (o.kind === 'connection') {
    const c = wf?.connections.find((x) => x.id === o.id);
    const nm = (id?: Slug) => wf?.steps.find((x) => x.id === id)?.name ?? id ?? '?';
    if (c) label = c.kind === 'loop' ? `back to ${nm(c.to.step)}` : `${nm(c.from.step)} → ${nm(c.to.step)}`;
    if (c?.kind === 'loop') {
      glyph = '↺';
      icon = { icon: 'loop' };
    }
  } else if (o.kind === 'workflow') label = wf?.name ?? o.id;
  else if (o.kind === 'kit') label = 'kit';
  else if (o.kind === 'compiler') label = 'compiler';
  else if (o.kind === 'harness') label = doc.harness.name;
  const field = o.field ? ` · ${o.field}` : '';
  return { key: sourceKey(o), label, title: `${m.word} ${label}${field}`, glyph, icon, hue, origin: o };
}

/** The icon a compiled file wears in the tree: the entity it carries (agent file, skill, rule,
 *  artifact type, script, a block's job, the workflow source), a settings file, or a plain file. */
export function fileIcon(path: string): OriginIcon {
  const p = path.toLowerCase();
  if (/(^|\/)agents\/[^/]+\.md$/.test(p)) return { entity: 'agent' };
  if (/(^|\/)skills\//.test(p)) return { entity: 'skill' };
  if (/(^|\/)rules\//.test(p)) return { entity: 'rule' };
  if (/(^|\/)artifacts\//.test(p)) return { entity: 'artifact' };
  if (/(^|\/)jobs\//.test(p)) return { step: 'agent' };
  if (/(^|\/)(scripts|bin)\//.test(p) || /\.(sh|mjs|js|py)$/.test(p)) return { entity: 'script' };
  if (/(^|\/)(harness|workflow)(\.[a-z0-9]+)?\.json$/.test(p)) return { entity: 'workflow' };
  if (/\.(json|env|toml|ya?ml|lines)$|(^|\/)\.?gitignore|lock/.test(p)) return { icon: 'fileConfig' };
  return { icon: 'file' };
}

/** Is this origin the given block (or a connection leaving / entering it)? */
export function originIsStep(o: Origin, sel: { workflow: Slug; step: Slug } | null): boolean {
  if (!sel) return false;
  return o.kind === 'step' && o.id === sel.step && o.workflow === sel.workflow;
}

/** Harness paths of the files a block wrote at least one line of. */
export function filesOfStep(tree: FileTree, sel: { workflow: Slug; step: Slug } | null): Set<string> {
  if (!sel) return new Set();
  return new Set(tree.files.filter((f) => f.sources.some((o) => originIsStep(o, sel))).map((f) => f.path));
}

/* ───────── line diff ───────── */

export type DiffLine = { op: ' ' | '+' | '-'; text: string; a?: number; b?: number };

/** Line diff (LCS). Files whose product of line counts is huge fall back to remove-all / add-all. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a[a.length - 1] === '') a.pop();
  if (b[b.length - 1] === '') b.pop();
  // trim the common head and tail first (most edits are small)
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const A = a.slice(s, a.length - e);
  const B = b.slice(s, b.length - e);
  const out: DiffLine[] = [];
  for (let i = 0; i < s; i++) out.push({ op: ' ', text: a[i]!, a: i + 1, b: i + 1 });
  if (A.length * B.length > 4_000_000) {
    A.forEach((t, i) => out.push({ op: '-', text: t, a: s + i + 1 }));
    B.forEach((t, j) => out.push({ op: '+', text: t, b: s + j + 1 }));
  } else {
    const n = A.length;
    const m = B.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = A[i] === B[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) {
        out.push({ op: ' ', text: A[i]!, a: s + i + 1, b: s + j + 1 });
        i++;
        j++;
      } else if (i < n && (j >= m || L[i + 1]![j]! >= L[i]![j + 1]!)) {
        out.push({ op: '-', text: A[i]!, a: s + i + 1 });
        i++;
      } else {
        out.push({ op: '+', text: B[j]!, b: s + j + 1 });
        j++;
      }
    }
  }
  for (let k = e; k > 0; k--) out.push({ op: ' ', text: a[a.length - k]!, a: a.length - k + 1, b: b.length - k + 1 });
  return out;
}

export { diffTrees, type TreeDiff };

/** Short hash for display: the first 8 hex characters. */
export const shortHash = (h: string) => h.slice(0, 8);

/** Words for a file policy (where and how it lands). */
export const POLICY_WORD: Record<FileEntry['policy'], { word: string; hint: string }> = {
  managed: { word: 'updated by FlowBench', hint: 'Re-dressing updates it; if you edited it, your edit is merged' },
  once: { word: 'written once', hint: 'Yours after the first dress: never touched again' },
  'json-merge': { word: 'merged into settings', hint: 'Lists are unioned; your values are never changed' },
  'md-block': { word: 'a block in your file', hint: 'Replaces only the text between the FlowBench markers; the rest of the file is yours' },
  lines: { word: 'lines appended', hint: 'Lines added to your file if they are not there yet' },
  'harness-only': { word: 'harness only', hint: 'Stays in the harness; not copied into the repo' },
};
