/**
 * Talks to the studio server's runs routes (packages/studio/src/runs, mounted on the Vite dev
 * server under /__flowbench/claude). The shapes it answers with are @flowbench/schema's runs types.
 */
import type { DeletePlan, FolderInfo, LaunchPlan, LaunchStep, RunEvent, RunSummary, RunView as WireRunView, StepRow as WireStepRow, Talk, TalkLine, TranscriptLine } from '@flowbench/schema';
import { BASE } from '../claude/client';

/* ───────── the server's shapes: one definition, in @flowbench/schema (runs.ts) ───────── */

export type { RunState, StepStatus, CopyRow, CopyPass, CopySet, AnswerOption, NeedsItem, RunSummary, Lane, Tally, TranscriptLine, TalkAction, TalkLine, TalkPermission, Talk, RunEvent, LaunchStage, StageState, LaunchStep, LaunchPlan, CarryRow, UpdatePlan, FolderInfo, FolderCommand, FolderInput, FileListing, DeletePlan } from '@flowbench/schema';

/** A step row as the page holds it: the server's, plus what the page works out itself. */
export type StepRow = WireStepRow & {
  stopped?: true; // set on the client (graph.ts settle): it was under way when the run stopped; endedAt = when
};
/** A run as the page holds it: its steps carry what the page works out (graph.ts settle). */
export type RunView = Omit<WireRunView, 'steps'> & { steps: StepRow[] };
/** `GET /runs/folders` rows. */
export type RunFolder = FolderInfo;

export const RUNS = `${BASE}/runs`;

/** A failed call, in plain words (the server's own `error` when it sent one). */
export class RunsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly output?: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

async function call<T>(path: string, init: RequestInit | undefined, fetchFn: Fetch): Promise<T> {
  let r: Response;
  try {
    r = await fetchFn(`${RUNS}${path}`, init);
  } catch {
    throw new RunsError('The FlowBench server does not answer. Runs work with npm run dev.', 0);
  }
  let j: ({ ok?: boolean; error?: string; output?: string } & Record<string, unknown>) | undefined;
  try {
    j = (await r.json()) as typeof j;
  } catch {
    /* not JSON: an older server, or a static build */
  }
  if (!j) throw new RunsError(r.status === 404 || r.ok ? 'This server has no runs. Runs work with npm run dev.' : `The server answered ${r.status}.`, r.status);
  if (!r.ok || j.ok === false) throw new RunsError(j.error ?? `The server answered ${r.status}.`, r.status, j.output);
  return j as T;
}

const post = (body?: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
const enc = encodeURIComponent;

const inProject = (project?: string) => (project ? `?project=${enc(project)}` : '');
/** Every run (`project`: that project's runs plus the runs from before projects). */
export const listRuns = async (project?: string, f: Fetch = fetch): Promise<RunSummary[]> => (await call<{ runs: RunSummary[] }>(inProject(project), undefined, f)).runs;
/** The runs a search finds (`is:failed workflow:… repo:… branch:…` and words), each with where it matched. */
export const searchRuns = async (project: string | undefined, q: string, f: Fetch = fetch): Promise<RunSummary[]> =>
  (await call<{ runs: RunSummary[] }>(`${inProject(project)}${project ? '&' : '?'}q=${enc(q)}`, undefined, f)).runs;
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
export const getRun = (rid: string, f: Fetch = fetch): Promise<{ run: RunView; lines: TranscriptLine[]; earlier?: Record<string, number>; talks?: Talk[] }> => call(`/${enc(rid)}`, undefined, f);
/** One voice's lines before the `have` latest the page holds ('' = the orchestrator), and how many are earlier still. */
export const getEarlier = (rid: string, lane: string, have: number, f: Fetch = fetch): Promise<{ lines: TranscriptLine[]; earlier: number }> =>
  call(`/${enc(rid)}/lines?lane=${enc(lane)}&have=${have}`, undefined, f);

/** Starts a talk beside the run, or (with `about`) continues the one about that item. */
export const openTalk = async (rid: string, text: string, about?: string, f: Fetch = fetch): Promise<string> =>
  (await call<{ tid: string }>(`/${enc(rid)}/talks`, post({ text, ...(about ? { about } : {}) }), f)).tid;
export const getTalk = (rid: string, tid: string, f: Fetch = fetch): Promise<{ talk: Talk; lines: TalkLine[] }> => call(`/${enc(rid)}/talks/${enc(tid)}`, undefined, f);
export const sayInTalk = async (rid: string, tid: string, text: string, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/talks/${enc(tid)}`, post({ text }), f);
};
export const answerTalkPermission = async (rid: string, tid: string, option: string, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/talks/${enc(tid)}/permission`, post({ option }), f);
};
export const applyTalkAction = async (rid: string, tid: string, action: string, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/talks/${enc(tid)}/apply`, post({ action }), f);
};
export const stopTalk = async (rid: string, tid: string, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/talks/${enc(tid)}/stop`, post(), f);
};
/** A repo row's fix in the Run dialog: `switch` checks out the default branch, `undress` removes the other harness and commits that. */
export const fixFolder = async (folder: string, action: 'switch' | 'undress' | 'init', f: Fetch = fetch): Promise<string> =>
  (await call<{ text: string }>('/folders/fix', post({ folder, action }), f)).text;
/** The dry run (design-2 §1.2 step 4): writes nothing; a failed stage is `plan.ok: false`, not an error. */
export const planLaunch = async (body: { project: string; workflow: string; version: number; doc: unknown; folder: string; continues?: string; force?: string[] }, f: Fetch = fetch): Promise<LaunchPlan> =>
  (await call<{ plan: LaunchPlan }>('/launch/plan', post(body), f)).plan;

/** What `POST /runs/launch` answered: started, stopped at a stage, or the repo changed (409, a new plan). */
export type LaunchAnswer = { ok: true; rid: string } | { ok: false; error: string; steps?: LaunchStep[]; plan?: LaunchPlan };

export async function launch(body: { token: string; inputs: Record<string, string>; command?: string; settings?: Record<string, string> }, f: Fetch = fetch): Promise<LaunchAnswer> {
  let r: Response;
  try {
    r = await f(`${RUNS}/launch`, post(body));
  } catch {
    throw new RunsError('The FlowBench server does not answer. Runs work with npm run dev.', 0);
  }
  let j: { ok?: boolean; rid?: string; error?: string; steps?: LaunchStep[]; plan?: LaunchPlan } | undefined;
  try {
    j = (await r.json()) as typeof j;
  } catch {
    /* not JSON */
  }
  if (!j) throw new RunsError(`The server answered ${r.status}.`, r.status);
  if (r.ok && j.ok !== false && j.rid) return { ok: true, rid: j.rid };
  return { ok: false, error: j.error ?? (r.status === 409 ? 'The repo changed since you looked. Look again.' : `The server answered ${r.status}.`), ...(j.steps ? { steps: j.steps } : {}), ...(j.plan ? { plan: j.plan } : {}) };
}

export const answerItem = async (rid: string, body: { item: string; answer: string; comment?: string }, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/answer`, post(body), f);
};
/** A message to the run at any time: idle → a turn starts now; working → next turn, or `now` cuts the turn short. */
export const messageRun = async (rid: string, text: string, now = false, lane?: string, f: Fetch = fetch): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> =>
  (await call<{ sent: 'sent' | 'delivered' | 'queued' | 'interrupted' }>(`/${enc(rid)}/message`, post({ text, ...(now ? { now: true } : {}), ...(lane ? { lane } : {}) }), f)).sent;
export const stopRun = async (rid: string, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/stop`, post(), f);
};
export const resumeRun = async (rid: string, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/resume`, post(), f);
};
/** A new run of the same workflow with the same inputs; the old one stays in history, linked. */
export const restartRun = async (rid: string, f: Fetch = fetch): Promise<string> => (await call<{ rid: string }>(`/${enc(rid)}/restart`, post(), f)).rid;
export const planDelete = async (rid: string, f: Fetch = fetch): Promise<DeletePlan> => (await call<{ plan: DeletePlan }>(`/${enc(rid)}/delete`, undefined, f)).plan;
export const deleteRun = async (rid: string, branches: boolean, f: Fetch = fetch): Promise<{ removed: string[]; kept: string[]; errors: string[] }> =>
  call(`/${enc(rid)}/delete`, post({ branches }), f);
export const abandonRun = async (rid: string, reason: string, f: Fetch = fetch): Promise<void> => {
  await call(`/${enc(rid)}/abandon`, post({ reason }), f);
};

/** A run file as text, or a folder (the server lists its files as JSON). */
export type RunFile = { dir: false; text: string } | { dir: true; files: Array<{ path: string; size: number; mtime: string }> };

/** One file of the run (at most 256 KB, the server says), or a folder's files. A file comes back
 *  as text/plain; a folder as application/json `{ok, dir: true, files}`. */
export async function readRunFile(rid: string, path: string, f: Fetch = fetch): Promise<RunFile> {
  let r: Response;
  try {
    r = await f(`${RUNS}/${enc(rid)}/file?path=${enc(path)}`);
  } catch {
    throw new RunsError('The FlowBench server does not answer.', 0);
  }
  const text = await r.text();
  const isJson = /application\/json/i.test(r.headers.get('content-type') ?? '');
  if (r.ok && !isJson) return { dir: false, text };
  let j: { ok?: boolean; error?: string; dir?: boolean; files?: Array<{ path: string; size: number; mtime: string }> } | undefined;
  try {
    j = JSON.parse(text) as typeof j;
  } catch {
    /* plain text */
  }
  if (r.ok && j?.dir && Array.isArray(j.files)) return { dir: true, files: j.files };
  if (r.ok) return { dir: false, text };
  throw new RunsError(j?.error ?? `The server answered ${r.status}.`, r.status);
}

export const STREAM = `${RUNS}/stream`;

/** One SSE `data:` payload as a RunEvent, or undefined when it is not one. */
export function parseEvent(data: string): RunEvent | undefined {
  try {
    const e = JSON.parse(data) as RunEvent;
    if (e && e.type === 'summary' && e.run?.rid) return e;
    if (e && e.type === 'line' && e.rid && e.line) return e;
    if (e && e.type === 'activity' && e.rid && Array.isArray(e.steps) && Array.isArray(e.lanes)) return e;
    if (e && e.type === 'launch' && e.token && e.step?.stage) return e;
    if (e && e.type === 'removed' && e.rid) return e;
    if (e && e.type === 'talk' && e.rid && e.talk?.id) return e;
    if (e && e.type === 'talkline' && e.rid && e.tid && e.line) return e;
  } catch {
    /* a comment or a partial line */
  }
  return undefined;
}
