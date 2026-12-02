/**
 * Talks to the studio server's runs routes (packages/studio/src/runs, mounted on the Vite dev
 * server under /__flowbench/claude). The shapes it answers with are @flowbench/schema's runs types.
 */
import type { DeletePlan, FolderInfo, LaunchPlan, LaunchStep, RunEvent, RunSummary, RunView as WireRunView, StepRow as WireStepRow, Talk, TalkLine, TranscriptLine } from '@flowbench/schema';
import { BASE, call as serverCall, reach, send, ServerError, type CallOptions, type Fetch } from '../server/http';
import { runsSource } from './source';

/* ───────── the server's shapes: one definition, in @flowbench/schema (runs.ts) ───────── */

export type { Tokens, RunState, StepStatus, CopyRow, CopyPass, CopySet, AnswerOption, NeedsItem, RunSummary, Lane, Tally, TranscriptLine, TalkAction, TalkLine, TalkPermission, Talk, RunEvent, LaunchStage, StageState, LaunchStep, LaunchPlan, CarryRow, UpdatePlan, FolderInfo, FolderCommand, FolderInput, FileListing, DeletePlan } from '@flowbench/schema';

/** A step row as the page holds it: the server's, plus what the page works out itself. */
export type StepRow = WireStepRow & {
  stopped?: true; // set on the client (graph.ts settle): it was under way when the run stopped; endedAt = when
};
/** A run as the page holds it: its steps carry what the page works out (graph.ts settle). */
export type RunView = Omit<WireRunView, 'steps'> & { steps: StepRow[] };
/** `GET /runs/folders` rows. */
export type RunFolder = FolderInfo;

export const RUNS = `${BASE}/runs`;

/** A failed call, in plain words (the server's own `error` when it sent one): the app's one ServerError. */
export { ServerError as RunsError } from '../server/http';

const NO_ANSWER = 'The FlowBench server does not answer. Runs work with npm run dev.';
const RUNS_CALL: CallOptions = {
  unreachable: NO_ANSWER,
  notJson: (status) => (status === 404 || (status >= 200 && status < 300) ? 'This server has no runs. Runs work with npm run dev.' : `The server answered ${status}.`),
};
const call = <T>(path: string, init: RequestInit | undefined, fetchFn: Fetch): Promise<T> => serverCall<T>(`${RUNS}${path}`, init, fetchFn, RUNS_CALL);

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
export const listFolders = async (project?: string, f: Fetch = fetch): Promise<RunFolder[]> => (await readFolders(project, f)).folders;
/** The rows, whether repos can be added here, and where a new one goes by default. */
export const readFolders = (project?: string, f: Fetch = fetch): Promise<{ folders: RunFolder[]; canAdd?: boolean; place?: string }> => call(`/folders${inProject(project)}`, undefined, f);

/* Add a repo: the server opens the computer's folder picker, so these wait until the person answers it. */
export type Picked = { cancelled: true; path?: undefined; text?: undefined } | { cancelled?: undefined; path: string; text?: string };
export const addFolder = (f: Fetch = fetch): Promise<Picked> => call('/folders/add', post({}), f);
export const pickPlace = (f: Fetch = fetch): Promise<Picked> => call('/folders/place', post({}), f);
export const newRepo = (name: string, place: string, f: Fetch = fetch): Promise<{ path: string; text: string }> => call('/folders/new', post({ name, place }), f);
export const removeFolder = async (folder: string, f: Fetch = fetch): Promise<string> => (await call<{ text: string }>('/folders/remove', post({ folder }), f)).text;
export const getRun = async (rid: string, _f: Fetch = fetch): Promise<{ run: RunView; lines: TranscriptLine[]; earlier?: Record<string, number>; talks?: Talk[] }> => runsSource().get(rid);
/** Every line is held from the log, so there are never earlier ones to read. */
export const getEarlier = (_rid: string, _lane: string, _have: number, _f: Fetch = fetch): Promise<{ lines: TranscriptLine[]; earlier: number }> => Promise.resolve({ lines: [], earlier: 0 });

/* Ask (talks beside a run) moves to the Assistant service (docs/cutover-spec.md §5). */
const NO_ASK = 'Ask is not connected to the new services yet.';
export const openTalk = (_rid: string, _text: string, _about?: string, _f: Fetch = fetch): Promise<string> => Promise.reject(new ServerError(NO_ASK, 501));
export const getTalk = (_rid: string, _tid: string, _f: Fetch = fetch): Promise<{ talk: Talk; lines: TalkLine[] }> => Promise.reject(new ServerError(NO_ASK, 501));
export const sayInTalk = (_rid: string, _tid: string, _text: string, _f: Fetch = fetch): Promise<void> => Promise.reject(new ServerError(NO_ASK, 501));
export const answerTalkPermission = (_rid: string, _tid: string, _option: string, _f: Fetch = fetch): Promise<void> => Promise.reject(new ServerError(NO_ASK, 501));
export const applyTalkAction = (_rid: string, _tid: string, _action: string, _f: Fetch = fetch): Promise<void> => Promise.reject(new ServerError(NO_ASK, 501));
export const stopTalk = (_rid: string, _tid: string, _f: Fetch = fetch): Promise<void> => Promise.reject(new ServerError(NO_ASK, 501));
/** A repo row's fix in the Run dialog: `switch` checks out the default branch, `undress` removes the other harness and commits that. */
export const fixFolder = async (folder: string, action: 'switch' | 'undress' | 'init' | 'commit' | 'stash', f: Fetch = fetch, paths?: string[]): Promise<string> =>
  (await call<{ text: string }>('/folders/fix', post({ folder, action, ...(paths ? { paths } : {}) }), f)).text;
/** The dry run (design-2 §1.2 step 4): writes nothing; a failed stage is `plan.ok: false`, not an error. */
export const planLaunch = async (body: { project: string; workflow: string; version: number; doc: unknown; folder: string; continues?: string; force?: string[] }, f: Fetch = fetch): Promise<LaunchPlan> =>
  (await call<{ plan: LaunchPlan }>('/launch/plan', post(body), f)).plan;

/** What `POST /runs/launch` answered: started, stopped at a stage, or the repo changed (409, a new plan). */
export type LaunchAnswer = { ok: true; rid: string } | { ok: false; error: string; steps?: LaunchStep[]; plan?: LaunchPlan };

export async function launch(body: { token: string; inputs: Record<string, string>; command?: string; settings?: Record<string, string> }, f: Fetch = fetch): Promise<LaunchAnswer> {
  const r = await reach(`${RUNS}/launch`, post(body), f, NO_ANSWER);
  let j: { ok?: boolean; rid?: string; error?: string; steps?: LaunchStep[]; plan?: LaunchPlan } | undefined;
  try {
    j = (await r.json()) as typeof j;
  } catch {
    /* not JSON */
  }
  if (!j) throw new ServerError(`The server answered ${r.status}.`, r.status);
  if (r.ok && j.ok !== false && j.rid) return { ok: true, rid: j.rid };
  return { ok: false, error: j.error ?? (r.status === 409 ? 'The repo changed since you looked. Look again.' : `The server answered ${r.status}.`), ...(j.steps ? { steps: j.steps } : {}), ...(j.plan ? { plan: j.plan } : {}) };
}

/** The answer to an item, as the engine command it is (the fold knows each item's kind). */
export const answerItem = async (rid: string, body: { item: string; answer: string; comment?: string }, _f: Fetch = fetch): Promise<void> => {
  const src = runsSource();
  if (!src.foldOf(rid)) await src.get(rid);
  const c = src.foldOf(rid)?.commandFor(body.item, body.answer, body.comment);
  if (!c) throw new ServerError('That question is no longer open. Look again.', 409);
  await src.command(rid, c.type, c.body);
};
/** Words for a working agent (the lane's, else the first that works now). The engine takes them only while it works. */
export const messageRun = async (rid: string, text: string, _now = false, lane?: string, _f: Fetch = fetch): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> => {
  const src = runsSource();
  if (!src.foldOf(rid)) await src.get(rid);
  const fold = src.foldOf(rid);
  const inst = (lane !== undefined ? fold?.instOfLane(lane) : undefined) ?? fold?.working()[0];
  if (inst === undefined) throw new ServerError('No agent is working now, so there is no one to tell.', 409);
  await src.command(rid, 'message', { inst, text });
  return 'sent';
};
export const stopRun = (rid: string, _f: Fetch = fetch): Promise<void> => runsSource().command(rid, 'stop', {});
export const resumeRun = (rid: string, _f: Fetch = fetch): Promise<void> => runsSource().command(rid, 'resume', {});
/** The same version and place, from the start; the old run stays, linked. */
export const restartRun = async (rid: string, _f: Fetch = fetch): Promise<string> => runsSource().restart(rid);
const NO_DELETE = 'Runs are kept by the engine; deleting one is not available yet.';
export const planDelete = (_rid: string, _f: Fetch = fetch): Promise<DeletePlan> => Promise.reject(new ServerError(NO_DELETE, 501));
export const deleteRun = (_rid: string, _branches: boolean, _f: Fetch = fetch): Promise<{ removed: string[]; kept: string[]; errors: string[] }> => Promise.reject(new ServerError(NO_DELETE, 501));
export const abandonRun = (rid: string, reason: string, _f: Fetch = fetch): Promise<void> => runsSource().command(rid, 'abandon', { why: reason });

/** A run file as text, or a folder (the server lists its files as JSON). */
export type RunFile = { dir: false; text: string } | { dir: true; files: Array<{ path: string; size: number; mtime: string }> };

/** One file of the run (at most 256 KB, the server says), or a folder's files. A file comes back
 *  as text/plain; a folder as application/json `{ok, dir: true, files}`. */
/** Run files move to the engine's run folder; the Gateway does not serve them yet (docs/cutover-spec.md §5). */
export function readRunFile(_rid: string, _path: string, _f: Fetch = fetch): Promise<RunFile> {
  return Promise.reject(new ServerError('Run files are not served by the new engine yet.', 501));
}

/** The studio's stream: it now carries only the Run dialog's launch progress (runs come from the Gateway). */
export const STREAM = `${RUNS}/stream`;

/** One SSE `data:` payload as a RunEvent, or undefined when it is not one. */
export function parseEvent(data: string): RunEvent | undefined {
  try {
    const e = JSON.parse(data) as RunEvent;
    if (e && e.type === 'summary' && e.run?.rid) return e;
    if (e && e.type === 'line' && e.rid && e.line) return e;
    if (e && e.type === 'launch' && e.token && e.step?.stage) return e;
    if (e && e.type === 'talk' && e.rid && e.talk?.id) return e;
    if (e && e.type === 'talkline' && e.rid && e.tid && e.line) return e;
  } catch {
    /* a comment or a partial line */
  }
  return undefined;
}
