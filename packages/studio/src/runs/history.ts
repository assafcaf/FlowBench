/**
 * Run history (docs/runs-history.md): a title and a number per run so a past run can be named,
 * a search over everything a run said and was told, and what Delete removes from the repo.
 *
 * Pure parts (title, numbering, query, match, branch ownership) are tested on their own; the git
 * parts read the repo with `git` and never touch a branch unless asked to.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { Manifest } from '@flowbench/schema';
import { runDirOf } from './fb.js';
import { git } from './git.js';
import type { DeletePlan, RunRecord, RunState, RunSummary } from './types.js';

/* ───────── title and number ───────── */

export const TITLE_MAX = 64;
const INPUT_MAX = 8 * 1024;

/** Openings that say nothing about the work ("I need a way to …", "Please …", "Can you …"). */
const FILLER = /^(?:(?:hi|hey|hello)[,!.]?\s+)?(?:please\s+|pls\s+)?(?:(?:i|we)\s+(?:need|want|would like|'d like)\s+(?:a\s+way\s+|you\s+)?to\s+|(?:can|could|would)\s+you\s+(?:please\s+)?|let'?s\s+|help\s+me\s+|i\s+need\s+|we\s+need\s+)/i;

/**
 * A run's title, worked out from what you asked, with no model: the first line of its first input
 * with words in it, markdown marks and filler openings dropped, cut at the end of its first clause
 * or at a word, never mid-word. The whole request stays on the run.
 */
export function runTitle(inputs: Record<string, string> | undefined): string | undefined {
  for (const v of Object.values(inputs ?? {})) {
    for (const raw of String(v).split(/\r?\n/)) {
      let l = raw
        .replace(/^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)*/, '')
        .replace(/[*_`]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!/[\p{L}\p{N}]/u.test(l)) continue;
      if (/^(title|ticket|task|spec)\s*:?$/i.test(l)) continue;
      const bare = l.replace(FILLER, '');
      if (/[\p{L}\p{N}]/u.test(bare) && bare.length >= 8) l = bare.charAt(0).toUpperCase() + bare.slice(1);
      // one sentence; then its first clause when the clause says enough
      l = l.replace(/^(.{12,}?[.!?])\s.*$/, '$1').replace(/[.!]$/, '');
      const clause = l.match(/^(.{20,}?)(?:,|;|:|\s[-–—]\s)\s/);
      if (clause && l.length > TITLE_MAX) l = clause[1]!;
      if (l.length <= TITLE_MAX) return l;
      const cut = l.slice(0, TITLE_MAX - 1);
      const at = cut.lastIndexOf(' ');
      return `${(at > TITLE_MAX / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
    }
  }
  return undefined;
}

/** What you asked, whole: the first input with words in it, as you wrote it (the title is its summary). */
export function requestOf(inputs: Record<string, string> | undefined): string | undefined {
  return Object.values(inputs ?? {}).find((v) => /[\p{L}\p{N}]/u.test(v))?.trim();
}

/** The trigger's inputs of a run, read back from the run folder (records from before inputs were kept). */
export function readInputs(manifest: Manifest | undefined, r: Pick<RunRecord, 'folder' | 'runId' | 'command' | 'workflowId'>): Record<string, string> {
  const entry = manifest?.entries.find((e) => e.command === r.command && e.workflow === r.workflowId) ?? manifest?.entries.find((e) => e.command === r.command);
  const trig = manifest?.workflows.find((w) => w.id === entry?.workflow)?.steps.find((s) => s.id === entry?.trigger);
  const out: Record<string, string> = {};
  const dir = runDirOf(r.folder, r.runId);
  for (const p of trig?.outputs ?? []) {
    let rel = (p.path ?? `${p.port}.md`).replaceAll('{run}', r.runId).replace(/^\.\//, '');
    const pre = `.work/runs/${r.runId}/`;
    if (rel.startsWith(pre)) rel = rel.slice(pre.length);
    if (rel.split('/').includes('..')) continue;
    try {
      out[p.port] = readFileSync(join(dir, rel), 'utf8').slice(0, INPUT_MAX);
    } catch {
      /* gone */
    }
  }
  return out;
}

export const keepInputs = (inputs: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(inputs).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, (v as string).slice(0, INPUT_MAX)]));

/** Runs are numbered per project and workflow, in start order, like `#12`; a number is never reused. */
export const seriesOf = (r: Pick<RunRecord, 'project' | 'workflowId'>): string => `${r.project ?? ''}\u0000${r.workflowId}`;

/** Numbers the records that have none, after the highest number of their series. Returns the changed ones. */
export function number(records: RunRecord[]): RunRecord[] {
  const top = new Map<string, number>();
  for (const r of records) if (r.n) top.set(seriesOf(r), Math.max(top.get(seriesOf(r)) ?? 0, r.n));
  const changed: RunRecord[] = [];
  for (const r of [...records].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.rid.localeCompare(b.rid))) {
    if (r.n) continue;
    const n = (top.get(seriesOf(r)) ?? 0) + 1;
    top.set(seriesOf(r), n);
    r.n = n;
    changed.push(r);
  }
  return changed;
}

/* ───────── search ───────── */

export interface RunQuery {
  words: string[];
  is: RunState[];
  workflow: string[];
  repo: string[];
  branch: string[];
}

const STATE_WORDS: Record<string, RunState> = {
  running: 'running',
  working: 'running',
  'needs-you': 'needs-you',
  needs: 'needs-you',
  waiting: 'needs-you',
  stopped: 'stopped',
  paused: 'stopped',
  done: 'done',
  success: 'done',
  passed: 'done',
  failed: 'failed',
  failure: 'failed',
  abandoned: 'abandoned',
  cancelled: 'abandoned',
};

/** Free words and `is:` / `workflow:` / `repo:` / `branch:` tokens; values may be "quoted". */
export function parseQuery(q: string): RunQuery {
  const out: RunQuery = { words: [], is: [], workflow: [], repo: [], branch: [] };
  for (const m of String(q ?? '').matchAll(/(\w+):"([^"]*)"|(\w+):(\S+)|"([^"]*)"|(\S+)/g)) {
    const key = (m[1] ?? m[3])?.toLowerCase();
    const val = (m[2] ?? m[4] ?? m[5] ?? m[6] ?? '').trim();
    if (!val) continue;
    if (key === 'is' || key === 'state' || key === 'status') {
      const s = STATE_WORDS[val.toLowerCase()];
      if (s && !out.is.includes(s)) out.is.push(s);
    } else if (key === 'workflow' || key === 'repo' || key === 'branch') out[key].push(val.toLowerCase());
    else out.words.push((key ? `${key}:${val}` : val).toLowerCase());
  }
  return out;
}

export const isEmptyQuery = (q: RunQuery): boolean => !q.words.length && !q.is.length && !q.workflow.length && !q.repo.length && !q.branch.length;

/** Where a run matched the free words: shown under its row, so the reason it is listed is plain. */
export interface Match {
  where: string;
  text: string;
}

/** Text a run can be found by beyond its row: inputs, notes, answers and comments, the transcript. */
export interface DeepText {
  inputs?: Record<string, string>;
  asked?: string[];
  answers?: string[];
  transcript?: () => string[];
}

const snippet = (text: string, word: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  const i = flat.toLowerCase().indexOf(word);
  if (i < 0) return flat.slice(0, 90);
  const from = Math.max(0, i - 36);
  const to = Math.min(flat.length, i + word.length + 54);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to)}${to < flat.length ? '…' : ''}`;
};

/** Does a run answer the query? `undefined` = no; otherwise where the first deep word matched (if not on the row). */
export function matchRun(s: RunSummary, q: RunQuery, deep: DeepText = {}): { match?: Match } | undefined {
  if (q.is.length && !q.is.includes(s.state)) return undefined;
  const has = (v: string | undefined, want: string[]) => want.every((w) => (v ?? '').toLowerCase().includes(w));
  if (q.workflow.length && !has(s.workflow, q.workflow)) return undefined;
  if (q.repo.length && !has(s.folderName, q.repo)) return undefined;
  if (q.branch.length && !has(s.branch, q.branch)) return undefined;
  if (!q.words.length) return {};
  const row = [s.title, s.workflow, s.command, s.runId, s.rid, s.branch, s.folderName, s.current, s.note, s.n ? `#${s.n}` : undefined]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  let match: Match | undefined;
  let lines: string[] | undefined;
  for (const w of q.words) {
    if (row.includes(w)) continue;
    const input = Object.entries(deep.inputs ?? {}).find(([, v]) => v.toLowerCase().includes(w));
    if (input) {
      match ??= { where: 'Input', text: snippet(input[1], w) };
      continue;
    }
    const asked = deep.asked?.find((a) => a.toLowerCase().includes(w));
    if (asked) {
      match ??= { where: 'Asked you', text: snippet(asked, w) };
      continue;
    }
    const ans = deep.answers?.find((a) => a.toLowerCase().includes(w));
    if (ans) {
      match ??= { where: 'Your answer', text: snippet(ans, w) };
      continue;
    }
    lines ??= deep.transcript?.() ?? [];
    const said = lines.find((l) => l.toLowerCase().includes(w));
    if (said) {
      match ??= { where: 'Transcript', text: snippet(said, w) };
      continue;
    }
    return undefined;
  }
  return match ? { match } : {};
}

/* ───────── delete ───────── */

const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);

/**
 * The branches a run made: `flowbench/<runId>` and its agents' `flowbench/<runId>-<step>-<n>`.
 * A longer run id that starts with `<runId>-` (a second run in the same second: `<runId>-2`) owns its own.
 */
export function ownedBranches(runId: string, otherRunIds: string[], branches: string[]): string[] {
  const mine = `flowbench/${runId}`;
  const longer = otherRunIds.filter((o) => o !== runId && o.startsWith(`${runId}-`)).map((o) => `flowbench/${o}`);
  return branches
    .filter((b) => b === mine || b.startsWith(`${mine}-`))
    .filter((b) => !longer.some((l) => b === l || b.startsWith(`${l}-`)))
    // `<runId>-2…`: a run id's collision suffix is digits; an agent branch goes on with a step key
    .filter((b) => b === mine || !/^\d+(?:-|$)/.test(b.slice(mine.length + 1)))
    .sort();
}

const envOf = (file: string): Record<string, string> => {
  try {
    return Object.fromEntries(
      lines(readFileSync(file, 'utf8'))
        .map((l) => l.match(/^([A-Za-z_]+)=(.*)$/))
        .filter((m): m is RegExpMatchArray => !!m)
        .map((m) => [m[1]!, m[2]!]),
    );
  } catch {
    return {};
  }
};

const posix = (p: string) => p.split(sep).join('/');

/** What Delete would remove, read from the repo now. Nothing is changed. */
export function deletePlan(r: RunRecord, o: { working: boolean; folderName: string }): DeletePlan {
  const folder = r.folder;
  const runDir = runDirOf(folder, r.runId);
  const env = envOf(join(runDir, 'run.env'));
  const repo = git(folder, ['rev-parse', '--is-inside-work-tree']).stdout.trim() === 'true';
  const plan: DeletePlan = {
    rid: r.rid,
    runId: r.runId,
    folderName: o.folderName,
    ...(r.n ? { n: r.n } : {}),
    ...(o.working ? { blocked: 'The run is working. Stop it first, then delete it.' } : {}),
    runFiles: existsSync(runDir) ? posix(relative(folder, runDir)) : undefined,
    worktrees: [],
    branches: [],
  };
  if (!repo) return plan;
  const wtRoot = join(folder, '.work', 'wt', r.runId);
  // The run's own worktree (`run-start --worktree`: run.env `worktree=.work/run-wt/<id>`), when it has one.
  const runWt = join(folder, env.worktree ?? join('.work', 'run-wt', r.runId));
  const porcelain = git(folder, ['worktree', 'list', '--porcelain']).stdout.split(/\n\n+/);
  for (const block of porcelain) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) continue;
    const rel = relative(wtRoot, path);
    const own = relative(runWt, path) === '';
    if (!own && (rel.startsWith('..') || rel === '' || isAbsolute(rel))) continue;
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    const dirty = existsSync(path) ? lines(git(path, ['status', '--porcelain', '--untracked-files=all']).stdout).length : 0;
    plan.worktrees.push({ path: posix(relative(folder, path)), ...(branch ? { branch } : {}), dirty, ...(own ? { run: true as const } : {}) });
  }
  plan.worktrees.sort((a, b) => Number(!!a.run) - Number(!!b.run) || a.path.localeCompare(b.path));
  const all = lines(git(folder, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/flowbench/']).stdout);
  const otherIds = listRunIds(folder);
  const current = git(folder, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  const runBranch = env.branch ?? `flowbench/${r.runId}`;
  const base = env.base && env.base !== 'HEAD' ? env.base : undefined;
  for (const name of ownedBranches(r.runId, otherIds, all)) {
    const into = name === runBranch ? base : runBranch;
    const merged = into ? git(folder, ['merge-base', '--is-ancestor', name, into]).code === 0 : false;
    const up = git(folder, ['rev-parse', '--abbrev-ref', `${name}@{upstream}`]);
    const pushed = up.code === 0 && git(folder, ['rev-list', '--count', `${up.stdout.trim()}..${name}`]).stdout.trim() === '0';
    plan.branches.push({ name, ...(into ? { into } : {}), merged, pushed, ...(name === current ? { current: true as const } : {}) });
  }
  if (plan.branches.some((b) => b.current)) {
    const dirty = lines(git(folder, ['status', '--porcelain', '--untracked-files=all']).stdout).length;
    if (!base) plan.keepBranches = `${o.folderName} has ${current} checked out and the run did not record its base branch, so the branch stays.`;
    else if (dirty) plan.keepBranches = `${o.folderName} has ${current} checked out with ${dirty} uncommitted change${dirty > 1 ? 's' : ''}. Commit or stash them to delete its branches.`;
    else plan.switchTo = base.replace(/^origin\//, '');
  }
  return plan;
}

function listRunIds(folder: string): string[] {
  try {
    return readdirSync(join(folder, '.work', 'runs'));
  } catch {
    return [];
  }
}

export interface DeleteResult {
  removed: string[];
  kept: string[];
  errors: string[];
}

/** Removes what the plan lists; branches only with `branches`. Never force-deletes a branch it was not asked to. */
export function deleteOnDisk(r: RunRecord, plan: DeletePlan, o: { branches: boolean }): DeleteResult {
  const folder = r.folder;
  const res: DeleteResult = { removed: [], kept: [], errors: [] };
  for (const w of plan.worktrees) {
    const g = git(folder, ['worktree', 'remove', '--force', '--force', join(folder, w.path)]);
    if (g.code === 0) res.removed.push(w.path);
    else res.errors.push(`${w.path}: ${lines(g.stderr).at(-1) ?? 'git worktree remove failed'}`);
  }
  if (plan.worktrees.length) git(folder, ['worktree', 'prune']);
  const wtRoot = join(folder, '.work', 'wt', r.runId);
  if (existsSync(wtRoot)) rmSync(wtRoot, { recursive: true, force: true });
  const runWt = plan.worktrees.find((w) => w.run);
  if (runWt && existsSync(join(folder, runWt.path)) && !res.errors.some((e) => e.startsWith(runWt.path))) rmSync(join(folder, runWt.path), { recursive: true, force: true });
  if (plan.runFiles) {
    rmSync(runDirOf(folder, r.runId), { recursive: true, force: true });
    res.removed.push(plan.runFiles);
  }
  if (!o.branches || plan.keepBranches) {
    res.kept.push(...plan.branches.map((b) => b.name));
    return res;
  }
  if (plan.switchTo) {
    const co = git(folder, ['checkout', '-q', plan.switchTo]);
    if (co.code !== 0) {
      res.errors.push(`Could not check out ${plan.switchTo}: ${lines(co.stderr).at(-1) ?? ''}`);
      res.kept.push(...plan.branches.map((b) => b.name));
      return res;
    }
  }
  for (const b of plan.branches) {
    const d = git(folder, ['branch', '-D', b.name]);
    if (d.code === 0) res.removed.push(b.name);
    else {
      res.kept.push(b.name);
      res.errors.push(`${b.name}: ${lines(d.stderr).at(-1) ?? 'git branch -D failed'}`);
    }
  }
  return res;
}
