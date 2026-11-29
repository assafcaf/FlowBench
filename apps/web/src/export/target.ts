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
export const ACTION: Record<DressAction, { word: string; glyph: string; tone: Tone; order: number }> = {
  conflict: { word: 'Conflict', glyph: '✗', tone: 'failed', order: 0 },
  backup: { word: 'Back up + replace', glyph: '⇢', tone: 'needs', order: 1 },
  orphan: { word: 'Orphan · kept', glyph: '!', tone: 'needs', order: 2 },
  create: { word: 'Create', glyph: '+', tone: 'done', order: 3 },
  update: { word: 'Update', glyph: '~', tone: 'running', order: 4 },
  merge: { word: 'Update · merged', glyph: '~', tone: 'running', order: 5 },
  delete: { word: 'Delete', glyph: '−', tone: 'failed', order: 6 },
  keep: { word: 'Keep · yours', glyph: '=', tone: 'quiet', order: 7 },
  skip: { word: 'Same', glyph: '=', tone: 'quiet', order: 8 },
};

export const orderSteps = (steps: DressStep[]) => [...steps].sort((a, b) => ACTION[a.action].order - ACTION[b.action].order || (a.path < b.path ? -1 : 1));

/** Writes something when applied. */
export const writes = (s: DressStep) => s.action !== 'keep' && s.action !== 'skip' && s.action !== 'orphan' && s.action !== 'conflict';

export const branchName = (plan: DressPlan) => `flowbench/${plan.harness.name}-${plan.harness.version}`;

/** A PR description listing what the dress changes. */
export function prText(plan: DressPlan): string {
  const { name, version, hash } = plan.harness;
  const head = plan.previous ? `Upgrade the ${name} harness from ${plan.previous.version} to ${version}` : `Dress this repo with the ${name} harness ${version}`;
  const groups: Array<[string, DressAction[]]> = [
    ['Added', ['create']],
    ['Updated', ['update', 'merge', 'backup']],
    ['Removed', ['delete']],
    ['Left as you had them', ['keep', 'orphan']],
    ['Conflicts to resolve', ['conflict']],
  ];
  const out = [`## ${head}`, '', `Harness tree hash \`${hash.slice(0, 12)}\`. Written by \`flowbench dress\`; \`.flowbench/lock.json\` records it.`];
  for (const [title, acts] of groups) {
    const rows = orderSteps(plan.steps.filter((s) => acts.includes(s.action)));
    if (!rows.length) continue;
    out.push('', `### ${title} (${rows.length})`, ...rows.map((s) => `- \`${s.path}\`${s.action === 'merge' || s.action === 'backup' || s.action === 'conflict' || s.action === 'orphan' ? ` (${s.reason})` : ''}`));
  }
  out.push('', 'Undo with `flowbench undress .`');
  return out.join('\n') + '\n';
}

/** One-line summary of a plan: counts of what changes, zeros left out. */
export function planSummary(plan: DressPlan): Array<{ action: DressAction; n: number }> {
  return (Object.keys(ACTION) as DressAction[]).map((a) => ({ action: a, n: plan.summary[a] ?? 0 })).filter((x) => x.n > 0).sort((a, b) => ACTION[a.action].order - ACTION[b.action].order);
}
