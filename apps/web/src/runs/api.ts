/**
 * Talks to the studio server's runs routes (packages/studio/src/runs, mounted on the Vite dev
 * server under /__flowbench/claude). The types are a copy of packages/studio/src/runs/types.ts
 * (design §3.3), the way claude/client.ts mirrors the panel's events: keep them in step.
 */
import { BASE } from '../claude/client';

/* ───────── §3.3 types (verbatim) ───────── */

export type RunState = 'running' | 'needs-you' | 'stopped' | 'done' | 'failed' | 'abandoned';
export type StepStatus = 'start' | 'done' | 'failed' | 'rejected' | 'blocked' | 'skip';

export interface StepRow {
  key: string; // "main.design", "main.implement.2"
  name: string; // manifest step name; items: "<name> · <n>"
  kind: string; // manifest StepKind; "item" for <key>.<n>
  depth: number; // 0 root workflow, 1 nested / item, …
  status?: StepStatus; // absent = not started
  startedAt?: string; // ISO, from log.md: last "STEP <key> start"
  endedAt?: string; // ISO, from log.md: last end line for that key after startedAt
  tries?: { k: number; max: number; loop: string }; // from a RETRY line whose loop target is this key
  gate?: { decision: string; comment?: string }; // from GATE
  waiting?: true; // a gate or halt wait is open on this step (fb.sh state's waits): reads "Needs you"
  outputs?: string[]; // repo-relative paths of the step's manifest outputs, {run} replaced
  made?: string[]; // the outputs written so far; the rest are still to come (or missing once the step ended)
  stopped?: true; // set on the client (graph.ts settle): it was under way when the run stopped; endedAt = when
}

export interface AnswerOption {
  id: string; // gate decision | "retry" | "abandon" | ACP optionId | "reply"
  label: string; // "Approve", "Reject", "Retry", "Abandon…", ACP option name verbatim
  kind?: string; // ACP option kind for permissions (allow_once, allow_always, reject_once, reject_always)
  needsComment?: boolean; // gate: in wait.comment; halt abandon: true (the reason)
  consequence?: string; // "Back to Design · try 2 of 3", "On to Implement", "Ends the run for good"
}

export interface NeedsItem {
  id: string; // `${rid}:${kind}:${key ?? n}:${since}`, stable, unique
  rid: string;
  kind: 'gate' | 'halt' | 'question' | 'permission';
  key?: string; // step key (gate, halt)
  step?: string; // step name
  asks?: string; // gate: wait.ask; others: "the orchestrator" / the tool's agent
  question: string; // one line (question: the agent's last message, which may be long; shown in full)
  lane?: string; // question: the agent (Lane.id) that asked it in its own words; the answer goes back to it
  answers: AnswerOption[]; // question: [{id:'reply', label:'Send', needsComment:true}]
  show: Array<{ path: string; name: string }>; // repo-relative evidence files
  tool?: { title: string; kind?: string; detail?: string }; // permission: detail = rawInput command or path, verbatim
  since: string; // ISO
  answered?: { answer: string; label: string; comment?: string; at: string; by: 'you' | 'elsewhere' };
  expired?: true; // a permission whose turn ended (stop, restart) before an answer
}

export interface RunSummary {
  rid: string; // `${hash6(folder)}-${runId}`, the app's id for the run
  runId: string; // fb.sh's id
  folder: string; // absolute
  folderName: string; // basename
  driver?: 'engine'; // the app walks the run itself: each agent step is its own session, no orchestrator
  dir?: string; // absolute: the run's own worktree (<folder>/.work/run-wt/<runId>); absent = it works in the repo's checkout
  command: string; // "/feature"
  workflow: string; // manifest workflow name: "Feature"
  branch?: string;
  state: RunState;
  current?: string; // name of the step with status start (first of them)
  note?: string; // halt reason · "Interrupted when the server stopped" · abandon reason · last error
  startedAt: string;
  endedAt?: string;
  open: number; // open NeedsItems (not answered, not expired)
  costUsd?: number;
  // set by launch; absent on older records (design-2 §4.1):
  project?: string; // the app's project id
  workflowId: string; // manifest = doc workflow id
  version?: number; // the saved version n that was compiled
  harnessHash?: string; // tree.hash
  // run history (docs/runs-history.md):
  title?: string; // the first line of its input
  n?: number; // #12: per project and workflow, never reused
  restartOf?: string; // the rid this run restarts from scratch
  restartedAs?: string; // the rid that restarted this one
  continues?: string; // the rid this run continues on a newer version (docs/runs-update.md)
  continuedAs?: string; // the rid that continues this one on a newer version
  match?: { where: string; text: string }; // a search: where a word matched, when not on the row
}

/** What Delete removes, read from the repo (studio runs/types.ts DeletePlan). */
export interface DeletePlan {
  rid: string;
  runId: string;
  folderName: string;
  n?: number;
  blocked?: string;
  runFiles?: string;
  worktrees: Array<{ path: string; branch?: string; dirty: number; run?: true }>;
  branches: Array<{ name: string; into?: string; merged: boolean; pushed: boolean; current?: true }>;
  switchTo?: string;
  keepBranches?: string;
}

/** Who works inside a step and what each one is doing (studio runs/types.ts, docs/runs-activity.md). */
export interface Lane {
  id: string;
  key: string; // the step key it works for: "main.implement" or an item "main.implement.2"
  kind: 'agent' | 'script';
  who: string; // the agent or the script
  title?: string; // what it was asked: the item's line, the call's description, the script's arguments
  now?: string; // what it does right now
  state: 'running' | 'waiting' | 'done' | 'failed'; // waiting: it asked a question and waits for the answer
  startedAt?: string;
  endedAt?: string;
  seenAt?: string; // its last sign of life
  tools?: number;
  result?: string; // "DONE wrote x", "Passed", "Failed · exit=1"
  tally?: Tally;
  parent?: string; // the lane of the agent that started it (a copy's agents sit under its runner)
  copy?: string; // the copy of a nested workflow it works in ("3", "3-2")
}

/** One copy of a nested workflow that a block runs once per item (studio runs/types.ts, docs/runs-copies.md). */
export interface CopyRow {
  id: string; // "3"; a copy a copy started: "3-2"
  label: string; // the item's own id ("T3"), else the copy number
  title?: string; // the rest of the item's line
  item?: string;
  status?: StepStatus;
  startedAt?: string;
  endedAt?: string;
  steps: StepRow[]; // the nested workflow's rows for this copy, keyed as if it ran alone
  copies?: CopySet[];
}

export interface CopyPass {
  n: number;
  startedAt?: string;
  copies: CopyRow[];
}

/** The copies of one block, each pass of it kept (a loop that runs the block again starts a pass). */
export interface CopySet {
  key: string; // the block's key
  workflow: string;
  passes: CopyPass[];
}

/** A count a step reports as it goes; `total` only when the tool said it. */
export interface Tally {
  unit: string;
  done: number;
  total?: number;
  passed?: number;
  failed?: number;
  skipped?: number;
}

export interface RunView extends RunSummary {
  steps: StepRow[];
  lanes?: Lane[]; // oldest first; absent from an older server
  items: NeedsItem[]; // newest first, open ones first
  files: Array<{ path: string; size: number; mtime: string }>; // under .work/runs/<runId>/, repo-relative
  lastEventAt?: string;
  answersNow?: boolean;
  copies?: CopySet[]; // blocks that ran a nested workflow once per item
}

export interface TranscriptLine {
  at: string;
  kind: 'text' | 'tool' | 'notice' | 'you';
  text: string; // text: one merged agent message; tool: its title; you: what was sent
  ok?: boolean; // tool lines
  tool?: string; // tool lines: the tool's own name (Bash, Read, Edit, Agent…)
  error?: string; // a failed tool line: why (its last output lines)
  lane?: string; // Lane.id of the agent that said or did it; absent = the orchestrator
  opens?: string; // the orchestrator's Agent call: the lane whose transcript it started
  by?: string; // lines of an agent the orchestrator started: "implementer · 2"
}

/* ───────── docs/runs-update.md: continue a run on a new version ───────── */

/** A step of the old run under the new version. keep: carried over · again: done before, runs again · new: not in the old version · gone: had progress, not in the new one · todo: not done yet. */
export interface CarryRow {
  key: string;
  name: string;
  depth: number;
  fate: 'keep' | 'again' | 'new' | 'gone' | 'todo';
  was?: StepStatus;
  why?: string; // again: what changed in it, or "<step> changed"
  own?: true; // the step itself changed: it may be kept anyway
  forced?: true; // kept although it changed
}
export interface UpdatePlan {
  from: { rid: string; runId: string; n?: number; version?: number };
  rows: CarryRow[];
  carried: number;
  startsAt?: string;
  dirty: number;
  branch?: string;
  blocked?: string;
}

/* ───────── design-2 §4.1: launch ───────── */

export type LaunchStage = 'compile' | 'check' | 'dress' | 'commit' | 'preflight' | 'start';
export type StageState = 'todo' | 'running' | 'done' | 'skip' | 'failed';
export interface LaunchStep { stage: LaunchStage; state: StageState; text: string; fix?: string; output?: string; link?: 'dress' }
export interface LaunchPlan {
  token: string;
  folder: string; folderName: string; branch?: string;
  harness: { name: string; version: string; hash: string };
  command: string; workflowName: string;
  inputs: Array<{ port: string; artifact?: string; path: string; label: string }>;
  dress: 'same' | 'update' | 'new';
  files: Array<{ path: string; action: 'create' | 'update' | 'merge' | 'delete' }>;  // what will be written; nothing else
  commit?: { message: string; branch: string; paths: string[] };                    // absent: nothing to commit
  /** Repo settings (.flowbench/config.env) left empty that the harness checks: asked for, then written and committed before preflight. */
  settings?: Array<{ name: string; description?: string }>;
  steps: LaunchStep[];     // the six, in order; one 'failed' = cannot run
  ok: boolean;             // no failed step
  update?: UpdatePlan;     // continue a run on this version: what carries over
}

/* ───────── Talks: a side conversation beside a run (its own session) ───────── */

export interface TalkAction {
  id: string;
  do: 'retry' | 'message' | 'resume';
  text?: string; // retry: the note; message: what the run is told
  label: string;
}
export interface TalkLine extends TranscriptLine {
  actions?: TalkAction[];
}
export interface TalkPermission {
  id: string;
  title: string;
  kind?: string;
  detail?: string; // the command or path, verbatim
  options: Array<{ optionId: string; name: string; kind?: string }>;
}
export interface Talk {
  id: string;
  rid: string;
  title: string;
  about?: string; // the item it was opened from
  startedAt: string;
  lastAt?: string;
  working?: true;
  permission?: TalkPermission;
  applied?: Record<string, { at: string; error?: string }>;
  note?: string;
}

/** On the SSE stream. */
export type RunEvent =
  | { type: 'summary'; run: RunSummary }
  | { type: 'line'; rid: string; line: TranscriptLine }
  | { type: 'talk'; rid: string; talk: Talk }
  | { type: 'talkline'; rid: string; tid: string; line: TalkLine }
  | { type: 'activity'; rid: string; steps: StepRow[]; lanes: Lane[]; copies?: CopySet[] }
  | { type: 'launch'; token: string; step: LaunchStep }
  | { type: 'removed'; rid: string };

/* ───────── §3.4 endpoints ───────── */

export interface FolderInput {
  port: string;
  artifact?: string;
  path: string;
  label: string;
}
export interface FolderCommand {
  command: string;
  skill: string;
  workflow: string;
  workflowName: string;
  inputs: FolderInput[];
}
export interface RunFolder {
  path: string;
  name: string;
  dressed: boolean;
  harness?: { name: string; version: string; hash?: string }; // hash from .flowbench/lock.json
  open?: { rid: string; runId: string; state: RunState; count: number }; // the newest unfinished run here and how many: a new run still starts (each has its own worktree)
  commands: FolderCommand[];
  recent?: true; // in runs.recent[project]
  added?: true; // added in the app, so it can be taken off the list there
  git: { repo: boolean; branch?: string; dirty: number; base?: string }; // base: the default branch, when the checkout is on a run branch
}
/** `GET /runs/folders` rows (design-2 §4.1 calls them FolderInfo). */
export type FolderInfo = RunFolder;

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
