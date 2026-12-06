/**
 * The Run dialog's pure parts (design-2 §1): why Run cannot run, each repo row's state, the
 * primary's label, the file folds and the stage rows while a launch runs.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import type { IconName } from '../ui/icons';
import { wfOf } from '../store/ops';
import { isStarted } from '../shell/wfTree';
import type { LaunchPlan, LaunchStage, LaunchStep, RunFolder, StageState } from './api';
import { nameOf } from '../store/names';
import { versionBlocker } from '../validate/diagnostics';

/** Why Run cannot run now, in words (undefined: it can). Checked in this order. */
export function runBlocker(o: { offline?: boolean; version?: { n: number; doc: WorkflowFile }; workflow: Slug }): string | undefined {
  if (o.offline) return 'The runs service does not answer. Check that FlowBench is running';
  if (!o.version || !wfOf(o.version.doc, o.workflow)) return 'Save a version to run it';
  if (!isStarted(o.version.doc, o.workflow)) return 'Add a Trigger to run it';
  // The same words Save version said (QA phase 6): a to-do is quoted, never called an error.
  return versionBlocker(o.version.n, o.version.doc);
}

/** The button's tooltip: what it runs (the saved version), and what a draft leaves out. */
export const runTitle = (n: number, draftChanges: number | undefined): string =>
  draftChanges === undefined
    ? `Runs v${n}, the saved version`
    : `Runs v${n}, the saved version. Your draft's ${draftChanges} change${draftChanges === 1 ? ' is' : 's are'} not in it.`;

/* ───────── pure parts of the dialog ───────── */

/** A folder row's one state (design-2 §1.2): glyph + words, and whether it can be picked. */
export interface FolderState {
  icon: IconName;
  text: string;
  ok: boolean;
  /** One press that clears the block: the button's label and what the server does. */
  fix?: { label: string; action: 'switch' | 'undress' | 'init' | 'stash' };
}

/** "2 runs open here" when unfinished runs are in the folder; each run has its own worktree, so a new one still starts. */
export const openNote = (f: Pick<RunFolder, 'open'>): string | undefined => (f.open ? `${f.open.count} run${f.open.count === 1 ? '' : 's'} open here` : undefined);

/** The checkout is on a branch fb.sh made for a run: the dress would commit onto that run. */
export const onRunBranch = (f: Pick<RunFolder, 'git'>): boolean => !!f.git?.branch?.startsWith('flowbench/');

export function folderState(f: RunFolder, harness: { name: string; hash?: string }): FolderState {
  // a worktree or submodule whose repository is elsewhere: making it a repository would be wrong
  if (f.git && !f.git.repo && f.git.outside !== undefined) return { icon: 'error', text: 'Can\'t run here · a worktree or submodule, its repository is outside this folder', ok: false };
  if (f.git && !f.git.repo) return { icon: 'error', text: 'Not a git repository yet', ok: false, fix: { label: 'Make it a git repository', action: 'init' } };
  if (onRunBranch(f))
    return f.git.dirty
      ? { icon: 'error', text: `On the run branch ${f.git.branch}, with changes not committed`, ok: false, fix: { label: 'Set them aside', action: 'stash' } }
      : { icon: 'error', text: `On the run branch ${f.git.branch} · a new run starts from your own branch`, ok: false, fix: { label: `Switch to ${f.git.base ?? 'main'}`, action: 'switch' } };
  const h = f.harness;
  const open = openNote(f);
  const ok = (icon: IconName, text: string): FolderState => ({ icon, text: open ? `${text} · ${open}` : text, ok: true });
  if (!h) return ok('add', 'Not dressed · will dress');
  // removing it commits only its own files, so changes of yours elsewhere do not stand in the way
  if (h.name !== harness.name) return { icon: 'error', text: `Dressed with another harness “${h.name}”`, ok: false, fix: { label: `Remove “${h.name}”`, action: 'undress' } };
  if (harness.hash && h.hash === harness.hash) return ok('check', 'Dressed with this harness');
  return ok('retry', `Dressed with ${h.version} · will update`);
}

/** Why a new repository's name cannot be used (undefined: it can): the server's own rule (contracts). */
export { repoNameProblem } from '@flowbench/contracts';

/** The settings the plan asks for that are still empty. */
export const settingsMissing = (plan: Pick<LaunchPlan, 'settings'> | undefined, values: Record<string, string>): string[] =>
  (plan?.settings ?? []).filter((x) => !(values[x.name] ?? x.hint ?? '').trim()).map((x) => x.name);

/** This project's recent repos first, then the ones that can be picked, each by name. */
export const folderOrder = (fs: RunFolder[], ok: (f: RunFolder) => boolean): RunFolder[] =>
  [...fs].sort((a, b) => Number(!!b.recent) - Number(!!a.recent) || Number(ok(b)) - Number(ok(a)) || a.name.localeCompare(b.name));

/** The repository the dialog picks for you: the one just asked for, else this project's most
 *  recent, else the only one that can be used (a first run with one repository needs no click). */
export function defaultFolder(fs: RunFolder[], ok: (f: RunFolder) => boolean, want?: string): string | undefined {
  const usable = fs.filter(ok);
  return (usable.find((f) => f.path === want) ?? usable.find((f) => f.recent) ?? (usable.length === 1 ? usable[0] : undefined))?.path;
}

/** The primary's label says what pressing it does. */
export function primaryLabel(plan: Pick<LaunchPlan, 'ok' | 'files' | 'commit'> | undefined): string {
  if (!plan || !plan.ok) return 'Look again';
  if (plan.files.length) return 'Dress, commit and run';
  if (plan.commit) return 'Commit and run';
  return 'Run';
}

export const ACTION_WORD: Record<LaunchPlan['files'][number]['action'], string> = { create: 'New', update: 'Changed', merge: 'Merged', delete: 'Removed' };

/** The files the confirm lists: the first `max`, the rest folded under "and n more". */
export function fileFold<T>(files: T[], max = 8): { shown: T[]; more: T[] } {
  return files.length <= max ? { shown: files, more: [] } : { shown: files.slice(0, max), more: files.slice(max) };
}

/** The commit's paths the file list does not name (the lock, .flowbench/base/…). */
export const commitExtra = (plan: Pick<LaunchPlan, 'files' | 'commit'>): string[] => {
  const named = new Set(plan.files.map((f) => f.path));
  return (plan.commit?.paths ?? []).filter((p) => !named.has(p));
};

export const STAGE_WORD: Record<LaunchStage, string> = { compile: 'Compile', check: 'Check', dress: 'Dress', commit: 'Commit', preflight: 'Preflight', start: 'Start' };
export const STATE_SHOW: Record<StageState, { icon: IconName; word: string }> = {
  todo: { icon: 'todo', word: 'Not yet' },
  running: { icon: 'running', word: 'Running' },
  done: { icon: 'check', word: 'Done' },
  skip: { icon: 'blocked', word: 'Skipped' },
  failed: { icon: 'error', word: 'Failed' },
};

/**
 * The rows while a launch runs: the plan's stages start over (a skip stays a skip), what the
 * stream said replaces them stage by stage, and until a stage says it runs, the first one not
 * done is the running one (launch starts at once, and no spinner goes without its stage).
 */
export function liveSteps(plan: LaunchStep[], heard: LaunchStep[] | undefined): LaunchStep[] {
  const by = new Map((heard ?? []).map((s) => [s.stage, s]));
  const rows = plan.map((s) => by.get(s.stage) ?? { ...s, state: s.state === 'skip' ? ('skip' as const) : ('todo' as const) });
  if (!rows.some((s) => s.state === 'running' || s.state === 'failed')) {
    const i = rows.findIndex((s) => s.state === 'todo');
    if (i >= 0) rows[i] = { ...rows[i]!, state: 'running' };
  }
  return rows;
}

/** The workflow's commands in the saved version: "/<namespace><command>" for each started Trigger, with its inputs. */
export function commandsOf(
  doc: WorkflowFile,
  workflow: Slug,
): Array<{
  command: string;
  name: string;
  inputs: Array<{ port: string; label: string }>;
}> {
  const ns = doc.harness.namespace ?? '';
  return (wfOf(doc, workflow)?.steps ?? []).flatMap((s) =>
    s.kind === 'trigger' && s.on !== 'called'
      ? [
          {
            command: `/${ns}${s.command ?? s.id}`,
            name: nameOf(doc, workflow, s.id),
            inputs: (s.outputs ?? []).map((p) => ({
              port: p.name,
              label: p.artifact ?? p.name,
            })),
          },
        ]
      : [],
  );
}
