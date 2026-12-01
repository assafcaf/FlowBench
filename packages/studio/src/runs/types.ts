/**
 * Runs from the app (docs/04-architecture.md §11.4): the shapes the studio server answers with.
 * apps/web/src/runs/api.ts mirrors the exported view types verbatim (design §3.3).
 */
export type RunState = 'running' | 'needs-you' | 'stopped' | 'done' | 'failed' | 'abandoned';
export type StepStatus = 'start' | 'done' | 'failed' | 'rejected' | 'blocked' | 'skip';

export interface StepRow {
  key: string;                 // "main.design", "main.implement.2"
  name: string;                // manifest step name; items: "<name> · <n>"
  kind: string;                // manifest StepKind; "item" for <key>.<n>
  depth: number;               // 0 root workflow, 1 nested / item, …
  status?: StepStatus;         // absent = not started; 'start' while its wait is open; the root trigger is 'done' once the run exists
  waiting?: true;              // an open wait (gate or halt) on this step: it waits on a person
  startedAt?: string;          // ISO, from log.md: last "STEP <key> start"
  endedAt?: string;            // ISO, from log.md: last end line for that key after startedAt
  tries?: { k: number; max: number; loop: string };     // from a RETRY line whose loop target is this key
  gate?: { decision: string; comment?: string };        // from GATE
  outputs?: string[];          // repo-relative paths of the step's manifest outputs, {run} replaced
  made?: string[];             // the outputs this run has written so far (a run-folder file that exists; elsewhere, one changed since the run began)
}

/** One copy of a nested workflow that a block runs once per item (docs/runs-copies.md). */
export interface CopyRow {
  id: string;                  // "3"; a copy that a copy started: "3-2"
  label: string;               // the item's own id ("T3", "#12"), else the copy number
  title?: string;              // the rest of the item's line
  item?: string;               // the item's line as the list has it
  status?: StepStatus;         // the parent's mark for the item, else worked out from its steps
  startedAt?: string;
  endedAt?: string;
  steps: StepRow[];            // the nested workflow's rows for this copy, keyed as if it ran alone ("<wf>.<step>")
  copies?: CopySet[];          // copies this copy started in turn
}

/** One pass of a block that runs copies: a loop that runs the block again starts a new pass. */
export interface CopyPass {
  n: number;                   // 1, 2, … in the order they ran
  startedAt?: string;
  copies: CopyRow[];
}

/** The copies of one block, every pass kept. */
export interface CopySet {
  key: string;                 // the block's key ("main.build")
  workflow: string;            // the nested workflow's id
  passes: CopyPass[];
}

export interface AnswerOption {
  id: string;                  // gate decision | "retry" | "abandon" | ACP optionId | "reply"
  label: string;               // "Approve", "Reject", "Retry", "Abandon…", ACP option name verbatim
  kind?: string;               // ACP option kind for permissions (allow_once, allow_always, reject_once, reject_always)
  needsComment?: boolean;      // gate: in wait.comment; halt abandon: true (the reason)
  consequence?: string;        // "Back to Design · try 2 of 3", "On to Implement", "Ends the run for good"
}

export interface NeedsItem {
  id: string;                  // `${rid}:${kind}:${key ?? n}:${since}`, stable, unique
  rid: string;
  kind: 'gate' | 'halt' | 'question' | 'permission';
  key?: string;                // step key (gate, halt)
  step?: string;               // step name
  asks?: string;               // gate: wait.ask; others: "the orchestrator" / the tool's agent
  question: string;            // one line (question: the agent's last message, which may be long; shown in full)
  lane?: string;              // question: the agent (Lane.id) that asked it in its own words; the answer goes back to it
  answers: AnswerOption[];     // question: [{id:'reply', label:'Send', needsComment:true}]
  show: Array<{ path: string; name: string }>;   // repo-relative evidence files
  tool?: { title: string; kind?: string; detail?: string };  // permission: detail = rawInput command or path, verbatim
  since: string;               // ISO
  answered?: { answer: string; label: string; comment?: string; at: string; by: 'you' | 'elsewhere' };
  expired?: true;              // a permission whose turn ended (stop, restart) before an answer
}

export interface RunSummary {
  rid: string;                 // `${hash6(folder)}-${runId}`, the app's id for the run
  runId: string;               // fb.sh's id
  folder: string;              // absolute: the repo
  folderName: string;          // basename
  dir?: string;                // absolute: the run's own worktree (<folder>/.work/run-wt/<runId>); absent = it works in the repo's checkout
  command: string;             // "/feature"
  workflow: string;            // manifest workflow name: "Feature"
  branch?: string;
  state: RunState;
  current?: string;            // name of the step with status start (first of them)
  note?: string;               // halt reason · "Interrupted when the server stopped" · abandon reason · last error
  startedAt: string;
  endedAt?: string;
  open: number;                // open NeedsItems (not answered, not expired)
  costUsd?: number;
  // set by launch; absent on older records:
  project?: string;            // the app's project id
  workflowId: string;          // manifest = doc workflow id
  version?: number;            // the saved version n that was compiled
  harnessHash?: string;        // tree.hash
  // run history (docs/runs-history.md):
  title?: string;              // the first line of its input: "Add CSV export to reports"
  n?: number;                  // #12: per project and workflow, in start order, never reused
  restartOf?: string;          // the rid this run restarts from scratch
  restartedAs?: string;        // the rid that restarted this one
  continues?: string;          // the rid this run continues on a newer version (docs/runs-update.md)
  continuedAs?: string;        // the rid that continues this one on a newer version
  match?: { where: string; text: string };   // on a search: where a word matched, when not on the row
  driver?: 'engine';           // the app walks the run itself (docs/engine.md): each agent step is its own session, no orchestrator
}

/**
 * Who works inside a step and what each one is doing right now (docs/runs-activity.md). One
 * generic shape for every step kind: an agent the orchestrator started (live, from its tool
 * calls), an item of a fan-out run headless, a script or check (from its output).
 */
export interface Lane {
  id: string;                  // unique in the run: "a-<toolCallId>" (native agent), "d-<key>" (dispatch), "s-<key>" (script)
  key: string;                 // the step key it works for: "main.implement" or an item "main.implement.2"
  kind: 'agent' | 'script';
  who: string;                 // the agent ("developer") or the script ("run-tests")
  title?: string;              // what it was asked: the item's line, the Agent call's description, the script's arguments
  now?: string;                // what it does right now: its latest tool ("Edit src/a.ts"), the script's last output line
  state: 'running' | 'waiting' | 'done' | 'failed';   // waiting: it asked a question (REPORT … ASK) and waits for the answer
  startedAt?: string;
  endedAt?: string;
  seenAt?: string;             // its last sign of life (a tool call, an output line): the UI says "quiet 4 min" past a while
  tools?: number;              // tool calls it made (agents seen live)
  result?: string;             // its REPORT line after "REPORT <name>" ("DONE wrote x"), the check's verdict
  tally?: Tally;
  parent?: string;             // the lane (id) of the agent that started this one: a copy's agents sit under its runner
  copy?: string;               // the copy it works in ("3"), when it works inside a copy of a nested workflow
}

/** A count a step reports as it goes (tests run so far). `total` only when the tool said it: no guessed percentages. */
export interface Tally {
  unit: string;                // "tests"
  done: number;                // run so far (passed + failed + skipped when those are known)
  total?: number;
  passed?: number;
  failed?: number;
  skipped?: number;
}

export interface RunView extends RunSummary {
  steps: StepRow[];
  lanes: Lane[];               // oldest first
  items: NeedsItem[];          // newest first, open ones first
  files: Array<{ path: string; size: number; mtime: string }>;  // under .work/runs/<runId>/, repo-relative, internals (steps/ loops/ gates/ waits/ seq/ checks/ run.env) left out
  lastEventAt?: string;
  answersNow?: boolean;        // the run is working and takes a message now (it answers, then carries on)
  copies?: CopySet[];          // blocks that ran a nested workflow once per item
}

export interface TranscriptLine {
  at: string;
  kind: 'text' | 'tool' | 'notice' | 'you';
  text: string;                // text: one merged agent message; tool: its title; you: what was sent
  ok?: boolean;                // tool lines
  tool?: string;               // tool lines: the tool's own name (Bash, Read, Edit, Agent…), to fold and word them
  error?: string;              // a failed tool line: why, in its own words (its last output lines)
  lane?: string;               // the lane (Lane.id) of the agent that said or did it; absent = the orchestrator
  opens?: string;              // the orchestrator's Agent call: the lane whose transcript it started
  by?: string;                 // lines of an agent the orchestrator started: "implementer · 2" (its lane's agent and item)
}

/* ─────────── Talks: a side conversation beside a run (its own session, its own context) ─────────── */

/** Something a talk proposes to do to the run; the person applies it with one press. */
export interface TalkAction {
  id: string;                  // "a1", "a2"… unique in the talk
  do: 'retry' | 'message' | 'resume';
  text?: string;               // retry: the note for the orchestrator; message: what it is told
  label: string;               // "Retry with this note", "Send to the run", "Resume the run"
}

/** A line of a talk: a transcript line; the talk's own message may carry proposed actions. */
export interface TalkLine extends TranscriptLine {
  actions?: TalkAction[];
}

export interface TalkPermission {
  id: string;
  title: string;
  kind?: string;
  detail?: string;             // the command or path, verbatim
  options: Array<{ optionId: string; name: string; kind?: string }>;
}

export interface Talk {
  id: string;                  // 8 hex
  rid: string;
  title: string;               // "Build halted" (about an item) or the first message, cut
  about?: string;              // the NeedsItem id it was opened from; a second "Talk about this" continues it
  startedAt: string;
  lastAt?: string;
  working?: true;              // a turn is in flight
  permission?: TalkPermission; // the turn waits on the person
  applied?: Record<string, { at: string; error?: string }>;   // action id → when it was applied
  note?: string;               // the last turn's error
}

/** On the SSE stream. */
export type RunEvent =
  | { type: 'summary'; run: RunSummary }
  | { type: 'line'; rid: string; line: TranscriptLine }
  | { type: 'talk'; rid: string; talk: Talk }
  | { type: 'talkline'; rid: string; tid: string; line: TalkLine }
  /** The steps or the lanes of a run changed. */
  | { type: 'activity'; rid: string; steps: StepRow[]; lanes: Lane[]; copies?: CopySet[] }
  | { type: 'launch'; token: string; step: LaunchStep }
  /** The run was deleted. */
  | { type: 'removed'; rid: string };

/* ─────────── Run this workflow (design-2 §1.3, §4.1) ─────────── */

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
  /** Repo settings (.flowbench/config.env) the harness checks and this repo leaves empty: the dialog
   *  asks for each, and the launch writes them there and commits them before preflight. */
  settings?: Array<{ name: string; description?: string }>;
  steps: LaunchStep[];     // the six, in order; one 'failed' = cannot run
  ok: boolean;             // no failed step
  /** Continue a run on this version (docs/runs-update.md): what carries over. */
  update?: UpdatePlan;
}

/** A step of the old run, under the new version (carry.ts). */
export interface CarryRow {
  key: string;
  name: string;
  depth: number;
  /** keep: carried over · again: done before, runs again · new: not in the old version · gone: had progress, not in the new version · todo: not done yet, as before */
  fate: 'keep' | 'again' | 'new' | 'gone' | 'todo';
  was?: StepStatus;
  why?: string;
  own?: true;
  forced?: true;
}

/** What continuing a run on a new version does to its work (docs/runs-update.md). */
export interface UpdatePlan {
  from: { rid: string; runId: string; n?: number; version?: number };
  rows: CarryRow[];
  carried: number;             // state keys copied (steps, items)
  startsAt?: string;           // the root step the new run does first
  dirty: number;               // uncommitted files in the old run's checkout: they stay there
  branch?: string;             // the old run's branch, merged into the new one
  blocked?: string;            // why it cannot continue now
}

/** `GET /runs/folders` rows. */
export interface FolderInfo {
  path: string;
  name: string;
  dressed: boolean;
  recent?: true;               // in runs.recent[project]
  added?: true;                // added in the app (config.json runs.repos), so it can be taken off the list there
  git: { repo: boolean; branch?: string; dirty: number; base?: string }; // base: the default branch, when on a run branch
  harness?: { name: string; version: string; hash?: string };   // hash from .flowbench/lock.json
  open?: { rid: string; runId: string; state: RunState; count: number };  // the newest unfinished run here, and how many there are (a new run still starts: each has its own worktree)
  commands: Array<{ command: string; skill: string; workflow: string; workflowName: string; inputs: Array<{ port: string; artifact?: string; path: string; label: string }> }>;
}

/** What the server keeps about a run that fb.sh cannot know (design §3.6). Never step status. */
export interface RunRecord {
  v: 1;
  rid: string;
  runId: string;
  /** The repo: grouping, Ready to run, the folder list. */
  folder: string;
  /** The run's own worktree, where its turns work (cwd) and its files are read. Absent on records
   *  from before run worktrees: they work in `folder`. */
  dir?: string;
  command: string;
  skill: string;
  workflowId: string;
  agent: string;
  model?: string;
  sessionId?: string;
  sessionKey?: { agent: string; model?: string; cwd: string; instructions: string };
  startedAt: string;
  endedAt?: string;
  note?: string;
  items: NeedsItem[];
  turn?: { startedAt: string };
  /** An answer given in the app that no turn has carried yet: the next turn's line 2 (Resume sends it). */
  pending?: string;
  costUsd?: number;
  /** Set by launch (design-2 §1.3): the app's project, the saved version n, the harness hash. */
  project?: string;
  version?: number;
  harnessHash?: string;
  /** The trigger's inputs as given (each cut at 8 KB): the title, search, and Restart reuse them. */
  inputs?: Record<string, string>;
  title?: string;
  n?: number;
  restartOf?: string;
  restartedAs?: string;
  /** Continue on a new version (docs/runs-update.md): the run this one continues, the run that continues this one. */
  continues?: string;
  continuedAs?: string;
  /** Side talks about this run (their lines are in `<rid>.talk-<id>.ndjson`). */
  talks?: Array<Omit<Talk, 'working' | 'permission'> & { sessionId?: string; sessionKey?: { agent: string; model?: string; cwd: string; instructions: string } }>;
  /** Agents the orchestrator started with its Agent tool, as seen live over ACP (newest last, at most 200). */
  lanes?: Lane[];
  /** `engine`: the app walks the run itself (drive.ts); absent: an LLM orchestrator follows the skill. */
  driver?: 'engine';
  /** What the engine keeps beside fb.sh's state: each agent instance's own session, halts' reasons. */
  engine?: EngineRecord;
}

/** One agent instance the engine started: its own session, reachable directly. */
export interface EngineAgent {
  lane: string;                // its Lane.id: "e-<key>"
  agent: string;
  step: string;
  item?: string;
  /** The first message of its session (its job), sent again if a lost session must start over. */
  prompt?: string;
  sessionId?: string;
  sessionKey?: { agent: string; model?: string; cwd: string; instructions: string };
  cwd?: string;                // its own worktree, when it works in one
  branch?: string;
  /** Its question on a card that has no answer yet (the card's NeedsItem id). */
  asked?: { question: string; item: string };
  /** The person's answer, given while no drive ran: the next drive sends it. */
  answer?: string;
}

export interface EngineRecord {
  agents: Record<string, EngineAgent>;
  /** Why the run halted at a key: an exhausted loop (Retry resets it), or the instance that stopped. */
  halts: Record<string, { loop?: { key: string; max: number; resets: string[] }; inst?: string }>;
  /** The note given with Retry, by instance key (taken once). */
  notes?: Record<string, string>;
}

/** `GET /runs/<rid>/file?path=<folder>` for a folder inside the run's folder (application/json). A file answers text/plain. */
export interface FileListing {
  ok: true;
  dir: true;
  files: Array<{ path: string; size: number; mtime: string }>;  // repo-relative, posix, sorted, .git left out, at most 500
}

/** An open wait, as `waits/<key>.wait` holds it (design §3.1). */
export interface WaitFile {
  key: string;
  kind: 'gate' | 'halt';
  question: string;
  answers: string[];
  comment: string[];
  show: string[];
  ask: string;
  since: string;
}

/** `GET /runs/<rid>/delete`: what Delete removes, read from the repo now (docs/runs-history.md §Delete). */
export interface DeletePlan {
  rid: string;
  runId: string;
  folderName: string;
  n?: number;
  blocked?: string;            // the run is working: nothing can be deleted
  runFiles?: string;           // ".work/runs/<runId>", when it exists
  worktrees: Array<{ path: string; branch?: string; dirty: number; run?: true }>;   // repo-relative; dirty = uncommitted paths that go with it; run = the run's own worktree (.work/run-wt/<id>)
  branches: Array<{ name: string; into?: string; merged: boolean; pushed: boolean; current?: true }>;
  switchTo?: string;           // a branch is checked out: Delete checks this one out first
  keepBranches?: string;       // why the branches cannot go now (they stay)
}
