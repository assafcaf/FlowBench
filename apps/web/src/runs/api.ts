/**
 * Talks to the studio server's runs routes (packages/studio/src/runs, mounted on the Vite dev
 * server under /__flowbench/claude). The shapes it answers with are @flowbench/schema's runs types.
 */
import type { DeletePlan, FolderGit, FolderInfo, FolderRow, FolderStateAnswer, LaunchPlan, LaunchStep, RepoClone, RunEvent, RunSummary, RunView as WireRunView, StepRow as WireStepRow, Talk, TalkLine, TranscriptLine } from '@flowbench/schema';
import { BASE, call as serverCall, reach, send, ServerError, type CallOptions, type Fetch } from '../server/http';
import { GatewayClient, type Subscribe } from '@flowbench/gateway-client';
import { LAUNCH_TOPIC, type InstallAnswer } from '@flowbench/contracts';
import { onLive } from '../live';
import { RunsSource, runPath } from '@flowbench/runs-client';
import { HALT_UNTRACK, type RunReview } from '@flowbench/run-view';
import { givenAuthor } from './author';
import * as talks from './talks';

/* ───────── the server's shapes: one definition, in @flowbench/schema (runs.ts) ───────── */

export type { Tokens, RunState, StepStatus, StepRef, CopyRow, CopyMerge, CopyPass, CopySet, AnswerOption, NeedsItem, RunSummary, Lane, Tally, TranscriptLine, TalkAction, TalkLine, TalkPermission, Talk, RunEvent, LaunchAct, LaunchStage, StageState, LaunchStep, LaunchPlan, CarryRow, UpdatePlan, FolderGit, FolderInfo, FolderRow, FolderCommand, FolderInput, FileListing, DeletePlan, RepoClone } from '@flowbench/schema';

/** A step row as the page holds it: the server's, plus what the page works out itself. */
export type StepRow = WireStepRow & {
  stopped?: true; // set on the client (graph.ts settle): it was under way when the run stopped; endedAt = when
  abandoned?: true; // set on the client (graph.ts settle): the run was given up while this step was under way or waiting
};
/** A run as the page holds it: its steps carry what the page works out (graph.ts settle). */
export type RunView = Omit<WireRunView, 'steps'> & { steps: StepRow[] };
/** `GET /runs/folders` rows. */
export type RunFolder = FolderInfo;
/**
 * A Run dialog row (FLOW-76): listed at once with no git; `git` arrives on its own (absent while
 * it is being checked), or `gitError` says why it did not. An older server's row comes with `git`.
 */
export type ListedFolder = FolderRow & { git?: FolderGit; gitError?: string };

export const RUNS = `${BASE}/runs`;

/** The door the dev server serves to the Gateway (packages/stack, `gatewayDoor`). */
export const DOOR = '/__flowbench/gateway';
/**
 * ADR-0033: the Run dialog's repository work (the list, a row's fix, the plan, the launch and its
 * progress) goes through the Gateway, which passes it to the server that prepares repositories with
 * a grant for that one request. It works wherever the page reaches the Gateway: this machine, a
 * container, a server. Only adding a new folder talks to this machine's server directly (`RUNS`).
 */
export const LAUNCH = `${DOOR}/v1/launch`;
/** The door takes only requests that name their client. */
const viaDoor = (init?: RequestInit): RequestInit => ({ ...init, headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}), 'flowbench-client': 'web' } });
let source: RunsSource | undefined;
/** The app's one source of runs, through the door; a run's events come over the browser's one live stream (ADR-0050). */
export const runsSource = (): RunsSource => (source ??= new RunsSource(new GatewayClient({ url: DOOR, client: 'web', live: onLive })));

/** A failed call, in plain words (the server's own `error` when it sent one): the app's one ServerError. */
export { ServerError as RunsError } from '../server/http';

const NO_ANSWER = 'The FlowBench server does not answer. Check that FlowBench is running, then try again.';
const RUNS_CALL: CallOptions = {
  unreachable: NO_ANSWER,
  // an answer that is not JSON carries no reason: say what came, never a cause guessed from its status (A10)
  notJson: (status) => `The server answered ${status} without a FlowBench answer: it may not be the server that runs FlowBench's services. Open FlowBench where it runs them.`,
};
/** A call to this machine's server (adding a folder). */
const call = <T>(path: string, init: RequestInit | undefined, fetchFn: Fetch): Promise<T> => serverCall<T>(`${RUNS}${path}`, init, fetchFn, RUNS_CALL);
/** A Run dialog call through the Gateway. */
const launchCall = <T>(path: string, init: RequestInit | undefined, fetchFn: Fetch): Promise<T> => serverCall<T>(`${LAUNCH}${path}`, viaDoor(init), fetchFn, RUNS_CALL);

const post = (body?: unknown): RequestInit => send('POST', body ?? {});
const enc = encodeURIComponent;

const inProject = (project?: string) => (project ? `?project=${enc(project)}` : '');
/* Runs come from the Gateway, folded in the browser (source.ts). `f` is kept for callers' tests. */
/** Every run of yours (`project`: that project's). */
export const listRuns = (project?: string, _f: Fetch = fetch): Promise<RunSummary[]> => runsSource().list(project);
/** The runs whose title, workflow, repository, branch or state has every word of `q` (`is:failed` names a state). */
export const searchRuns = async (project: string | undefined, q: string, _f: Fetch = fetch): Promise<RunSummary[]> => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (r: RunSummary) => [r.title, r.workflow, r.folderName, r.branch, `is:${r.state}`, r.command].filter(Boolean).join(' ').toLowerCase();
  return (await runsSource().list(project)).filter((r) => words.every((w) => text(r).includes(w)));
};
/** The folders the server may use, this project's recent ones first. */
/**
 * Part 2b, Install harness: the version's installable harness as one commit on its own
 * flowbench/install- branch of the folder's repository, made by the engine and shown there. Nothing
 * in the folder changes.
 */
export const installHarness = async (b: { project: string; version: number; folder: string; author?: { name: string; email: string }; wayOfWorking?: 'skill' }, f: Fetch = fetch): Promise<InstallAnswer> =>
  (await launchCall<{ install: InstallAnswer }>('/install', post(b), f)).install;

export const listFolders = async (project?: string, f: Fetch = fetch): Promise<RunFolder[]> => (await readFolders(project, f)).folders;
type Folders<R> = { folders: R[]; canAdd?: boolean; place?: string; addHow?: string; into?: string; clones?: RepoClone[] };
/** The rows, each with its git state (every folder's asked before the list answers). */
export const readFolders = (project?: string, f: Fetch = fetch): Promise<Folders<RunFolder>> => readList<RunFolder>(`/folders${inProject(project)}`, project, f);
/** FLOW-76: the Run dialog's rows at once, with no git; each row's comes from `readFolderGit`. */
export const readFolderRows = (project?: string, f: Fetch = fetch): Promise<Folders<ListedFolder>> =>
  readList<ListedFolder>(`/folders?git=later${project ? `&project=${enc(project)}` : ''}`, project, f);
/** FLOW-76: one listed folder's git state, asked on its own so no row waits for another. */
export const readFolderGit = async (folder: string, f: Fetch = fetch): Promise<FolderGit> => (await launchCall<FolderStateAnswer>(`/folders/state?folder=${enc(folder)}`, undefined, f)).git;
/** The rows, whether repos can be added here, and where a new one goes by default; `into`: the repositories folder the app adds to (ADR-0044), with its clones. */
const readList = async <R>(path: string, project: string | undefined, f: Fetch): Promise<Folders<R>> => {
  const [list, adding] = await Promise.all([launchCall<{ folders: R[]; addHow?: unknown; into?: unknown; clones?: RepoClone[] }>(path, undefined, f), addingHere(project, f)]);
  return {
    folders: list.folders,
    ...adding,
    ...(typeof list.addHow === 'string' && list.addHow !== '' ? { addHow: list.addHow } : {}),
    ...(typeof list.into === 'string' && list.into !== '' ? { into: list.into, clones: Array.isArray(list.clones) ? list.clones : [] } : {}),
  };
};
/** Whether this machine's server lets the page add a repo, and where a new one goes; nothing when the page is not on its machine. */
const addingHere = async (project: string | undefined, f: Fetch): Promise<{ canAdd?: boolean; place?: string }> => {
  try {
    const a = await call<{ canAdd?: boolean; place?: string }>(`/folders/adding${inProject(project)}`, undefined, f);
    return { ...(a.canAdd ? { canAdd: true } : {}), ...(a.place ? { place: a.place } : {}) };
  } catch {
    return {};
  }
};

/* Add a repo: the server opens the computer's folder picker, so these wait until the person answers it. */
export type Picked = { cancelled: true; path?: undefined; text?: undefined } | { cancelled?: undefined; path: string; text?: string };
export const addFolder = (f: Fetch = fetch): Promise<Picked> => call('/folders/add', post({}), f);
export const pickPlace = (f: Fetch = fetch): Promise<Picked> => call('/folders/place', post({}), f);
export const newRepo = (name: string, place: string, f: Fetch = fetch): Promise<{ path: string; text: string }> => call('/folders/new', post({ name, place }), f);
/* ADR-0044: add a repository in the repositories folder, through the Gateway (any machine the page is on). */
/** A new repository there: git on main, a README and a first commit. */
export const createRepo = (name: string, f: Fetch = fetch): Promise<{ path: string; text: string }> => launchCall('/folders/create', post({ name }), f);
/** Starts cloning an https address there; the list shows how it goes. */
export const cloneRepo = (url: string, name: string, f: Fetch = fetch): Promise<{ name: string; text: string }> => launchCall('/folders/clone', post({ url, ...(name.trim() ? { name: name.trim() } : {}) }), f);
/** Forgets a failed clone. */
export const dismissClone = (name: string, f: Fetch = fetch): Promise<{ text: string }> => launchCall('/folders/clone/dismiss', post({ name }), f);
export const removeFolder = async (folder: string, f: Fetch = fetch): Promise<string> => (await launchCall<{ text: string }>('/folders/remove', post({ folder }), f)).text;
/** The run, from its log, with its talks from the Assistant (none when the Assistant does not answer: the run still shows). */
export const getRun = async (rid: string, _f: Fetch = fetch): Promise<{ run: RunView; lines: TranscriptLine[]; earlier?: Record<string, number>; talks?: Talk[] }> => {
  const [got, mine] = await Promise.all([runsSource().get(rid), talks.listTalks(rid).catch((): Talk[] | undefined => undefined)]);
  return { ...got, ...(mine ? { talks: mine } : {}) };
};
/** A look back at the run (docs/run-view-spec.md §Review), from its whole engine log. */
export const getReview = (rid: string): Promise<RunReview> => runsSource().review(rid);
/** Every line is held from the log, so there are never earlier ones to read. */
export const getEarlier = (_rid: string, _lane: string, _have: number, _f: Fetch = fetch): Promise<{ lines: TranscriptLine[]; earlier: number }> => Promise.resolve({ lines: [], earlier: 0 });

/* Ask (talks beside a run) is a conversation on the Assistant service, through the door (talks.ts). */
export const openTalk = (rid: string, text: string, about?: string, _f: Fetch = fetch): Promise<string> => talks.openTalk(rid, text, about);
export const getTalk = async (rid: string, tid: string, _f: Fetch = fetch): Promise<{ talk: Talk; lines: TalkLine[] }> => {
  const { talk, lines } = await talks.getTalk(rid, tid);
  return { talk, lines };
};
export const sayInTalk = (_rid: string, tid: string, text: string, _f: Fetch = fetch): Promise<void> => talks.sayInTalk(tid, text);
export const answerTalkPermission = (_rid: string, tid: string, option: string, _f: Fetch = fetch): Promise<void> => talks.answerTalkPermission(tid, option);
/** Proposals (Retry with a note, Send to the run, Resume) were the studio's; the Assistant makes none, so there is nothing to apply. */
export const applyTalkAction = (_rid: string, _tid: string, _action: string, _f: Fetch = fetch): Promise<void> => Promise.reject(new ServerError('This talk proposes nothing to apply.', 501));
export const stopTalk = (_rid: string, tid: string, _f: Fetch = fetch): Promise<void> => talks.stopTalk(tid);
/** The dry run (design-2 §1.2 step 4): writes nothing; a failed stage is `plan.ok: false`, not an error. */
export const planLaunch = async (body: { project: string; workflow: string; version: number; doc: unknown; folder: string; continues?: string; rerun?: string[]; from?: { branch: string } | { run: string }; replace?: boolean }, f: Fetch = fetch): Promise<LaunchPlan> =>
  (await launchCall<{ plan: LaunchPlan }>('/launch/plan', post(body), f)).plan;

/** What `POST /runs/launch` answered: started, stopped at a stage, or the repo changed (409, a new plan). */
export type LaunchAnswer = { ok: true; rid: string } | { ok: false; error: string; steps?: LaunchStep[]; plan?: LaunchPlan };

export async function launch(body: { token: string; inputs: Record<string, string>; command?: string; settings?: Record<string, string>; push?: string; trials?: number }, f: Fetch = fetch): Promise<LaunchAnswer> {
  const r = await reach(`${LAUNCH}/launch`, viaDoor(post(body)), f, NO_ANSWER);
  let j: { ok?: boolean; rid?: string; error?: string; message?: string; steps?: LaunchStep[]; plan?: LaunchPlan } | undefined;
  try {
    j = (await r.json()) as typeof j;
  } catch {
    /* not JSON */
  }
  if (!j) throw new ServerError(`The server answered ${r.status}.`, r.status);
  if (r.ok && j.ok !== false && j.rid) return { ok: true, rid: j.rid };
  return { ok: false, error: j.error ?? j.message ?? `The server answered ${r.status} and gave no reason.`, ...(j.steps ? { steps: j.steps } : {}), ...(j.plan ? { plan: j.plan } : {}) };
}

/** The answer to an item, as the engine command its kind takes. */
// taking FlowBench's run files off a branch is a commit by the person (ADR-0049 amendment 2): by the author this browser was given, if any
export const answerItem = (rid: string, body: { item: string; answer: string; comment?: string }, _f: Fetch = fetch): Promise<void> => runsSource().answer(rid, body.item, body.answer, body.comment, body.answer === HALT_UNTRACK ? givenAuthor() : undefined);
/** Words for a working agent (the lane's, else the first that works now). */
export const messageRun = async (rid: string, text: string, _now = false, lane?: string, _f: Fetch = fetch): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> => {
  await runsSource().message(rid, text, lane);
  return 'sent';
};
export const stopRun = (rid: string, _f: Fetch = fetch): Promise<void> => runsSource().command(rid, 'stop', {});
export const resumeRun = (rid: string, _f: Fetch = fetch): Promise<void> => runsSource().command(rid, 'resume', {});
/** The same version and place, from the start; the old run stays, linked. */
export const restartRun = async (rid: string, _f: Fetch = fetch): Promise<string> => runsSource().restart(rid);
/** What Delete removes, from what the run says of itself (the engine deletes its log, its folder and, when asked, its branches). */
export async function planDelete(rid: string, _f: Fetch = fetch): Promise<DeletePlan> {
  const { run } = await runsSource().get(rid);
  // an imported run is a record: it deletes whatever its old end, and its branches are never touched (GW12)
  const ended = run.imported !== undefined || run.state === 'done' || run.state === 'failed' || run.state === 'cancelled' || run.state === 'abandoned';
  return {
    rid,
    runId: run.runId,
    folderName: run.folderName,
    ...(run.n !== undefined ? { n: run.n } : {}),
    ...(ended ? {} : { blocked: 'The run is still going. Abandon it first, then delete it.' }),
    runFiles: `runs/${run.runId}`,
    worktrees: [],
    branches: run.branch && !run.imported ? [{ name: run.branch, merged: false, pushed: false }] : [],
  };
}
/** Deletes an ended run: its log and folder, and its branches only when asked. */
export async function deleteRun(rid: string, branches: boolean, _f: Fetch = fetch): Promise<{ removed: string[]; kept: string[]; errors: string[] }> {
  const r = await runsSource().delete(rid, branches);
  return { removed: [...(r.removed.files ? ['its files'] : []), ...r.removed.branches], kept: [], errors: [] };
}
export const abandonRun = (rid: string, reason: string, _f: Fetch = fetch): Promise<void> => runsSource().command(rid, 'abandon', { why: reason });

/** A run file as text, or a folder (the server lists its files as JSON). */
export type RunFile = { dir: false; text: string } | { dir: true; files: Array<{ path: string; size: number; mtime: string }> };

export { runPath };

/** One file of the run (at most 256 KB; a larger or non-text one is refused, saying so), or a folder's files (every page). */
export async function readRunFile(rid: string, path: string, _f: Fetch = fetch): Promise<RunFile> {
  const p = runPath(path);
  let a = await runsSource().files(rid, p);
  if (a.kind === 'file') return { dir: false, text: a.text };
  const files: Array<{ path: string; size: number; mtime: string }> = [];
  for (let i = 0; i < 20; i++) {
    for (const e of a.entries) if (e.kind === 'file') files.push({ path: e.path, size: e.size, mtime: e.mtime });
    if (a.kind !== 'folder' || a.next === undefined) break;
    const more = await runsSource().files(rid, p, a.next);
    if (more.kind !== 'folder') break;
    a = more;
  }
  return { dir: true, files };
}

/**
 * Follows the Run dialog's launch progress (dress, commit, preflight, start) until `signal` ends
 * it: the `launch` topic of the browser's one live stream (ADR-0050). Each launch event goes to
 * `onEvent`; a dropped link is opened again by the stream itself.
 */
export function followLaunches(onEvent: (event: unknown) => void, signal: AbortSignal, subscribe: Subscribe = onLive): void {
  if (signal.aborted) return;
  const off = subscribe(LAUNCH_TOPIC, 0, (f) => {
    if (f.kind === 'live') onEvent(f.event);
  });
  signal.addEventListener('abort', off, { once: true });
}

/** One launch topic event as a launch event, or undefined when it is not one. */
export function parseEvent(data: unknown): Extract<RunEvent, { type: 'launch' }> | undefined {
  const e = data as RunEvent | null;
  if (e !== null && typeof e === 'object' && e.type === 'launch' && typeof e.token === 'string' && e.token !== '' && typeof e.step === 'object' && typeof e.step.stage === 'string') return e;
  return undefined;
}
