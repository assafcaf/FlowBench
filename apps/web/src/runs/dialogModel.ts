/**
 * The Run dialog's pure parts (design-2 §1): why Run cannot run, each repo row's state, the
 * primary's label, the file folds and the stage rows while a launch runs.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import type { IconName } from '../ui/icons';
import { wfOf } from '../store/ops';
import { isStarted } from '../shell/wfTree';
import type { FolderGit, LaunchAct, LaunchPlan, LaunchStage, LaunchStep, ListedFolder, RunSummary, StageState } from './api';
import { nameOf } from '../store/names';
import type { Verdict } from '../store/persist';
import { wontRun } from '../store/versions';

/**
 * Why Run cannot run now, in words (undefined: it can). Checked in this order. Whether a saved
 * version runs, and at which workflows, is the Registry's verdict (the compiler judged it when it
 * was published, QA P13-1): it is quoted, never worked out again from the document here.
 */
export function runBlocker(o: { offline?: boolean; version?: { n: number; doc: WorkflowFile; verdict: Verdict; republish?: 'does-not-compile' | 'plan-unreadable' }; workflow: Slug }): string | undefined {
  if (o.offline) return 'The runs service does not answer. Check that FlowBench is running';
  const wf = o.version ? wfOf(o.version.doc, o.workflow) : undefined;
  if (!o.version || !wf) return 'Save a version to run it';
  if (!isStarted(o.version.doc, o.workflow)) return 'Add a Trigger to run it';
  const { n, verdict } = o.version;
  // ADR-0058, P7-2: a version that cannot run as it is kept opens the dialog, whose Check says why and offers the way on
  if (!verdict.runnable) return o.version.republish === undefined ? wontRun(n, verdict) : undefined;
  // Runnable, but not at this workflow (F34: an empty started workflow is left out of the entries).
  if (!verdict.entries.includes(o.workflow)) return `v${String(n)} doesn't start at "${wf.name}": it has no step between its Trigger and its End`;
  return undefined;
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
  /** What the person does about a row that cannot run, and the action that does it here (QA P5-4). */
  fix?: { text: string; act: 'look' };
  /** FLOW-76: its git state has not answered yet. It can be picked; the plan waits for it. */
  checking?: true;
}

/** The fix of a folder that is not a repository: the person makes it one; the app never does (ADR-0048 item 4). */
export const NOT_A_REPO = 'Make it a git repository yourself (git init in that folder), or add it from Repositories.';

/** "2 runs open here" when unfinished runs are in the folder; each run has its own branch, so a new one still starts. */
export const openNote = (f: Pick<ListedFolder, 'open'>): string | undefined => (f.open ? `${f.open.count} run${f.open.count === 1 ? '' : 's'} open here` : undefined);

/**
 * ADR-0048: a run starts from the folder's commit on its own branch and never writes the folder,
 * so its branch, its changes and the harness it holds stop nothing; only a folder that is not a
 * repository does, and the dialog does not make it one (item 4).
 */
export function folderState(f: ListedFolder): FolderState {
  // FLOW-76: the row is drawn before its git answers; a git that did not answer says why, with Look again
  if (f.gitError !== undefined) return { icon: 'error', text: 'Couldn\'t check it', ok: false, fix: { text: f.gitError, act: 'look' } };
  if (!f.git) return { icon: 'running', text: 'Checking…', ok: true, checking: true };
  // a worktree or submodule whose repository is elsewhere: making it a repository would be wrong
  if (!f.git.repo && f.git.outside !== undefined) return { icon: 'error', text: 'Can\'t run here · a worktree or submodule, its repository is outside this folder', ok: false };
  if (!f.git.repo) return { icon: 'error', text: 'Not a git repository', ok: false, fix: { text: NOT_A_REPO, act: 'look' } };
  const from = f.git.branch ? `Runs from ${f.git.branch}` : 'Runs from its commit';
  const open = openNote(f);
  return { icon: 'check', text: open ? `${from} · ${open}` : from, ok: true };
}

/** Why a new repository's name cannot be used (undefined: it can): the server's own rule (contracts). */
export { repoNameProblem } from '@flowbench/contracts';

/** The settings the plan asks for that are still empty. */
export const settingsMissing = (plan: Pick<LaunchPlan, 'settings'> | undefined, values: Record<string, string>): string[] =>
  (plan?.settings ?? []).filter((x) => !(values[x.name] ?? x.hint ?? '').trim()).map((x) => x.name);

/** This project's recent repos first, then the ones that can be picked, each by name. */
export const folderOrder = <F extends ListedFolder>(fs: F[], ok: (f: F) => boolean): F[] =>
  [...fs].sort((a, b) => Number(!!b.recent) - Number(!!a.recent) || Number(ok(b)) - Number(ok(a)) || a.name.localeCompare(b.name));

/** The repository the dialog picks for you: the one just asked for, else this project's most
 *  recent, else the only one that can be used (a first run with one repository needs no click). */
export function defaultFolder<F extends ListedFolder>(fs: F[], ok: (f: F) => boolean, want?: string): string | undefined {
  const usable = fs.filter(ok);
  return (usable.find((f) => f.path === want) ?? usable.find((f) => f.recent) ?? (usable.length === 1 ? usable[0] : undefined))?.path;
}

/** The primary's label says what pressing it does: nothing is written, so a plan that can run just runs. */
export const primaryLabel = (plan: Pick<LaunchPlan, 'ok'> | undefined): string => (plan?.ok ? 'Run' : 'Look again');

export const STAGE_WORD: Record<LaunchStage, string> = { compile: 'Compile', agents: 'Agents ready', check: 'Check', start: 'Start' };

/** The button each fix carries (QA P5-4): the words say what to do, the button does it. */
export const ACT_LABEL: Record<LaunchAct, string> = {
  look: 'Look again',
  replace: "Use the workflow's version",
  workflow: 'Open the workflow',
  settings: 'Open Settings › Runs',
  draft: 'Open as draft',
  republish: 'Publish again',
};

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

/**
 * The rows while the dialog looks again (QA P10-2): the last answer's Compile stays, Check is under
 * way and Start waits, so no row shows an answer from before the repo or version picked now.
 */
export function checkingSteps(plan: LaunchStep[], repo: string): LaunchStep[] {
  return plan.map((s) =>
    s.stage === 'compile' ? s : s.stage === 'check' ? { stage: 'check', state: 'running', text: `Checking ${repo}…` } : { stage: s.stage, state: s.state === 'skip' ? 'skip' : 'todo', text: s.text },
  );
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

/**
 * QA P16-3: while an update waits (ADR-0055 amendment 2), Check stops with the update's line and
 * nothing after it runs: what came before Check stays as it was.
 */
export function pendingSteps(steps: LaunchStep[], line: string | undefined): LaunchStep[] {
  if (line === undefined) return steps;
  const rows = steps.length ? steps : [{ stage: 'check' as const, state: 'todo' as const, text: '' }];
  const at = rows.findIndex((s) => s.stage === 'check');
  return rows.map((s, i) => (i < at || at < 0 ? s : i === at ? { stage: 'check', state: 'failed', text: line } : { ...s, state: s.state === 'skip' ? 'skip' : 'todo' }));
}

/** A "Start from" pick as the select holds it (ADR-0059 item 6): '' = the checked-out branch, `b:<branch>`, `r:<run>` (pure). */
export function startFromOf(key: string): { branch: string } | { run: string } | undefined {
  if (key.startsWith('b:') && key.length > 2) return { branch: key.slice(2) };
  if (key.startsWith('r:') && key.length > 2) return { run: key.slice(2) };
  return undefined;
}
/** ADR-0059 amendment 1: where a planned run starts, named the same way in the Run and Continue dialogs (pure). */
export function startsFromText(at: LaunchPlan['startsFrom']): string | undefined {
  if (at === undefined) return undefined;
  const sha = at.commit.slice(0, 7);
  return at.branch !== undefined ? `Starts from ${at.branch} @ ${sha}` : `Starts from ${sha}`;
}
/** The past runs of this repository whose last commit a run may start from: they have a branch; newest first, at most 10 (pure). */
export function startRunsOf(runs: readonly RunSummary[], folder: string | undefined): RunSummary[] {
  if (folder === undefined) return [];
  return runs
    .filter((r) => r.folder === folder && r.branch !== undefined && r.imported === undefined)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, 10);
}

/* ───────── FLOW-76: rows drawn at once, each row's git filled in as it answers ───────── */

/** The rows a read listed, each keeping the git an earlier read found until its new one answers (the list never flickers back to Checking…). */
export const carryGit = (rows: ListedFolder[], before: readonly ListedFolder[] | undefined): ListedFolder[] => {
  const was = new Map((before ?? []).map((f) => [f.path, f.git]));
  return rows.map((f) => {
    const git = f.git ?? was.get(f.path);
    return git === undefined ? f : { ...f, git };
  });
};

/** Fills one row with its git, or with why it did not answer. */
export const fillGit = (fs: ListedFolder[], at: string, got: { git: FolderGit } | { error: string }): ListedFolder[] =>
  fs.map((f) => {
    if (f.path !== at) return f;
    const row: ListedFolder = { ...f };
    delete row.git;
    delete row.gitError;
    return 'error' in got ? { ...row, gitError: got.error } : { ...row, git: got.git };
  });

/** The picked row once its git says it can run: the plan waits for that row only. */
export const readyFolder = (fs: readonly ListedFolder[] | undefined, path: string | undefined): string | undefined => {
  const f = path === undefined ? undefined : fs?.find((x) => x.path === path);
  if (!f) return undefined;
  const st = folderState(f);
  return st.ok && !st.checking ? f.path : undefined;
};

/**
 * What the pick becomes as rows' git answers: a picked row that cannot run is let go (its row says
 * why); with nothing picked by hand, the dialog picks for you once every row has answered. `same`:
 * nothing changes.
 */
export function settlePick(fs: readonly ListedFolder[], path: string | undefined, o: { hand: boolean; want?: string | undefined }): { same: true } | { path: string | undefined } {
  const ok = (f: ListedFolder) => folderState(f).ok;
  if (path !== undefined) return fs.some((f) => f.path === path && ok(f)) ? { same: true } : { path: undefined };
  if (o.hand || fs.some((f) => folderState(f).checking)) return { same: true };
  const next = defaultFolder([...fs], ok, o.want);
  return next === undefined ? { same: true } : { path: next };
}
