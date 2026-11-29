/** Dress planning in the browser: a TargetSnapshot from a folder picked read-only (Chromium) or a
 *  sample repo, a pasted `flowbench dress --dry-run --json` plan, the plan's display order and the
 *  branch + PR text for applying it. planDress itself is core's; nothing here writes a repo. */
import { normalizeLock, CLAUDE_MD_PATH, GITIGNORE_PATH, LEGACY_BASE_DIR, LEGACY_BASE_DIR_03, LEGACY_LOCK_PATH, LOCK_PATH, SETTINGS_PATH, basePath, extraPathsToRead, planDress } from '@flowbench/core';
import type { DressAction, DressLock, DressOptions, DressPlan, DressStep, FileTree, TargetSnapshot } from '@flowbench/schema';

/** Every target path the planner may look at for this harness and an optional previous lock. */
export function pathsToRead(tree: FileTree, lock?: DressLock): string[] {
  const s = new Set<string>(extraPathsToRead(lock));
  for (const f of tree.files) if (f.target) s.add(f.target);
  for (const f of lock?.files ?? []) s.add(f.path);
  return [...s].sort();
}

/** Minimal read-only directory API (File System Access); a fake in tests. */
export interface DirLike {
  kind: 'directory';
  name: string;
  getDirectoryHandle(name: string): Promise<DirLike>;
  getFileHandle(name: string): Promise<{ getFile(): Promise<{ text(): Promise<string> }> }>;
}

async function readText(root: DirLike, path: string): Promise<string | undefined> {
  const parts = path.split('/');
  try {
    let d = root;
    for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p);
    const fh = await d.getFileHandle(parts[parts.length - 1]!);
    return await (await fh.getFile()).text();
  } catch {
    return undefined;
  }
}
async function exists(root: DirLike, name: string): Promise<boolean> {
  try {
    await root.getDirectoryHandle(name);
    return true;
  } catch {
    try {
      await root.getFileHandle(name); // a worktree's .git is a file
      return true;
    } catch {
      return false;
    }
  }
}

function parseLock(text: string | undefined): DressLock | undefined {
  if (!text) return undefined;
  try {
    const v = JSON.parse(text) as DressLock;
    // v1 (Claude only) and v2 (several targets, merges) both read as v2.
    return v && typeof v === 'object' && v.harness && Array.isArray(v.files) ? normalizeLock(v) : undefined;
  } catch {
    return undefined;
  }
}

/** Read what the planner needs from a picked folder. The browser cannot run git, so uncommitted
 *  changes are not known here (the CLI checks them before it writes). */
export async function snapshotFromDir(root: DirLike, tree: FileTree): Promise<TargetSnapshot> {
  let lockPath = LOCK_PATH;
  let lock = parseLock(await readText(root, LOCK_PATH));
  if (!lock) {
    lock = parseLock(await readText(root, LEGACY_LOCK_PATH));
    if (lock) lockPath = LEGACY_LOCK_PATH;
  }
  const files: Record<string, string> = {};
  const base: Record<string, string> = {};
  for (const p of pathsToRead(tree, lock)) {
    const t = await readText(root, p);
    if (t !== undefined) files[p] = t;
  }
  for (const f of lock?.files ?? []) {
    const t = (await readText(root, basePath(f.path))) ?? (await readText(root, LEGACY_BASE_DIR_03 + f.path + '.base')) ?? (await readText(root, LEGACY_BASE_DIR + f.path));
    if (t !== undefined) base[f.path] = t;
  }
  return { ...(lock ? { lock, lockPath } : {}), files, base, git: { isRepo: await exists(root, '.git'), dirtyPaths: [] } };
}

/** A small repo that already has its own settings, CLAUDE.md, .gitignore and an agent of its own
 *  named like one of ours: shows merges, appends and a conflict without picking a folder. */
export function sampleSnapshot(tree: FileTree): TargetSnapshot {
  const agent = tree.files.find((f) => f.target?.startsWith('.claude/agents/'))?.target;
  return {
    files: {
      [SETTINGS_PATH]: JSON.stringify({ permissions: { allow: ['Bash(npm test)'] }, model: 'sonnet' }, null, 2) + '\n',
      [CLAUDE_MD_PATH]: '# my-service\n\nRun `npm test` before you push.\n',
      [GITIGNORE_PATH]: 'node_modules/\ndist/\n',
      ...(agent ? { [agent]: '---\nname: ' + agent.split('/').pop()!.replace(/\.md$/, '') + '\ndescription: Our own reviewer\n---\nReview the diff.\n' } : {}),
    },
    base: {},
    git: { isRepo: true, dirtyPaths: [] },
  };
}

export const planFor = (tree: FileTree, target: TargetSnapshot, opts: DressOptions = {}): DressPlan => planDress(tree, target, { dryRun: true, ...opts });

/** A pasted `--json` plan (the DressPlan itself, or wrapped as {plan}). */
export function parsePlan(text: string): { ok: true; plan: DressPlan } | { ok: false; message: string } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, message: 'That is not JSON. Paste the output of the dry run with --json.' };
  }
  const p = (v && typeof v === 'object' && 'plan' in v ? (v as { plan: unknown }).plan : v) as Partial<DressPlan> | null;
  if (!p || typeof p !== 'object' || !Array.isArray(p.steps) || !p.harness || typeof p.harness.hash !== 'string')
    return { ok: false, message: 'This JSON is not a dress plan: it has no steps or harness. Paste the output of `flowbench dress … --dry-run --json`.' };
  const summary = (p.summary ?? {}) as Record<DressAction, number>;
  for (const s of p.steps) summary[s.action] = summary[s.action] ?? 0;
  return { ok: true, plan: { blockers: [], ...p, summary } as DressPlan };
}

/* ───────── display ───────── */

export type Tone = 'done' | 'running' | 'needs' | 'failed' | 'quiet';
/** `glyph` is the plan's diff mark (Terraform style, ASCII, read in a mono gutter): + ~ - -/+ = ! */
export const ACTION: Record<DressAction, { word: string; glyph: string; tone: Tone; order: number }> = {
  conflict: { word: 'Conflict', glyph: '!', tone: 'failed', order: 0 },
  backup: { word: 'Back up + replace', glyph: '-/+', tone: 'needs', order: 1 },
  orphan: { word: 'No longer ours · kept', glyph: '·', tone: 'quiet', order: 2 },
  create: { word: 'Create', glyph: '+', tone: 'done', order: 3 },
  update: { word: 'Update', glyph: '~', tone: 'running', order: 4 },
  merge: { word: 'Update · merged', glyph: '~', tone: 'running', order: 5 },
  delete: { word: 'Delete', glyph: '-', tone: 'failed', order: 6 },
  keep: { word: 'Keep · yours', glyph: '=', tone: 'quiet', order: 7 },
  skip: { word: 'Same', glyph: '=', tone: 'quiet', order: 8 },
};

export const orderSteps = (steps: DressStep[]) => [...steps].sort((a, b) => ACTION[a.action].order - ACTION[b.action].order || (a.path < b.path ? -1 : 1));

/** Writes something when applied. */
export const writes = (s: DressStep) => s.action !== 'keep' && s.action !== 'skip' && s.action !== 'orphan' && s.action !== 'conflict';

/** The branch to dress on: harness name, version and short hash, so two different harnesses with
 *  one version number never share a branch. */
export const branchName = (plan: DressPlan) => `flowbench/${plan.harness.name}-${plan.harness.version}-${plan.harness.hash.slice(0, 8)}`;

/** A PR description listing what the dress changes. */
export function prText(plan: DressPlan, undo: string): string {
  const { name, version, hash } = plan.harness;
  const head = plan.previous ? `Upgrade the ${name} harness from ${plan.previous.version} to ${version}` : `Dress this repo with the ${name} harness ${version}`;
  const groups: Array<[string, DressAction[]]> = [
    ['Added', ['create']],
    ['Updated', ['update', 'merge', 'backup']],
    ['Removed', ['delete']],
    ['Left as you had them', ['keep', 'orphan']],
    ['Conflicts to resolve', ['conflict']],
  ];
  const out = [`## ${head}`, '', `Harness tree hash \`${hash.slice(0, 12)}\`. Written by \`flowbench dress --apply\`; \`.flowbench/lock.json\` records it.`];
  const grants = consequences(plan);
  if (grants.length) out.push('', '### What this harness can do in the repo', ...grants.map((g) => `- **${g.title}:** ${g.items.map((i) => `\`${i.text}\``).join(', ')}`));
  for (const [title, acts] of groups) {
    const rows = orderSteps(plan.steps.filter((s) => acts.includes(s.action)));
    if (!rows.length) continue;
    out.push('', `### ${title} (${rows.length})`, ...rows.map((s) => `- \`${s.path}\`${s.action === 'merge' || s.action === 'backup' || s.action === 'conflict' || s.action === 'orphan' ? ` (${s.reason})` : ''}`));
  }
  out.push('', `Undo with \`${undo}\``);
  return out.join('\n') + '\n';
}

/** The plan's one line, Terraform style: "23 to create, 3 to update, 1 conflict". */
export function planLine(plan: DressPlan): string {
  const n = (a: DressAction) => plan.summary[a] ?? 0;
  const parts = [`${n('create')} to create`, `${n('update') + n('merge') + n('backup')} to update`];
  if (n('delete')) parts.push(`${n('delete')} to remove`);
  parts.push(`${n('conflict')} conflict${n('conflict') === 1 ? '' : 's'}`);
  return parts.join(', ');
}

/** Files the plan looks at in the repo (each one row): the same count as Compile's "in your repo". */
export const repoFileCount = (plan: DressPlan) => plan.steps.length;

/* ───────── consequences: what the harness may do in the repo ───────── */

export interface Consequence {
  key: 'grants' | 'blocks' | 'asks' | 'hooks' | 'exec';
  title: string;
  items: Array<{ text: string; path: string }>;
}

const parseJson = (t: string | undefined): unknown => {
  if (t === undefined) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
};
const listAt = (v: unknown, ...keys: string[]): string[] => {
  let cur = v;
  for (const k of keys) cur = cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>)[k] : undefined;
  return Array.isArray(cur) ? cur.filter((x): x is string => typeof x === 'string') : [];
};
const hookEvents = (v: unknown): Array<{ event: string; matcher?: string }> => {
  const h = v && typeof v === 'object' ? (v as Record<string, unknown>).hooks : undefined;
  if (!h || typeof h !== 'object') return [];
  return Object.entries(h as Record<string, unknown>).flatMap(([event, arr]) => (Array.isArray(arr) ? arr.map((x) => ({ event, matcher: (x as { matcher?: string })?.matcher })) : []));
};
/** "Bash(git commit *)" → "git commit *"; other tools keep their name. */
const ruleWord = (r: string) => r.replace(/^Bash\((.*)\)$/, '$1');

/** Hooks in an agent file's frontmatter: `hooks:` → event names and matchers. */
function frontmatterHooks(md: string): Array<{ event: string; matcher?: string }> {
  const m = /^---\n([\s\S]*?)\n---/.exec(md);
  if (!m) return [];
  const out: Array<{ event: string; matcher?: string }> = [];
  let inHooks = false;
  let event: string | undefined;
  for (const line of m[1]!.split('\n')) {
    if (/^hooks:\s*$/.test(line)) {
      inHooks = true;
      continue;
    }
    if (!inHooks) continue;
    if (/^\S/.test(line)) break;
    const ev = /^ {2}([A-Za-z]+):\s*$/.exec(line);
    if (ev) event = ev[1];
    const mt = /^\s*- matcher:\s*(.+)$/.exec(line);
    if (mt && event) out.push({ event, matcher: mt[1]!.trim() });
  }
  return out;
}

/**
 * What applying the plan lets the harness do, as its own rows (devtools-dx F4): new allow, ask and
 * deny rules in settings, hooks (settings and per agent), and scripts written executable. `yours`
 * holds the repo's files when known, so rules you already have are not counted as new.
 */
export function consequences(plan: DressPlan, yours: Record<string, string> = {}): Consequence[] {
  const out: Consequence[] = [];
  const add = (key: Consequence['key'], title: string, items: Consequence['items']) => items.length && out.push({ key, title, items });
  const written = plan.steps.filter((s) => writes(s) && s.content !== undefined);
  const grants: Consequence['items'] = [];
  const blocks: Consequence['items'] = [];
  const asks: Consequence['items'] = [];
  const hooks: Consequence['items'] = [];
  for (const s of written) {
    if (s.policy === 'json-merge') {
      const after = parseJson(s.content);
      const before = parseJson(yours[s.path]);
      const fresh = (k: string) => listAt(after, 'permissions', k).filter((r) => !listAt(before, 'permissions', k).includes(r));
      grants.push(...fresh('allow').map((r) => ({ text: ruleWord(r), path: s.path })));
      asks.push(...fresh('ask').map((r) => ({ text: ruleWord(r), path: s.path })));
      blocks.push(...fresh('deny').map((r) => ({ text: ruleWord(r), path: s.path })));
      const had = new Set(hookEvents(before).map((h) => `${h.event}|${h.matcher ?? ''}`));
      hooks.push(...hookEvents(after).filter((h) => !had.has(`${h.event}|${h.matcher ?? ''}`)).map((h) => ({ text: `${h.event}${h.matcher ? ` on ${h.matcher}` : ''}`, path: s.path })));
    } else if (/^\.claude\/agents\/[^/]+\.md$/.test(s.path)) {
      const agent = s.path.split('/').pop()!.replace(/\.md$/, '');
      hooks.push(...frontmatterHooks(s.content!).map((h) => ({ text: `${agent}: ${h.event}${h.matcher ? ` on ${h.matcher}` : ''}`, path: s.path })));
    }
  }
  add('grants', 'Grants', grants);
  add('asks', 'Asks first', asks);
  add('blocks', 'Blocks', blocks);
  add('hooks', 'Hooks that run commands', hooks);
  add('exec', 'Runs as programs', written.filter((s) => s.executable).map((s) => ({ text: s.path, path: s.path })));
  return out;
}

/* ───────── a merged JSON file, as a merge (not a line diff) ───────── */

export type MergeLine = { text: string; ours: boolean };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The merged file, line by line as `JSON.stringify(after, null, 2)` writes it, each line marked
 * as ours (added by the dress) or yours (already in your file). Nothing is "removed": a merge never
 * removes. Undefined when either side is not JSON (then the line diff is shown).
 */
export function mergeLines(yours: string, after: string): MergeLine[] | undefined {
  const a = parseJson(after);
  const y = parseJson(yours);
  if (a === undefined || y === undefined) return undefined;
  const out: MergeLine[] = [];
  const walk = (v: unknown, mine: unknown, has: boolean, pad: string, head: string, comma: string) => {
    const ours = !has;
    if (Array.isArray(v) && v.length) {
      out.push({ text: `${pad}${head}[`, ours });
      v.forEach((x, i) => {
        const inYours = has && Array.isArray(mine) && mine.some((m) => same(m, x));
        walk(x, inYours ? x : undefined, inYours, pad + '  ', '', i < v.length - 1 ? ',' : '');
      });
      out.push({ text: `${pad}]${comma}`, ours });
    } else if (isObj(v) && Object.keys(v).length) {
      out.push({ text: `${pad}${head}{`, ours });
      const keys = Object.keys(v);
      keys.forEach((k, i) => {
        const inYours = has && isObj(mine) && Object.hasOwn(mine, k);
        walk(v[k], inYours ? (mine as Record<string, unknown>)[k] : undefined, inYours, pad + '  ', `${JSON.stringify(k)}: `, i < keys.length - 1 ? ',' : '');
      });
      out.push({ text: `${pad}}${comma}`, ours });
    } else out.push({ text: `${pad}${head}${JSON.stringify(v)}${comma}`, ours: ours || !same(v, mine) });
  };
  walk(a, y, true, '', '', '');
  return out;
}

/** One-line summary of a plan: counts of what changes, zeros left out. */
export function planSummary(plan: DressPlan): Array<{ action: DressAction; n: number }> {
  return (Object.keys(ACTION) as DressAction[]).map((a) => ({ action: a, n: plan.summary[a] ?? 0 })).filter((x) => x.n > 0).sort((a, b) => ACTION[a.action].order - ACTION[b.action].order);
}
