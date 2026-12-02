/**
 * Runs from the app (docs/04-architecture.md §11.4). The shapes the server answers with live in
 * @flowbench/schema (runs.ts), shared with the app and the MCP tools; what only the server keeps
 * (the run record) is here.
 */
import type { Lane, NeedsItem, Talk, Tokens } from '@flowbench/schema';

export type { Tokens, RunState, StepStatus, StepRow, CopyRow, CopyPass, CopySet, AnswerOption, NeedsItem, RunSummary, Lane, Tally, RunView, TranscriptLine, TalkAction, TalkLine, TalkPermission, Talk, RunEvent, LaunchStage, StageState, LaunchStep, LaunchPlan, CarryRow, UpdatePlan, FolderInfo, FileListing, DeletePlan, ReviewRef, ReviewCheck, ReviewStep, ReviewNote, RunReview } from '@flowbench/schema';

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
  /** A drive walks the run now; `pid` = the process it runs in (the app, or a terminal's `flowbench run`). */
  turn?: { startedAt: string; pid?: number };
  /** An answer given in the app that no turn has carried yet: the next turn's line 2 (Resume sends it). */
  pending?: string;
  costUsd?: number;
  tokens?: Tokens;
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
  /** The first message of its session (its brief), sent again if a lost session must start over. */
  prompt?: string;
  /** Its outputs as they were when this try began (null = not there): an output counts as written only when it changed. */
  outs?: Record<string, { m: number; h: string } | null>;
  /** Records from before `outs`: when this try began (ISO); an output counts when written since. */
  since?: string;
  sessionId?: string;
  sessionKey?: { agent: string; model?: string; cwd: string; instructions: string };
  cwd?: string;                // its own worktree, when it works in one
  branch?: string;
  /** Its question on a card that has no answer yet (the card's NeedsItem id). */
  asked?: { question: string; item: string };
  /** The person's answer, given while no drive ran: the next drive sends it. */
  answer?: string;
  /** Kinds of outside tool its step needs: every turn of its session gets the servers the repo picked (never stored here). */
  needs?: Array<{ capability: string; optional: boolean }>;
}

export interface EngineRecord {
  agents: Record<string, EngineAgent>;
  /** Why the run halted at a key: an exhausted loop (Retry resets it), or the instance that stopped. */
  halts: Record<string, { loop?: { key: string; max: number; resets: string[] }; inst?: string; redo?: string[] }>;
  /** The note given with Retry, by instance key (taken once). */
  notes?: Record<string, string>;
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

