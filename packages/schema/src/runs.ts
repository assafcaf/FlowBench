/**
 * The runs API (the studio server's /runs routes and its event stream): the shapes it answers
 * with. One definition for the server (packages/studio), the app (apps/web) and the MCP tools
 * (packages/mcp), which import them as types. Server-only state (the run record) stays in studio.
 */
/** `cancelled`: the workflow itself ended at an End whose result is cancelled (a deliberate stop the author defined), never a failure. */
export type RunState = 'running' | 'needs-you' | 'stopped' | 'done' | 'failed' | 'cancelled' | 'abandoned';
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
  unchanged?: Array<{ path: string; since?: number }>; // made outputs the last try left as they were: since before the step, or since try `since` (ADR-0051 amendment 1)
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
  merges?: CopyMerge[];        // its work merged back into the run's branch (the workspace does these one at a time)
  copies?: CopySet[];          // copies this copy started in turn
}

/** A copy's work merged back into the run's branch: asked for at `from`, done at `at` (the wait for the other merges included). */
export interface CopyMerge {
  from: string;
  at: string;
  ok: boolean;                 // false: it conflicted, and the step halted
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
  id: string;                  // gate decision | "retry" | "continue" | "abandon" | ACP optionId | "reply"
  label: string;               // "Approve", "Reject", "Retry", "Continue", "Abandon…", "Answer", ACP option name verbatim
  kind?: string;               // ACP option kind for permissions (allow_once, allow_always, reject_once, reject_always)
  needsComment?: boolean;      // gate: in wait.comment; halt continue: the note; halt abandon: true (the reason)
  takesNote?: true;            // halt retry: a note may go with it, to the next turn of the step that works next (ADR-0051)
  consequence?: string;        // "Back to Design · try 2 of 3", "On to Implement", "Ends the run for good"
}

/**
 * Where something in a run is, by ids (ADR-0051 item 4): a link names these, never a position in a
 * key or a label. `copy`: the copy of a nested workflow it is in ("2", "2-1"); `n`: its item;
 * `attempt`: its try.
 */
export interface StepRef {
  workflow: string;
  step: string;
  copy?: string;
  n?: number;
  attempt?: number;
}

export interface NeedsItem {
  id: string;                  // the engine's own id: a gate's, question's or permission's item id; a halt's id (`halt<seq>`, ADR-0051)
  rid: string;
  kind: 'gate' | 'halt' | 'question' | 'permission';
  key?: string;                // step key (gate, halt): for showing; links use `at`
  at?: StepRef;                // the step it waits on, by ids
  halt?: 'step' | 'conflict' | 'loop' | 'crash' | 'worker';   // a halt's kind (ADR-0051)
  stderr?: string;             // a halt after a turn: the end of what the agent's process wrote to stderr in it, as written (ADR-0051)
  step?: string;               // step name
  asks?: string;               // gate: wait.ask; others: "the orchestrator" / the tool's agent
  question: string;            // one line (question: the agent's last message, which may be long; shown in full)
  lane?: string;              // question: the agent (Lane.id) that asked it in its own words; the answer goes back to it
  answers: AnswerOption[];     // question: [{id:'reply', label:'Answer', needsComment:true}]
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
  /** The engine's own status of the run, as its API gives it (one derivation, `runStatus`; QA P11-1). Absent for a run the app reads from elsewhere. */
  engineStatus?: 'running' | 'halted' | 'stopped' | 'ended' | 'faulted';
  current?: string;            // name of the step with status start (first of them)
  note?: string;               // halt reason · "Interrupted when the server stopped" · abandon reason · last error
  startedAt: string;
  endedAt?: string;
  open: number;                // open NeedsItems (not answered, not expired)
  costUsd?: number;
  tokens?: Tokens;             // every agent's turns together, when their harness reports usage
  // set by launch; absent on older records:
  project?: string;            // the app's project id
  workflowId: string;          // manifest = doc workflow id
  version?: number;            // the saved version n that was compiled
  harnessHash?: string;        // tree.hash
  // run history (docs/runs-history.md):
  title?: string;              // the first line of its input: "Add CSV export to reports"
  n?: number;                  // #12: per project and workflow, in start order, never reused
  restartOf?: string;          // the rid this run restarts from scratch
  trial?: { set: string; index: number; of: number }; // ADR-0069: one of a set of trials of its version: "Trial 2 of 5"
  restartedAs?: string;        // the rid that restarted this one
  continues?: string;          // the rid this run continues on a newer version (docs/runs-update.md)
  continuedAs?: string;        // the rid that continues this one on a newer version
  /**
   * What an ended run left uncommitted in its checkout (ADR-0048 item 6), as the engine last read
   * it: the count, the first files, the author the repository's own git settings give (absent: the
   * person is asked), and `committing` while a commit asked as an effect (logs before engine/1.9) is
   * under way. Absent: nothing is left.
   */
  uncommitted?: { n: number; files: string[]; author?: { name: string; email: string }; committing?: true };
  /** The last commit a person made of what the run left: the commit, who, their words. */
  committed?: { commit?: string; by?: string; message: string; at: string };
  engineFolder?: string;       // where the engine keeps the run on its own disk (ADR-0049), for an operator; never shown to an agent
  match?: { where: string; text: string };   // on a search: where a word matched, when not on the row
  driver?: 'engine';           // the app walks the run itself (docs/engine.md): each agent step is its own session, no orchestrator
  /** A run the retired studio engine made, imported to be read (docs/cutover-spec.md §6): nothing can resume, answer, stop or restart it. */
  imported?: { from: 'studio' | 'folder'; folder: string; lost: string[]; plan?: string };   // plan: why its definition gave no plan, when it did not
}

/**
 * Who works inside a step and what each one is doing right now (docs/runs-activity.md). One
 * generic shape for every step kind: an agent the orchestrator started (live, from its tool
 * calls), an item of a fan-out run headless, a script or check (from its output).
 */
/** Tokens an agent's turns used, as its harness reports them (ACP prompt usage). `input` excludes the cache counts. */
export interface Tokens {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  total: number;
}

export interface Lane {
  id: string;                  // unique in the run: "a-<toolCallId>" (native agent), "d-<key>" (dispatch), "s-<key>" (script)
  key: string;                 // the step key it works for: "main.implement" or an item "main.implement.2"
  at?: StepRef;                // the step it works for, by ids (ADR-0051)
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
  plan?: PlanEntry[];          // its own plan as the agent last sent it (ACP plan updates), when its harness sends one
  tokens?: Tokens;             // what its turns used so far, when its harness reports usage
  log?: string;                // a script's log in the run's files once it ended (its stdout file, or the report it wrote when it failed)
  context?: { used: number; size: number }; // tokens in its context now, of what its model holds; live during a turn (ACP usage_update)
}

/** One entry of an agent's plan, in its words, as its harness sent it (nothing is asked of the agent for it). */
export interface PlanEntry {
  text: string;
  state: 'pending' | 'running' | 'done';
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
  request?: string;            // what you asked, whole (its first input with words); `title` is its summary
  files: Array<{ path: string; size: number; mtime: string }>;  // under .work/runs/<runId>/, repo-relative, internals (steps/ loops/ gates/ waits/ seq/ checks/ run.env) left out
  lastEventAt?: string;
  answersNow?: boolean;        // the run is working and takes a message now (it answers, then carries on)
  copies?: CopySet[];          // blocks that ran a nested workflow once per item
  /** Every block of every workflow the run's plan holds, copies' workflows included, keyed
   *  `<wf>.<step>`: the name the plan gave it when the run was compiled (ADR-0052). Absent for a
   *  run imported from before the plan (its step rows carry its names). */
  names?: Record<string, string>;
  /** The run controls in force (ADR-0060): when its steps start, set by a person through the run's orchestrator. Absent when none is. */
  controls?: RunControlView[];
}

/** One run control in force (ADR-0060), in words, with the seq to undo it by when it can be undone. */
export interface RunControlView {
  /** Which setting: `cap|` (the run), `cap|<wf>.<step>`, `pause`, `hold|<copy>`, `priority`. */
  setting: string;
  text: string;                // "At most 2 at once", "At most 1 at once in Slices", "New starts paused", "Slices · 2 held", "Priority high"
  at: string;                  // when it was set
  by?: string;                 // who set it
  via?: 'orchestrator';        // said in words to the run's orchestrator, which set it for them
  undo?: number;               // the seq of the control that set it: `control {undo}` puts back what it replaced. Absent when an undo put it back.
}

export interface TranscriptLine {
  at: string;
  kind: 'text' | 'thought' | 'tool' | 'notice' | 'you' | 'milestone';   // thought: the agent's reasoning, when its harness streams it
  text: string;                // text: one merged agent message; tool: its title; you: what was sent; milestone: its words, plain
  ok?: boolean;                // tool lines, once the call has ended and said how
  running?: true;              // a tool line whose call is still working (reported from its start, ADR-0051); `at` is when it started
  endedAt?: string;            // a tool line that was running: when it ended (absent ok = its end was never reported: the turn ended first)
  tool?: string;               // tool lines: the tool's own name (Bash, Read, Edit, Agent…), to fold and word them
  act?: string;                // tool lines: what kind of act it was, as the protocol says (read, edit, delete, move, search, execute, think, fetch, other)
  paths?: string[];            // tool lines: the files it touched, as the protocol says
  error?: string;              // a failed tool line: why, in its own words (its last output lines)
  lane?: string;               // the lane (Lane.id) of the agent that said or did it; absent = the orchestrator
  opens?: string;              // the orchestrator's Agent call: the lane whose transcript it started
  by?: string;                 // lines of an agent the orchestrator started: "implementer · 2" (its lane's agent and item)
  /** milestone lines: a move of the run engine on the run's state (`ok`/`error` say whether it went through). */
  verb?: string;               // step | wait | gate | halt | attempt | reset-loop | commit | integrate | gather | check | script | abandon | …
  key?: string;                // the state key it moves (`<wf>.<id>[.<n>]`, a loop key); absent for commit, integrate, abandon
  fields?: string[];           // its other words in order, as the fb.sh contract names them (step: status [note]; gate: decision [comment]; wait: kind question --answers …; attempt: max resets…)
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

export type LaunchStage = 'compile' | 'agents' | 'check' | 'start';
export type StageState = 'todo' | 'running' | 'done' | 'skip' | 'failed';
/**
 * The one action a stage's fix names, drawn as its button next to the words (QA P5-4): `look`
 * plans again, `replace` plans again running on the workflow's version of the conflicting files,
 * `workflow` opens the workflow's editor, `settings` opens Settings › Runs.
 */
/** What a stage's fix does (QA P5-4): `draft` opens the version as a draft, `republish` publishes it again as the next version (ADR-0058, P7-2). */
export type LaunchAct = 'look' | 'replace' | 'workflow' | 'settings' | 'draft' | 'republish';
export interface LaunchStep {
  stage: LaunchStage; state: StageState; text: string; output?: string;
  /** What the person does about a failed stage, and the action that does it. */
  fix?: { text: string; act: LaunchAct };
  /** A quiet line under the text in any state (uncommitted files the run leaves out). */
  note?: string;
}
export interface LaunchPlan {
  token: string;
  folder: string; folderName: string; branch?: string;
  /** The commit the run starts from (ADR-0048): the branch's head, or the continued run's work. */
  base?: string;
  /** ADR-0059 item 6: the folder's own branches a new run may start from (not the platform's flowbench/ ones). */
  branches?: string[];
  /** Where the run starts when not the checked-out branch: another branch's head, or a past run's last commit. */
  from?: { branch: string } | { run: string };
  /** ADR-0059 amendment 1: the start, as the dialog says it ("Starts from <branch> @ <short sha>"): the commit, and the branch it is the head of or was recorded on (absent: none). */
  startsFrom?: { commit: string; branch?: string };
  harness: { name: string; version: string; hash: string };
  command: string; workflowName: string;
  inputs: Array<{ port: string; artifact?: string; path: string; label: string }>;
  /** What the harness changes on the run's own branch; the person's repository is never written. */
  files: Array<{ path: string; action: 'create' | 'update' | 'merge' | 'delete' }>;
  /** The run uses the workflow's version of the person's files that conflict with it. */
  replace?: boolean;
  /** Another harness the base holds, which the run's branch lays this one over. */
  replaced?: { name: string; version: string };
  /** Repo settings (.flowbench/config.env) the workflow uses and the base leaves empty: the dialog
   *  asks for each, and the start carries them (params, bindings, and the config.env the dress makes). */
  settings?: Array<{
    name: string;
    description?: string;
    /** A step's need (`use_<need>`): the person picks one of `choices`. `hint` (P17-1): the pick, or the value, given at this project's last start on this repository; nothing else is preselected. */
    need?: string;
    choices?: Array<{ name: string; description: string }>;
    hint?: string;
  }>;
  /**
   * ADR-0047 amendment 1: every credential the run's agents will hold, per tool server, as the
   * engine read them; starting the run consents to them. `limitedTo`: the server is given the
   * run's repository (`repository`) and keeps to it.
   */
  credentials?: Array<{ server: string; usedBy: string; secrets: Array<{ name: string; reach?: string }>; limitedTo?: string }>;
  /** The run's repository as its host names it (`owner/name`), from the origin of the repository its branch is made in. */
  repository?: string;
  /**
   * ADR-0048 amendment 5: where the run can push (its repository's origin) and the machine secrets
   * the person can grant for it (`host`: the host a credential is asked for; absent where git asks
   * none). Absent: the repository has no origin. The start carries the one picked, by name.
   */
  push?: { origin: string; host?: string; secrets: Array<{ name: string; reach?: string }> };
  steps: LaunchStep[];     // the three, in order; one 'failed' = cannot run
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
  /** ADR-0059: the person unticked its carry, so it runs again (and what follows it). */
  rerun?: true;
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
  /** The action `blocked` asks for, drawn as its button (QA P5-4): restart from scratch, stop the run, or look again. */
  act?: 'restart' | 'stop' | 'look';
  /**
   * ADR-0059 amendment 1: the branches the person picks from when the old run recorded no place of
   * its checkout (a run from before the engine recorded it): its own branch and the branches its
   * commits reach. Absent when the run recorded one: it continues from there.
   */
  pick?: string[];
}

/** A repository the app is cloning into the repositories folder, or failed to (ADR-0044); `GET /runs/folders` `clones`. */
export interface RepoClone {
  name: string;                // the folder it goes in
  url: string;                 // the https address it comes from
  state: 'cloning' | 'failed';
  error?: string;              // why it failed, in plain words (failed only)
}

/** `GET /runs/folders` rows. */
export interface FolderInfo {
  path: string;
  shown?: string;              // the path as the person knows it, when the server sees it elsewhere (a container's /repos/x is the host's folder, ADR-0054)
  name: string;
  dressed: boolean;
  recent?: true;               // in runs.recent[project]
  added?: true;                // added in the app (config.json runs.repos), so it can be taken off the list there
  git: FolderGit;
  harness?: { name: string; version: string; hash?: string };   // hash from .flowbench/lock.json
  open?: { rid: string; runId: string; state: RunState; count: number };  // the newest unfinished run here, and how many there are (a new run still starts: each has its own worktree)
  commands: FolderCommand[];
}

/** A folder's git state: a `FolderInfo`'s `git`, and what `GET /runs/folders/state?folder=` answers for one folder (FLOW-76). */
export interface FolderGit {
  repo: boolean;
  branch?: string;
  dirty: number;
  base?: string;               // the default branch, when on a run branch
  outside?: string;            // `.git` points outside the folder (a worktree or submodule) and git can't follow it: can't run here
}

/** `GET /runs/folders?git=later` rows (FLOW-76): a `FolderInfo` with no git asked, so the list answers at once; each row's git comes from `/runs/folders/state`. */
export type FolderRow = Omit<FolderInfo, 'git'>;

/** `GET /runs/folders/state?folder=<path>`: one listed folder's git state, asked on its own so no row waits for another. */
export interface FolderStateAnswer {
  ok: true;
  path: string;
  git: FolderGit;
}

/** A workflow command a dressed repo offers, with the Trigger inputs it asks for. */
export interface FolderCommand {
  command: string;
  skill: string;
  workflow: string;
  workflowName: string;
  inputs: FolderInput[];
}

export interface FolderInput {
  port: string;
  artifact?: string;
  path: string;
  label: string;
}

/** `GET /runs/<rid>/file?path=<folder>` for a folder inside the run's folder (application/json). A file answers text/plain. */
export interface FileListing {
  ok: true;
  dir: true;
  files: Array<{ path: string; size: number; mtime: string }>;  // repo-relative, posix, sorted, .git left out, at most 500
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
