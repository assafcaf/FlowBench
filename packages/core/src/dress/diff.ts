import type { FileEntry, FileTree } from '@flowbench/schema';

export type TreeChange = 'added' | 'changed' | 'removed';

export interface TreeDiffEntry {
  /** Harness path. */
  path: string;
  /** Target path, for payload files. */
  target?: string;
  change: TreeChange;
  /** Terraform-style marker: + added, ~ changed, - removed. */
  mark: '+' | '~' | '-';
  /** sha256 before / after (absent on the missing side). */
  before?: string;
  after?: string;
  /** True when only the executable bit changed. */
  modeOnly?: boolean;
}

export interface TreeDiff {
  /** Changed files only, sorted by path. */
  entries: TreeDiffEntry[];
  summary: { added: number; changed: number; removed: number; unchanged: number };
  /** Same tree (same files, contents and modes). */
  same: boolean;
}

const MARK = { added: '+', changed: '~', removed: '-' } as const;

/** File-level diff of two compiled trees (`before` undefined = everything is new). */
export function diffTrees(before: FileTree | undefined, after: FileTree): TreeDiff {
  const a = new Map((before?.files ?? []).map((f) => [f.path, f]));
  const b = new Map(after.files.map((f) => [f.path, f]));
  const entries: TreeDiffEntry[] = [];
  const summary = { added: 0, changed: 0, removed: 0, unchanged: 0 };
  const push = (change: TreeChange, f: FileEntry, extra: Partial<TreeDiffEntry>) => {
    summary[change]++;
    entries.push({ path: f.path, ...(f.target ? { target: f.target } : {}), change, mark: MARK[change], ...extra });
  };
  for (const [path, nf] of b) {
    const of = a.get(path);
    if (!of) push('added', nf, { after: nf.sha256 });
    else if (of.sha256 !== nf.sha256 || of.executable !== nf.executable)
      push('changed', nf, { before: of.sha256, after: nf.sha256, ...(of.sha256 === nf.sha256 ? { modeOnly: true } : {}) });
    else summary.unchanged++;
  }
  for (const [path, of] of a) if (!b.has(path)) push('removed', of, { before: of.sha256 });
  entries.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  return { entries, summary, same: entries.length === 0 };
}
